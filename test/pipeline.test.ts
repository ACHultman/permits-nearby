import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { categoryOf, type AnyRecord, type CouncilRecord, type PermitRecord } from "../src/core/types.js";
import { diff, KEEP_CHANGES_DAYS } from "../pipeline/diff.js";
import { atomFeed } from "../pipeline/feeds.js";
import { excerptOf, normaliseVotes, parseAgendaTitle, storeysOf, unitsOf, type AddressBook } from "../pipeline/normalise.js";
import { run } from "../pipeline/run.js";
import { DATASETS, SchemaDriftError, exportUrl, fixtureSource, parseMeta, type Row, type Source } from "../pipeline/sources.js";
import { FIXTURES, RECORDED, SITE, edit, fixtureCopy, published, readJson, runFixtures, scratch, type Published } from "./fixtures.js";

/** Every file under a directory, as one string. For asking "does this appear anywhere in what is published?" */
function everything(dir: string): string {
  let out = "";
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) out += readFileSync(join(entry.parentPath, entry.name), "utf8");
  }
  return out;
}

describe("a run over the recorded responses", () => {
  const tmp = scratch();
  let data: Published;
  beforeAll(async () => {
    await runFixtures(tmp.dir);
    data = published(tmp.dir);
  });
  afterAll(tmp.remove);

  it("publishes the three kinds of record, each with the city's page for it", () => {
    const kinds = new Set(data.records.map((record) => record.kind));
    expect(kinds).toEqual(new Set(["permit", "council", "housing"]));
    for (const record of data.records) {
      expect(record.url, record.id).toMatch(/^https:\/\/opendata\.vancouver\.ca\/explore\/assets\/[a-z-]+\/view\/\?search=[^&]+/);
      expect(record.title.length, record.id).toBeGreaterThan(3);
    }
  });

  it("says how fresh each source is, in the city's words and its own", () => {
    expect(data.index.generated).toBe(RECORDED.toISOString());
    expect(data.index.from).toBe("2024-12-24");
    expect(data.index.sources.map((source) => source.dataset)).toEqual([
      "issued-building-permits",
      "council-voting-records",
      "non-market-housing",
      "property-addresses",
      "local-area-boundary",
    ]);
    for (const source of data.index.sources) {
      expect(source.licence).toBe("Open Government Licence - Vancouver");
      expect(source.portalUpdated).toMatch(/^20\d\d-/);
    }
    expect(data.index.sources[0]?.newestRecord).toBe("2026-12-22");
    expect(data.index.sources[1]?.newestRecord).toBe("2026-12-15");
  });

  it("files every placed record under the area it is in, and the rest under 'unplaced'", () => {
    expect(data.index.areas).toHaveLength(22);
    let total = 0;
    for (const area of data.index.areas) {
      const file = readJson<{ area: string; records: AnyRecord[] }>(join(tmp.dir, "areas", `${area.slug}.json`));
      expect(file.records).toHaveLength(area.count);
      total += area.count;
      for (const record of file.records) {
        expect(record.area).toBe(area.name);
        expect(record.lat).not.toBeNull();
      }
    }
    expect(total + data.index.unplaced).toBe(data.records.length);
    expect(data.index.unplaced).toBeGreaterThan(0);
  });

  it("publishes a permit as the city recorded it", () => {
    const permit = data.byId.get("DB-2026-02796") as PermitRecord;
    expect(permit).toMatchObject({
      kind: "permit",
      title: "3538 W 22ND AVENUE",
      area: "Dunbar-Southlands",
      work: "new",
      workLabel: "New Building",
      issued: "2026-12-22",
      applied: "2026-08-18",
      value: 750000,
      uses: ["Dwelling Uses"],
      specificUses: ["Duplex"],
      storeys: 2,
      units: null,
    });
    expect(permit.excerpt).toMatch(/^To construct a 2 storey duplex/);
    expect(permit.url).toBe("https://opendata.vancouver.ca/explore/assets/issued-building-permits/view/?search=DB-2026-02796");
    expect(categoryOf(permit)).toBe("new");
  });

  it("publishes no applicant, contractor, engineer or phone number", () => {
    const all = everything(tmp.dir);
    // The fixtures carry these stand-ins where the real data carries people.
    expect(readFileSync(join(FIXTURES, "issued-building-permits.rows.json"), "utf8")).toContain("Test Person");
    for (const leak of ["Test Person", "Example Engineering", "Example Homes", "555-01", "P.Eng", "applicant"]) {
      expect(all, leak).not.toContain(leak);
    }
    expect(all).not.toMatch(/\(\d{3}\)\s?\d{3}-\d{4}/);
    // And the personal fields are never requested from the portal in the first place.
    const url = decodeURIComponent(exportUrl(DATASETS.permits, "2024-12-24"));
    expect(url).not.toMatch(/applicant|contractor/);
    expect(decodeURIComponent(exportUrl(DATASETS.votes, "2024-12-24"))).not.toContain("council_member");
  });

  it("reads a council matter's stage from its votes", () => {
    const hearing = data.byId.get("CV-1550-W-11TH-AV") as CouncilRecord;
    expect(hearing).toMatchObject({ kind: "council", matter: "rezoning", stage: "hearing-voted", stageDate: "2026-02-05", area: "Fairview" });
    expect(hearing.votes.map((vote) => [vote.date, vote.meeting, vote.item, vote.decision])).toEqual([
      ["2026-01-20", "Council", "RR8", "Carried Unanimously"],
      ["2026-02-05", "Public Hearing", "4", "Carried"],
    ]);
    expect(hearing.title).toBe("CD-1 Rezoning: 1550 West 11th Avenue");

    const referred = data.byId.get("CV-26-SW-MARINE-DRIVE") as CouncilRecord;
    expect(referred).toMatchObject({ stage: "referred", stageDate: "2026-12-15", matter: "other" });

    // Referred, then decided at a later Council meeting with no hearing vote on record.
    expect(data.byId.get("CV-888-W-8TH-AV")).toMatchObject({ stage: "council-voted", stageDate: "2026-05-05" });
    // Referred, heard, then finished as unfinished business at Council.
    expect(data.byId.get("CV-75-E-8TH-AV")).toMatchObject({ stage: "council-voted", stageDate: "2026-07-28" });
  });

  it("measures referral to hearing from the votes, and says how many matters that rests on", () => {
    const gap = data.index.referralToHearing;
    expect(gap).not.toBeNull();
    if (gap) {
      expect(gap.matters).toBeGreaterThanOrEqual(5);
      expect(gap.minDays).toBeGreaterThanOrEqual(7);
      expect(gap.minDays).toBeLessThanOrEqual(gap.medianDays);
      expect(gap.medianDays).toBeLessThanOrEqual(gap.maxDays);
    }
  });

  it("lists unfinished non-market housing only", () => {
    const housing = data.records.filter((record) => record.kind === "housing");
    expect(housing.length).toBeGreaterThan(20);
    for (const project of housing) expect(project.status).not.toBe("Completed");
  });

  it("seeds the change log from the city's dates, because a first run has nothing to compare with", () => {
    expect(data.changes.baseline).toBe("2026-12-24");
    expect(data.changes.changes.length).toBeGreaterThan(10);
    for (const entry of data.changes.changes) {
      expect(entry.type).toBe("new");
      expect(entry.date >= "2026-11-24" && entry.date <= "2026-12-24").toBe(true);
    }
    const dates = data.changes.changes.map((entry) => entry.date);
    expect(dates).toEqual([...dates].sort().reverse());
  });

  it("writes a feed for the city and one for each area", () => {
    const feeds = readdirSync(join(tmp.dir, "feeds")).sort();
    expect(feeds).toHaveLength(23);
    const xml = readFileSync(join(tmp.dir, "feeds", "dunbar-southlands.xml"), "utf8");
    expect(xml).toContain("<title>Permits Nearby: Dunbar-Southlands</title>");
    expect(xml).toContain(`href="${SITE}#a=dunbar-southlands&amp;r=DB-2026-02796"`);
    expect(xml).toContain("Open Government Licence – Vancouver");
    expect(xml).not.toContain("Mount Pleasant");
  });
});

describe("the excerpt of a permit description", () => {
  it("is the scope of work, without the category labels", () => {
    expect(
      excerptOf("Low Density Housing - New Building - To construct a 2 storey duplex ($750,000) with a detached accessory building.\n\nNote: sprinklered"),
    ).toBe("To construct a 2 storey duplex ($750,000) with a detached accessory building.");
  });

  it("skips a field-review label and takes the paragraph that says what the work is", () => {
    expect(
      excerptOf("Field Review - Addition / Alteration - #3245 - 2775 LAUREL ST\n\nInterior alterations to provide improvements to x-ray room 3245 on the third floor of this existing building.\n\nOkay for FR as per Jane D. Dec 8th, 2026"),
    ).toBe("Interior alterations to provide improvements to x-ray room 3245 on the third floor of this existing building.");
  });

  it.each([
    ["a signed schedule", "Schedule B (Structural) provided by Test Person, P.Eng | Example Engineering Ltd. | (604) 555-0100 for the new building on site"],
    ["a phone number", "Interior alterations for the tenant on the second floor, call 604-555-0142 to arrange access to site"],
    ["an email address", "Interior alterations for the tenant on the second floor, plans from test.person@example.com on file"],
    ["a letter from a named person", "Including the letter of operation dated July 16, 2026 from Test Person of Example Spa Ltd. for this unit"],
    ["a qualified professional", "QP: Example Environmental Consulting Inc. (Test (Terry) Person) for salvage and abatement work here"],
    ["someone the text says did something", "Exterior alterations to this existing house as reviewed by Test Person on site in the month of May"],
    ["an owner", "To construct a one-storey garage for the owner of this single detached house at the rear of the site"],
  ])("publishes nothing when the paragraph has %s", (_what, description) => {
    expect(excerptOf(description)).toBeNull();
  });

  it("cuts a long paragraph at a sentence end", () => {
    const long = `To construct a six-storey mixed-use building. ${"It has many parts worth describing at length. ".repeat(12)}`;
    const excerpt = excerptOf(long) ?? "";
    expect(excerpt.length).toBeLessThanOrEqual(281);
    expect(excerpt.endsWith(".")).toBe(true);
  });

  it("is null for nothing, and for a description with no scope in it", () => {
    expect(excerptOf(null)).toBeNull();
    expect(excerptOf("Note: see related permit\n\n1. Covenant registered")).toBeNull();
  });
});

describe("storeys and units", () => {
  it("are read only when the excerpt states one number", () => {
    expect(storeysOf("To construct a 2 storey duplex")).toBe(2);
    expect(storeysOf("To construct a three-storey, four-unit Multiple Dwelling")).toBe(3);
    expect(unitsOf("To construct a three-storey, four-unit Multiple Dwelling")).toBe(4);
    expect(unitsOf("To construct a 6-storey building with 85 secured market rental units")).toBe(85);
    expect(storeysOf("To construct a 6-storey building with 85 secured market rental units")).toBe(6);
  });

  it("are null when the text gives two different numbers, a fraction, or none", () => {
    expect(storeysOf("a three-storey two-unit front building and a two-storey one-unit rear building")).toBeNull();
    expect(unitsOf("a three-storey two-unit front building and a two-storey one-unit rear building")).toBeNull();
    expect(storeysOf("To construct a 2.5 storey single detached house")).toBeNull();
    expect(storeysOf("To construct a 1 1/2 storey house")).toBeNull();
    expect(unitsOf("Interior alterations to combine unit #50 and #100")).toBeNull();
    expect(storeysOf("To demolish this building")).toBeNull();
    expect(storeysOf(null)).toBeNull();
  });
});

describe("a council agenda title", () => {
  it.each([
    ["RR8. CD-1 Rezoning: 1550 West 11th Avenue", "RR8", "CD-1 Rezoning: 1550 West 11th Avenue", ""],
    ["Item 4.\tCD-1 (878) Text Amendment: 357-475 West 41st Avenue", "4", "CD-1 (878) Text Amendment: 357-475 West 41st Avenue", ""],
    ["UB2.CD-1 Rezoning: 1150 Barclay Street - Amendment to the Amendment", "UB2", "CD-1 Rezoning: 1150 Barclay Street", "Amendment to the Amendment"],
    ["19. CD-1 Rezoning: 2345-2349 Main Street - Motion as Approved", "19", "CD-1 Rezoning: 2345-2349 Main Street", "Motion as Approved"],
    ["3. CD-1 Rezoning - 270 East 13th Avenue", "3", "CD-1 Rezoning - 270 East 13th Avenue", ""],
    ["Referral of RR12. CD-1 Rezoning: 441 East Pender Street", "RR12", "CD-1 Rezoning: 441 East Pender Street", ""],
    ["Revision of Approval in Principle \u00e2\u20ac\u201c CD-1 Rezoning: 282 West 49th Avenue", "", "Revision of Approval in Principle - CD-1 Rezoning: 282 West 49th Avenue", ""],
    ["CD-1 Rezoning: 2267-2275 West 7th Avenue", "", "CD-1 Rezoning: 2267-2275 West 7th Avenue", ""],
  ])("%s", (raw, item, subject, motion) => {
    expect(parseAgendaTitle(raw)).toEqual({ item, subject, motion });
  });
});

describe("stages, from votes written for the purpose", () => {
  const book: AddressBook = new Map([["TEST ST", [{ number: 100, lat: 49.26, lon: -123.12 }]]]);
  const vote = (date: string, meeting: string, description: string, decision = "Carried", n = date): Row => ({
    meeting_id: 1,
    meeting_type: meeting,
    vote_date: `${date}T00:00:00+00:00`,
    vote_number: n,
    agenda_description: description,
    decision,
  });
  const stage = (rows: Row[]): string | undefined => normaliseVotes(rows, book, [], "2020-01-01").records[0]?.stage;

  it("a carried referral report with nothing after it is 'referred'", () => {
    expect(stage([vote("2026-12-15", "Council", "RR1. CD-1 Rezoning: 100 Test Street")])).toBe("referred");
  });

  it("a referral report that lost is a Council vote, not a referral", () => {
    expect(stage([vote("2026-12-15", "Council", "RR1. CD-1 Rezoning: 100 Test Street", "Lost")])).toBe("council-voted");
  });

  it("a Council vote with no label claims nothing about a hearing", () => {
    expect(stage([vote("2026-07-21", "Council", "CD-1 Rezoning: 100 Test Street")])).toBe("council-voted");
  });

  it("a vote to extend a hearing past 10 pm does not move the stage", () => {
    expect(
      stage([
        vote("2026-06-02", "Council", "RR1. CD-1 Rezoning: 100 Test Street"),
        vote("2026-07-22", "Public Hearing", "1. CD-1 Rezoning: 100 Test Street - Extension of Meeting Past 10 pm"),
      ]),
    ).toBe("referred");
  });

  it("one vote counted by eleven members is one vote", () => {
    const rows = Array.from({ length: 11 }, () => vote("2026-12-15", "Council", "RR1. CD-1 Rezoning: 100 Test Street"));
    expect(normaliseVotes(rows, book, [], "2020-01-01").records[0]?.votes).toHaveLength(1);
  });

  it("a title with no address in the city's list is counted, not published", () => {
    const result = normaliseVotes([vote("2026-12-15", "Council", "RR1. CD-1 Rezoning: 100 Nowhere Street")], book, [], "2020-01-01");
    expect(result.records).toEqual([]);
    expect(result.skipped).toEqual({ "no civic address in the title": 1 });
  });
});

describe("when the portal changes under the pipeline", () => {
  let tmp: ReturnType<typeof scratch>;
  let portal: string;
  let out: string;
  beforeEach(() => {
    tmp = scratch();
    portal = fixtureCopy(tmp.dir);
    out = join(tmp.dir, "out");
  });
  afterEach(() => { tmp.remove(); });

  const permitsMeta = (): string => join(portal, "issued-building-permits.meta.json");
  const permitsRows = (): string => join(portal, "issued-building-permits.rows.json");
  interface Meta { fields: { name: string; type: string }[]; metas: { default: { license: string } } }

  it("stops when a field disappears, names it, and writes nothing", async () => {
    edit<Meta>(permitsMeta(), (meta) => ({ ...meta, fields: meta.fields.filter((field) => field.name !== "issuedate") }));
    await expect(runFixtures(out, { fixtures: portal })).rejects.toThrow(SchemaDriftError);
    await expect(runFixtures(out, { fixtures: portal })).rejects.toThrow(/issued-building-permits: the field "issuedate" is gone/);
    expect(existsSync(out)).toBe(false);
  });

  it("stops when a field is renamed, which looks the same from here", async () => {
    edit<Meta>(permitsMeta(), (meta) => ({
      ...meta,
      fields: meta.fields.map((field) => (field.name === "geo_point_2d" ? { ...field, name: "geo_point" } : field)),
    }));
    await expect(runFixtures(out, { fixtures: portal })).rejects.toThrow(/"geo_point_2d" is gone/);
  });

  it("stops when a field changes type", async () => {
    edit<Meta>(permitsMeta(), (meta) => ({
      ...meta,
      fields: meta.fields.map((field) => (field.name === "issuedate" ? { ...field, type: "text" } : field)),
    }));
    await expect(runFixtures(out, { fixtures: portal })).rejects.toThrow(/"issuedate" was date and is now text/);
  });

  it("stops when the licence changes", async () => {
    edit<Meta>(join(portal, "council-voting-records.meta.json"), (meta) => {
      meta.metas.default.license = "All rights reserved";
      return meta;
    });
    await expect(runFixtures(out, { fixtures: portal })).rejects.toThrow(/licence is now "All rights reserved"/);
  });

  it("stops when the metadata still lists a field but the rows no longer carry it", async () => {
    edit<Row[]>(permitsRows(), (rows) => rows.map(({ issuedate: _gone, ...rest }) => rest));
    await expect(runFixtures(out, { fixtures: portal })).rejects.toThrow(/rows are missing one of permitnumber, issuedate/);
    expect(existsSync(out)).toBe(false);
  });

  it("stops when the coordinates stop arriving, instead of publishing a city with nothing on the map", async () => {
    edit<Row[]>(permitsRows(), (rows) => rows.map((row) => ({ ...row, geo_point_2d: null })));
    await expect(runFixtures(out, { fixtures: portal })).rejects.toThrow(/only 0 of \d+ permits have coordinates/);
  });

  it("stops when dates arrive in a form it cannot read", async () => {
    edit<Row[]>(permitsRows(), (rows) => rows.map((row) => ({ ...row, issuedate: "22/12/2026" })));
    await expect(runFixtures(out, { fixtures: portal })).rejects.toThrow(/only 0 of \d+ rows could be read/);
  });

  it("stops when an export is not a list, or the boundary file is not 22 areas", async () => {
    writeFileSync(permitsRows(), JSON.stringify({ error_code: "TooManyRequests" }));
    await expect(runFixtures(out, { fixtures: portal })).rejects.toThrow(/not a list of rows/);
    portal = fixtureCopy(join(tmp.dir, "again"));
    edit<{ features: unknown[] }>(join(portal, "local-area-boundary.rows.json"), (geo) => ({ ...geo, features: geo.features.slice(0, 21) }));
    await expect(runFixtures(out, { fixtures: portal })).rejects.toThrow(/21 local areas. Vancouver has 22/);
  });

  it("stops on a real-sized floor when a sample-sized export arrives", async () => {
    const source = fixtureSource(portal, { enforceMinRows: true });
    await expect(run({ source, out, prev: null, now: RECORDED, site: SITE })).rejects.toThrow(/fewer than \d+ cannot be right/);
  });

  it("keeps the last good data when a later run fails", async () => {
    await runFixtures(out);
    const before = readFileSync(join(out, "index.json"), "utf8");
    const next = join(tmp.dir, "next");
    // The export comes back with a third of its rows.
    edit<Row[]>(permitsRows(), (rows) => rows.filter((row) => row.address !== null && row.geo_point_2d !== null).slice(0, Math.floor(rows.length / 3)));
    await expect(runFixtures(next, { fixtures: portal, prev: out, now: new Date("2026-12-25T20:00:00Z") })).rejects.toThrow(
      /rows, down from \d+ last run/,
    );
    expect(existsSync(next)).toBe(false);
    expect(readFileSync(join(out, "index.json"), "utf8")).toBe(before);
  });

  it("stops when the newest record is a month older than it was", async () => {
    await runFixtures(out);
    edit<Row[]>(permitsRows(), (rows) => rows.filter((row) => String(row.issuedate) < "2026-11-01"));
    await expect(
      runFixtures(join(tmp.dir, "next"), { fixtures: portal, prev: out, now: new Date("2026-12-25T20:00:00Z") }),
    ).rejects.toThrow(/the newest record is 2026-10-\d\d, and last run it was 2026-12-22/);
  });

  it("reads the recorded metadata as it stands", () => {
    for (const spec of Object.values(DATASETS)) {
      expect(() => parseMeta(spec, readJson(join(FIXTURES, `${spec.id}.meta.json`)))).not.toThrow();
    }
  });
});

describe("the next run", () => {
  let tmp: ReturnType<typeof scratch>;
  let first: string;
  beforeEach(async () => {
    tmp = scratch();
    first = join(tmp.dir, "first");
    await runFixtures(first);
  });
  afterEach(() => { tmp.remove(); });

  const spy = (portal: string): { source: Source; asked: string[] } => {
    const inner = fixtureSource(portal);
    const asked: string[] = [];
    return { asked, source: { fetch: (key, from) => { asked.push(key); return inner.fetch(key, from); } } };
  };

  it("with nothing new reports nothing new, and keeps every first-seen date", async () => {
    const second = join(tmp.dir, "second");
    const summary = await runFixtures(second, { prev: first, now: new Date("2026-12-26T20:00:00Z") });
    expect(summary).toMatchObject({ added: 0, moved: 0, addressesReused: true });
    const a = published(first);
    const b = published(second);
    expect(b.records.length).toBe(a.records.length);
    for (const record of b.records) expect(record.seen, record.id).toBe(a.byId.get(record.id)?.seen);
    expect(b.changes.changes).toEqual(a.changes.changes);
    expect(b.changes.baseline).toBe("2026-12-24");
    // A housing project has no date of its own; it keeps the day it was first seen.
    expect(b.records.find((record) => record.kind === "housing")?.date).toBe("2026-12-24");
  });

  it("does not download the address file again within a week, and does after it", async () => {
    const soon = spy(FIXTURES);
    await run({ source: soon.source, out: join(tmp.dir, "soon"), prev: first, now: new Date("2026-12-30T20:00:00Z"), site: SITE });
    expect(soon.asked).not.toContain("addresses");
    const later = spy(FIXTURES);
    const summary = await run({ source: later.source, out: join(tmp.dir, "later"), prev: first, now: new Date("2026-12-31T20:00:00Z"), site: SITE });
    expect(later.asked).toContain("addresses");
    expect(summary.addressesReused).toBe(false);
  });

  it("records a new permit and a hearing vote as changes dated in Pacific time", async () => {
    const portal = fixtureCopy(tmp.dir);
    edit<Row[]>(join(portal, "issued-building-permits.rows.json"), (rows) => {
      const template = rows.find((row) => row.permitnumber === "DB-2026-02796");
      return [...rows, { ...template, permitnumber: "BP-2026-09999", issuedate: "2026-12-29", address: "3540 W 22ND AVENUE, Vancouver, BC" }];
    });
    edit<Row[]>(join(portal, "council-voting-records.rows.json"), (rows) => [
      ...rows,
      {
        meeting_id: 19001,
        meeting_type: "Public Hearing",
        vote_date: "2027-01-19T00:00:00+00:00",
        vote_number: "12200",
        agenda_description: "2. Miscellaneous Amendments Concerning CD-1 (475) By-law No. 9763 for 26 Southwest Marine Drive",
        decision: "Carried Unanimously",
      },
    ]);
    const second = join(tmp.dir, "second");
    // 05:30 UTC on Jan 23 is 21:30 on Jan 22 in Vancouver.
    const summary = await runFixtures(second, { fixtures: portal, prev: first, now: new Date("2027-01-23T05:30:00Z") });
    expect(summary).toMatchObject({ added: 1, moved: 1 });
    const data = published(second);
    expect(data.byId.get("BP-2026-09999")).toMatchObject({ seen: "2027-01-22", issued: "2026-12-29" });
    expect(data.byId.get("CV-26-SW-MARINE-DRIVE")).toMatchObject({ stage: "hearing-voted", stageDate: "2027-01-19", seen: "2026-12-15" });
    const fresh = data.changes.changes.filter((entry) => entry.date === "2027-01-22");
    expect(fresh.map((entry) => [entry.type, entry.id, entry.from ?? null, entry.to ?? null])).toEqual([
      ["new", "BP-2026-09999", null, null],
      ["stage", "CV-26-SW-MARINE-DRIVE", "referred", "hearing-voted"],
    ]);
    expect(readFileSync(join(second, "feeds", "marpole.xml"), "utf8")).toContain("Stage changed: Miscellaneous Amendments");
  });
});

describe("the change log", () => {
  const permit = (id: string, issued: string): PermitRecord => ({
    id, kind: "permit", title: "1 TEST ST", area: "Kitsilano", lat: 49.26, lon: -123.15, date: issued, seen: issued,
    url: "https://opendata.vancouver.ca/", work: "new", workLabel: "New Building", issued, applied: null, value: null,
    uses: [], specificUses: [], excerpt: null, storeys: null, units: null,
  });

  it("drops entries older than it promises to keep", () => {
    const a = diff([permit("BP-2026-00001", "2026-12-20")], null, "2026-12-24");
    expect(a.changes.changes).toHaveLength(1);
    const later = "2027-04-20";
    const b = diff([permit("BP-2026-00001", "2026-12-20")], { records: a.records, changes: a.changes }, later);
    expect(KEEP_CHANGES_DAYS).toBe(120);
    expect(b.changes.changes).toHaveLength(0);
    expect(b.changes.keptDays).toBe(120);
  });

  it("notes a housing project that leaves the list, without guessing why", () => {
    const project: AnyRecord = {
      id: "NMH-1", kind: "housing", title: "1 Test St", area: "Kitsilano", lat: 49.26, lon: -123.15, date: "2026-12-24",
      seen: "2026-12-24", url: "https://app.vancouver.ca/x", status: "Under Construction", units: 10, operator: null,
    };
    const a = diff([project], null, "2026-12-24");
    const b = diff([], { records: a.records, changes: a.changes }, "2027-01-05");
    expect(b.changes.changes[0]).toMatchObject({ type: "removed", id: "NMH-1", from: "Under Construction", date: "2027-01-05" });
    expect(b.changes.changes[0]?.text).not.toMatch(/completed|cancelled|withdrawn/i);
  });
});

describe("an Atom feed", () => {
  it("escapes what it is given and closes what it opens", () => {
    const xml = atomFeed({
      site: SITE,
      area: null,
      generated: "2026-12-24T20:00:00.000Z",
      changes: [
        { date: "2026-12-22", type: "new", id: "BP-2026-00001", kind: "permit", category: "new", title: 'A & B <Lofts> "East"', area: null, text: "Fish & chips <shop>." },
      ],
    });
    expect(xml).toContain("New: A &amp; B &lt;Lofts&gt; &quot;East&quot;");
    expect(xml).toContain("<updated>2026-12-22T20:00:00Z</updated>");
    expect(xml).not.toMatch(/&(?!amp;|lt;|gt;|quot;)/);
  });
});
