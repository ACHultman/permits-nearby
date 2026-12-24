/**
 * Turns the portal's rows into the records the site publishes. Pure
 * functions: rows in, records out, and a count of what was left out and why.
 */
import {
  ADDRESS_ORIGIN,
  ADDRESS_SHARDS,
  encodeStreet,
  findAddresses,
  pickNumber,
  shardOf,
  type ShardFile,
  type StreetPoint,
  type StreetsFile,
} from "../src/core/address.js";
import { cityDate } from "../src/core/dates.js";
import { bboxOf, inAnyPolygon, inCityBox, round5, type BBox, type Polygon } from "../src/core/geo.js";
import type { CouncilRecord, CouncilStage, CouncilVote, HousingRecord, PermitRecord, PermitWork } from "../src/core/types.js";
import { PORTAL, SchemaDriftError, type Row } from "./sources.js";

export type Skipped = Record<string, number>;
const skip = (skipped: Skipped, reason: string): void => {
  skipped[reason] = (skipped[reason] ?? 0) + 1;
};

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);
const list = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim())
    : typeof value === "string" && value.trim() !== ""
      ? value.split(",").map((item) => item.trim()).filter(Boolean)
      : [];

function point(value: unknown): { lat: number; lon: number } | null {
  if (typeof value !== "object" || value === null) return null;
  const { lat, lon } = value as { lat?: unknown; lon?: unknown };
  if (typeof lat !== "number" || typeof lon !== "number" || !inCityBox(lat, lon)) return null;
  return { lat: round5(lat), lon: round5(lon) };
}

// ---- local areas -----------------------------------------------------------

export interface Area {
  name: string;
  polygons: Polygon[];
  bbox: BBox;
}

export function normaliseAreas(rows: Row[]): Area[] {
  const areas: Area[] = [];
  for (const row of rows) {
    const name = text(row.name);
    const geometry = row.geom as { type?: unknown; coordinates?: unknown } | null;
    if (name === null || geometry === null || typeof geometry !== "object") {
      throw new SchemaDriftError("local-area-boundary: a row has no name or no geometry.");
    }
    let polygons: Polygon[];
    if (geometry.type === "Polygon") polygons = [geometry.coordinates as Polygon];
    else if (geometry.type === "MultiPolygon") polygons = geometry.coordinates as Polygon[];
    else throw new SchemaDriftError(`local-area-boundary: ${name} is a ${String(geometry.type)}, not a polygon.`);
    areas.push({ name, polygons, bbox: bboxOf(polygons) });
  }
  if (areas.length !== 22) {
    throw new SchemaDriftError(`local-area-boundary: ${areas.length} local areas. Vancouver has 22.`);
  }
  return areas.sort((a, b) => a.name.localeCompare(b.name));
}

export function areaAt(areas: Area[], lat: number, lon: number): string | null {
  for (const area of areas) {
    const [w, s, e, n] = area.bbox;
    if (lon < w || lon > e || lat < s || lat > n) continue;
    if (inAnyPolygon(lon, lat, area.polygons)) return area.name;
  }
  return null;
}

// ---- addresses -------------------------------------------------------------

export type AddressBook = Map<string, StreetPoint[]>;

export function normaliseAddresses(rows: Row[]): AddressBook {
  const book: AddressBook = new Map();
  const seen = new Set<string>();
  for (const row of rows) {
    const street = text(row.std_street);
    const civic = text(row.civic_number);
    const at = point(row.geo_point_2d);
    if (street === null || civic === null || at === null) continue;
    const number = Number.parseInt(civic, 10);
    if (!Number.isInteger(number) || number <= 0 || number > 99_999) continue;
    const key = `${number} ${street}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const points = book.get(street);
    if (points) points.push({ number, lat: at.lat, lon: at.lon });
    else book.set(street, [{ number, lat: at.lat, lon: at.lon }]);
  }
  for (const points of book.values()) points.sort((a, b) => a.number - b.number);
  return book;
}

export function buildAddressFiles(book: AddressBook, generated: string): { streets: StreetsFile; shards: ShardFile[] } {
  const shards: ShardFile[] = Array.from({ length: ADDRESS_SHARDS }, () => ({}));
  const streets: StreetsFile = { version: 1, generated, shards: ADDRESS_SHARDS, origin: { ...ADDRESS_ORIGIN }, streets: [] };
  for (const name of [...book.keys()].sort()) {
    const points = book.get(name) ?? [];
    const index = shardOf(name);
    const shard = shards[index];
    if (!shard) continue;
    shard[name] = encodeStreet(points);
    streets.streets.push([name, index, points.length]);
  }
  return { streets, shards };
}

// ---- building permits ------------------------------------------------------

const WORK: Record<string, PermitWork> = {
  "new building": "new",
  "demolition / deconstruction": "demolition",
  "addition / alteration": "alteration",
  "salvage and abatement": "salvage",
  "temporary building / structure": "temporary",
  "outdoor uses (no buildings proposed)": "outdoor",
};

const PHONE = /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;
/**
 * Paragraphs of a permit description that name people: who signed a schedule,
 * who the builder is, which clerk approved a field review. Those are dropped
 * whole, and any excerpt that still matches one of these is not published.
 */
const PERSONAL =
  /schedule\s+[a-e]\b|provided by|submitted by|prepared by|signed by|p\.\s?eng|\beng\.|architect|aibc|\bhpo\b|\bqp\b|okay for|ok for|as per\b|\bowner\b|applicant|contractor|builder|contact|company name|\bletter\b|\bmr\.|\bms\.|\bmrs\.|\bdr\.|\bdba\b|licen[cs]e\s*#|c\/o|attn/i;
/** "by Jane Doe", "per J. Doe": a capitalised first and last name after a word that introduces a person. */
const NAMED = /\b(?:by|per|from)\s+[A-Z][a-z]+\s+(?:[A-Z]\.\s*)?[A-Z][a-z]{2,}\b(?!\s+(?:Street|St|Avenue|Ave|Drive|Road|Group|Building|Centre|Center|Mall|Park|Place)\b)/;
const BOILERPLATE = /^(note:|related permit|\*+|this permit|address information|address and suite|\d+\.|#\d)/i;
export const EXCERPT_MAX = 280;

/**
 * The part of the city's free-text description that says what the work is.
 * It takes the first paragraph that reads like a scope of work, strips the
 * category prefix, and cuts it at a sentence end. Returns null when nothing
 * passes, which is better than publishing a name.
 */
export function excerptOf(description: string | null): string | null {
  if (description === null) return null;
  const paragraphs = description
    .replace(/\\t|\t/g, " ")
    .split(/\r?\n+/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  for (const paragraph of paragraphs) {
    // "Low Density Housing - New Building - To construct…" keeps what follows the labels.
    let body = paragraph.replace(/^(?:[A-Z][\w/&,. ]{2,60}\s-\s){1,3}/, "");
    if (/^field review\b/i.test(paragraph) && body.length < 40) continue;
    if (body.length < 30 || BOILERPLATE.test(body)) continue;
    if (body.length > EXCERPT_MAX) {
      const cut = body.slice(0, EXCERPT_MAX);
      const stop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("; "));
      body = stop > 80 ? cut.slice(0, stop + 1) : `${cut.slice(0, cut.lastIndexOf(" "))} …`;
    }
    if (PERSONAL.test(body) || NAMED.test(body) || PHONE.test(body) || EMAIL.test(body)) return null;
    return body;
  }
  return null;
}

const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const COUNT = `(\\d{1,4}|${WORDS.slice(1).join("|")})`;

/** A number the excerpt states once. Two different numbers means the text is about more than one thing. */
function single(matches: Iterable<RegExpMatchArray>, max: number): number | null {
  const values = new Set<number>();
  for (const match of matches) {
    const word = (match[1] ?? "").toLowerCase();
    const n = WORDS.includes(word) ? WORDS.indexOf(word) : Number(word);
    if (Number.isInteger(n) && n > 0 && n <= max) values.add(n);
  }
  const [only] = values;
  return values.size === 1 && only !== undefined ? only : null;
}

export function storeysOf(excerpt: string | null): number | null {
  if (excerpt === null) return null;
  return single(excerpt.matchAll(new RegExp(`(?<![\\d./])\\b${COUNT}[\\s-]*storey`, "gi")), 99);
}

export function unitsOf(excerpt: string | null): number | null {
  if (excerpt === null) return null;
  return single(
    excerpt.matchAll(
      new RegExp(
        `(?<![\\d./#])\\b${COUNT}(?:[\\s-]unit\\b|\\s+(?:(?:new|secured|market|strata|social|rental|residential|dwelling|housing|non-market|below-market)[\\s-]+){1,4}units\\b)`,
        "gi",
      ),
    ),
    5000,
  );
}

export function permitUrl(permitNumber: string): string {
  // The portal's table view, searched for the permit number. It lists that permit and any other that mentions it.
  return `${PORTAL}/explore/assets/issued-building-permits/view/?search=${encodeURIComponent(permitNumber)}`;
}

export function normalisePermits(rows: Row[], areas: Area[], from: string): { records: PermitRecord[]; skipped: Skipped } {
  const skipped: Skipped = {};
  const byId = new Map<string, PermitRecord>();
  const names = new Set(areas.map((area) => area.name));
  for (const row of rows) {
    const id = text(row.permitnumber);
    const issued = cityDate(row.issuedate);
    const workLabel = text(row.typeofwork);
    const address = text(row.address);
    if (id === null || issued === null || workLabel === null || address === null) {
      skip(skipped, "missing a required field");
      continue;
    }
    if (!/^[A-Z]{2}-\d{4}-\d{5}$/.test(id)) {
      skip(skipped, "permit number not in the usual form");
      continue;
    }
    if (issued < from) {
      skip(skipped, "issued before the window");
      continue;
    }
    const at = point(row.geo_point_2d);
    let area = text(row.geolocalarea);
    if (area !== null && !names.has(area)) area = null;
    if (area === null && at !== null) area = areaAt(areas, at.lat, at.lon);
    const excerpt = excerptOf(text(row.projectdescription));
    const value = typeof row.projectvalue === "number" && Number.isFinite(row.projectvalue) ? row.projectvalue : null;
    byId.set(id, {
      id,
      kind: "permit",
      // "3538 W 22ND AVENUE, Vancouver, BC V6S 1J3": the city and postal code add nothing here.
      title: address.replace(/,\s*Vancouver,\s*BC.*$/i, ""),
      area: at === null ? null : area,
      lat: at?.lat ?? null,
      lon: at?.lon ?? null,
      date: issued,
      seen: issued,
      url: permitUrl(id),
      work: WORK[workLabel.toLowerCase()] ?? "other",
      workLabel,
      issued,
      applied: cityDate(row.permitnumbercreateddate),
      value,
      uses: list(row.propertyuse),
      specificUses: list(row.specificusecategory),
      excerpt,
      storeys: storeysOf(excerpt),
      units: unitsOf(excerpt),
    });
  }
  return { records: [...byId.values()].sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id)), skipped };
}

// ---- council votes ---------------------------------------------------------

const ZONING = /rezoning|text amendment|\bCD-1\b/i;
const LABEL = /^(?:Referral of\s+)?(?:Item\s+)?((?:RR|UB|R|A|B)?\d+[a-z]?)\.\s*/;
const MOTION =
  /\s+[-\u2013]\s+((?:amend|motion|adopted on consent|withdraw|refer|extension|extend|postpone|main motion|new recommendation|reconsider|waive|later this|defer)[^]*)$/i;
const PROCEDURAL = /^(extension|extend|postpone|refer|defer|withdraw)/i;

export interface AgendaTitle {
  /** "RR8", "4", "UB2", or "". */
  item: string;
  /** The title with the label and motion removed. */
  subject: string;
  /** "Amendment", "Motion as Approved", or "". */
  motion: string;
}

/** Splits "RR8. CD-1 Rezoning: 1550 West 11th Avenue - Amendment" into its three parts. */
export function parseAgendaTitle(raw: string): AgendaTitle {
  // The portal's export carries a few titles with a mis-decoded dash.
  let rest = raw.replace(/\\t|\t/g, " ").replace(/\u00e2\u20ac\u201c/g, "-").replace(/\s+/g, " ").trim();
  let item = "";
  const label = LABEL.exec(rest);
  if (label) {
    item = label[1] ?? "";
    rest = rest.slice(label[0].length);
  }
  let motion = "";
  const tail = MOTION.exec(rest);
  if (tail) {
    motion = (tail[1] ?? "").trim();
    rest = rest.slice(0, tail.index);
  }
  return { item, subject: rest.trim(), motion };
}

function stageOf(votes: CouncilVote[]): { stage: CouncilStage; stageDate: string } {
  let stage: CouncilStage = "council-voted";
  let stageDate = votes[0]?.date ?? "";
  for (const vote of votes) {
    if (PROCEDURAL.test(vote.motion)) continue;
    if (vote.meeting === "Public Hearing") stage = "hearing-voted";
    else if (vote.item.startsWith("RR") && vote.decision.startsWith("Carried")) stage = "referred";
    else stage = "council-voted";
    stageDate = vote.date;
  }
  return { stage, stageDate };
}

export function councilUrl(addressText: string): string {
  const params = new URLSearchParams({ search: `"${addressText}"`, sort: "-vote_date" });
  return `${PORTAL}/explore/assets/council-voting-records/view/?${params.toString()}`;
}

export function normaliseVotes(
  rows: Row[],
  book: AddressBook,
  areas: Area[],
  from: string,
): { records: CouncilRecord[]; skipped: Skipped } {
  const skipped: Skipped = {};
  const streets = new Set(book.keys());
  interface Matter {
    key: string;
    number: number;
    street: string;
    addressText: string;
    votes: Map<string, CouncilVote & { subject: string }>;
  }
  const matters = new Map<string, Matter>();
  for (const row of rows) {
    const description = text(row.agenda_description);
    const date = cityDate(row.vote_date);
    const meeting = text(row.meeting_type);
    const decision = text(row.decision);
    const voteNumber = text(row.vote_number);
    const meetingId = typeof row.meeting_id === "number" ? row.meeting_id : null;
    if (description === null || date === null || meeting === null || decision === null || voteNumber === null || meetingId === null) {
      skip(skipped, "missing a required field");
      continue;
    }
    if (date < from) {
      skip(skipped, "voted before the window");
      continue;
    }
    if (!ZONING.test(description)) {
      skip(skipped, "not a zoning item");
      continue;
    }
    const title = parseAgendaTitle(description);
    const first = findAddresses(title.subject, streets)[0];
    if (!first) {
      skip(skipped, "no civic address in the title");
      continue;
    }
    const key = `${first.number} ${first.street}`;
    let matter = matters.get(key);
    if (!matter) {
      matter = { key, number: first.number, street: first.street, addressText: first.text, votes: new Map() };
      matters.set(key, matter);
    }
    matter.votes.set(`${meetingId}/${voteNumber}`, {
      date,
      meeting,
      meetingId,
      item: title.item,
      motion: title.motion,
      decision,
      subject: title.subject,
    });
  }

  const records: CouncilRecord[] = [];
  for (const matter of matters.values()) {
    const withSubject = [...matter.votes.entries()]
      .sort((a, b) => a[1].date.localeCompare(b[1].date) || a[0].localeCompare(b[0], "en", { numeric: true }))
      .map(([, vote]) => vote);
    const latest = withSubject[withSubject.length - 1];
    if (!latest) continue;
    const votes: CouncilVote[] = withSubject.map(({ subject: _subject, ...vote }) => vote);
    const { stage, stageDate } = stageOf(votes);
    const picked = pickNumber(book.get(matter.street) ?? [], matter.number);
    const lat = picked ? round5(picked.point.lat) : null;
    const lon = picked ? round5(picked.point.lon) : null;
    if (!picked) skip(skipped, "address not in the city's address file (kept, unplaced)");
    records.push({
      id: `CV-${matter.key.replace(/[^A-Z0-9]+/g, "-")}`,
      kind: "council",
      title: latest.subject,
      area: lat !== null && lon !== null ? areaAt(areas, lat, lon) : null,
      lat,
      lon,
      date: latest.date,
      seen: stageDate,
      url: councilUrl(matter.addressText.replace(/^\d+-/, "")),
      matter: /text amendment/i.test(latest.subject) ? "text-amendment" : /rezoning/i.test(latest.subject) ? "rezoning" : "other",
      stage,
      stageDate,
      votes,
      approximate: picked ? !picked.exact : false,
    });
  }
  return { records: records.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id)), skipped };
}

/** Days from the first carried referral to the first hearing vote after it, per matter. */
export function referralGaps(records: CouncilRecord[]): number[] {
  const gaps: number[] = [];
  for (const record of records) {
    const referral = record.votes.find(
      (vote) => vote.meeting !== "Public Hearing" && vote.item.startsWith("RR") && vote.decision.startsWith("Carried"),
    );
    if (!referral) continue;
    const hearing = record.votes.find((vote) => vote.meeting === "Public Hearing" && vote.date >= referral.date);
    if (!hearing) continue;
    gaps.push(Math.round((Date.parse(hearing.date) - Date.parse(referral.date)) / 86_400_000));
  }
  return gaps.sort((a, b) => a - b);
}

// ---- non-market housing ----------------------------------------------------

/** Projects that are not finished. Finished ones are a housing inventory, not something being built. */
const OPEN_STATUS = new Set(["proposed", "approved", "under construction"]);

export function normaliseHousing(rows: Row[], areas: Area[], today: string): { records: HousingRecord[]; skipped: Skipped } {
  const skipped: Skipped = {};
  const records: HousingRecord[] = [];
  for (const row of rows) {
    const index = typeof row.index_number === "number" ? row.index_number : null;
    const name = text(row.name) ?? text(row.address);
    const status = text(row.project_status);
    if (index === null || name === null || status === null) {
      skip(skipped, "missing a required field");
      continue;
    }
    if (!OPEN_STATUS.has(status.toLowerCase())) {
      skip(skipped, "completed");
      continue;
    }
    const geometry = (row.geom as { geometry?: { coordinates?: unknown } } | null)?.geometry?.coordinates;
    const at = Array.isArray(geometry) ? point({ lon: geometry[0] as unknown, lat: geometry[1] as unknown }) : null;
    let units = 0;
    for (const [field, value] of Object.entries(row)) {
      if (field.startsWith("design_") && typeof value === "number" && value > 0) units += value;
    }
    records.push({
      id: `NMH-${index}`,
      kind: "housing",
      title: text(row.address) ?? name,
      area: at ? areaAt(areas, at.lat, at.lon) : null,
      lat: at?.lat ?? null,
      lon: at?.lon ?? null,
      // The dataset has no date for an unfinished project. The pipeline's first sighting stands in.
      date: today,
      seen: today,
      // The dataset carries a link to a vancouver.ca project page for some projects. The portal's
      // row is linked instead: it shows that link, and vancouver.ca asks not to be deep-linked en masse.
      // Its search does not find "625-777 Pacific St" as written, and does find the words.
      url: `${PORTAL}/explore/assets/non-market-housing/view/?search=${encodeURIComponent((text(row.address) ?? name).replace(/[^\p{L}\p{N}]+/gu, " ").trim())}`,
      status,
      units: units > 0 ? units : null,
      operator: text(row.operator),
    });
  }
  return { records: records.sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true })), skipped };
}
