import { pathToFileURL } from "node:url";

import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DataStore } from "../src/data.js";
import { ATTRIBUTION, MAX_RESULTS, SERVER_NAME, SERVER_VERSION, createServer } from "../src/server.js";
import { RECORDED, runFixtures, scratch } from "./fixtures.js";
import { ERAS, call, textOf } from "./helpers.js";

const TOOLS = ["changes_since", "find_address", "get_record", "how_to_comment", "nearby_records", "pending_hearings"];

const work = scratch();
let store: DataStore;

beforeAll(async () => {
  await runFixtures(work.dir);
  store = new DataStore({ base: pathToFileURL(`${work.dir}/`), cacheDir: `${work.dir}/cache` });
});
afterAll(() => {
  work.remove();
});

async function connect(mode: (typeof ERAS)[number]["mode"]): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" }, { versionNegotiation: { mode } });
  // serveStdio is what answers both eras; a bare connect() speaks only the older one.
  serveStdio(() => createServer({ store, now: () => RECORDED }), { transport: serverSide });
  await client.connect(clientSide);
  return client;
}

describe.each(ERAS)("the server in $era", ({ mode, negotiated }) => {
  let client: Client;
  beforeAll(async () => {
    client = await connect(mode);
  });
  afterAll(async () => {
    await client.close();
  });

  it("negotiates the era and names itself", () => {
    expect(client.getNegotiatedProtocolVersion()).toBe(negotiated);
    expect(client.getServerVersion()).toMatchObject({ name: SERVER_NAME, version: SERVER_VERSION });
    expect(client.getInstructions()).toContain("no comment deadlines");
  });

  it("offers six tools, every one read-only, with strict input and an output schema", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(TOOLS);
    for (const tool of tools) {
      expect(tool.annotations, tool.name).toMatchObject({ readOnlyHint: true, idempotentHint: true, openWorldHint: true });
      expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
      expect(tool.outputSchema, tool.name).toBeDefined();
      expect(tool.description?.length ?? 0, tool.name).toBeGreaterThan(60);
    }
  });

  it("rejects an argument the schema does not name", async () => {
    const result = await call(client, "nearby_records", { address: "3536 W 22nd Ave", radius: 500 }).catch((error: unknown) => ({
      isError: true,
      content: [{ type: "text", text: String(error) }],
    }));
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/radius/);
  });

  it("finds an address in the city's form", async () => {
    const result = await call(client, "find_address", { query: "3536 west 22nd avenue" });
    expect(result.isError).not.toBe(true);
    const { matches } = result.structuredContent as { matches: { address: string; precision: string; lat: number }[] };
    expect(matches[0]).toMatchObject({ address: "3536 W 22ND AV", precision: "exact" });
    expect(matches.length).toBeLessThanOrEqual(6);
  });

  it("lists what is near an address, nearest first, with the city's link and the licence line", async () => {
    const result = await call(client, "nearby_records", { address: "3536 W 22nd Ave", radius_m: 500 });
    expect(result.isError).not.toBe(true);
    const out = result.structuredContent as {
      centre: { label: string; precision: string };
      total: number;
      records: { id: string; distance_m: number; city_url: string; category: string; can_still_comment: boolean; comment_note: string }[];
      attribution: string;
      freshness: { generated: string; stale_cache: boolean };
    };
    expect(out.centre).toMatchObject({ label: "3536 W 22ND AV", precision: "exact" });
    expect(out.total).toBeGreaterThan(5);
    expect(out.records.length).toBeLessThanOrEqual(20);
    const distances = out.records.map((record) => record.distance_m);
    expect(distances).toEqual([...distances].sort((a, b) => a - b));
    for (const record of out.records) {
      expect(record.distance_m).toBeLessThanOrEqual(500);
      expect(record.city_url).toMatch(/^https:\/\/opendata\.vancouver\.ca\//);
      expect(record.category).not.toBe("alteration");
      expect(record.comment_note.length).toBeGreaterThan(20);
    }
    expect(out.attribution).toBe(ATTRIBUTION);
    expect(out.freshness).toEqual({ generated: RECORDED.toISOString(), stale_cache: false });
    expect(textOf(result)).toContain("Open Government Licence");
    expect(textOf(result)).toContain("not a City of Vancouver service");
  });

  it("takes coordinates, a category filter and a limit, and says how many it left out", async () => {
    const result = await call(client, "nearby_records", { lat: 49.2625, lon: -123.0975, radius_m: 3000, categories: ["alteration"], limit: 3 });
    const out = result.structuredContent as { total: number; records: { category: string }[]; centre: { precision: string } };
    expect(out.centre.precision).toBe("point");
    expect(out.records).toHaveLength(3);
    expect(out.total).toBeGreaterThan(3);
    expect(new Set(out.records.map((record) => record.category))).toEqual(new Set(["alteration"]));
    expect(textOf(result)).toContain(`${out.total} records`);
    expect(textOf(result)).toContain("showing the nearest 3");
  });

  it.each([
    [{}, /address/],
    [{ address: "3536 W 22nd Ave", lat: 49.25, lon: -123.1 }, /not both/],
    [{ lat: 49.25 }, /lat and lon/],
    [{ lat: 49.0, lon: -123.1 }, /lat/],
    [{ address: "1 Yonge Street" }, /No address/],
    [{ address: "3536 W 22nd Ave", since: "2026-02-30" }, /calendar date/],
  ])("explains what is wrong with %j", async (args, message) => {
    const result = await call(client, "nearby_records", args);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(message);
  });

  it("refuses a radius or limit past the bounds", async () => {
    for (const args of [{ lat: 49.25, lon: -123.1, radius_m: 30000 }, { lat: 49.25, lon: -123.1, limit: MAX_RESULTS + 1 }]) {
      const result = await call(client, "nearby_records", args).catch(() => ({ isError: true, content: [] }));
      expect(result.isError).toBe(true);
    }
  });

  it("returns one record with its votes", async () => {
    const result = await call(client, "get_record", { id: "CV-26-SW-MARINE-DRIVE" });
    expect(result.isError).not.toBe(true);
    const out = result.structuredContent as { record: { can_still_comment: boolean; area: string; city_url: string }; votes: { date: string; decision: string }[] };
    expect(out.record).toMatchObject({ can_still_comment: true, area: "Marpole" });
    expect(out.record.city_url).toContain("council-voting-records");
    expect(out.votes.length).toBeGreaterThan(0);
    expect(out.votes.at(-1)?.date).toBe("2026-12-15");
  });

  it("says so when there is no such record, and rejects a malformed id", async () => {
    const missing = await call(client, "get_record", { id: "BP-2026-99999" });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toMatch(/no record BP-2026-99999/);
    const malformed = await call(client, "get_record", { id: "../index" }).catch(() => ({ isError: true, content: [] }));
    expect(malformed.isError).toBe(true);
  });

  it("lists items referred to a hearing, leaving out old referrals unless asked", async () => {
    const live = (await call(client, "pending_hearings")).structuredContent as { records: { id: string }[]; typical_days_to_hearing: { median: number } | null };
    expect(live.records.map((record) => record.id)).toEqual(["CV-26-SW-MARINE-DRIVE"]);
    const all = (await call(client, "pending_hearings", { include_stale: true })).structuredContent as { records: { id: string; can_still_comment: boolean }[] };
    expect(all.records.length).toBe(4);
    expect(all.records.filter((record) => record.can_still_comment)).toHaveLength(1);
    const marpole = (await call(client, "pending_hearings", { area: "marpole" })).structuredContent as { area: string; records: unknown[] };
    expect(marpole).toMatchObject({ area: "Marpole" });
    expect(marpole.records).toHaveLength(1);
    const kits = (await call(client, "pending_hearings", { area: "Kitsilano" })).structuredContent as { records: unknown[] };
    expect(kits.records).toHaveLength(0);
  });

  it("names the 22 areas when the area is not one of them", async () => {
    const result = await call(client, "pending_hearings", { area: "Burnaby" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Kitsilano");
  });

  it("lists what changed since a date, newest first, within the limit", async () => {
    const result = await call(client, "changes_since", { since: "2026-12-01", limit: 5 });
    expect(result.isError).not.toBe(true);
    const out = result.structuredContent as { total: number; changes: { date: string; type: string; id: string }[] };
    expect(out.changes.length).toBeLessThanOrEqual(5);
    expect(out.total).toBeGreaterThanOrEqual(out.changes.length);
    const dates = out.changes.map((change) => change.date);
    expect(dates).toEqual([...dates].sort().reverse());
    for (const date of dates) expect(date >= "2026-12-01").toBe(true);
    const bad = await call(client, "changes_since", { since: "last week" }).catch(() => ({ isError: true, content: [] }));
    expect(bad.isError).toBe(true);
  });

  it("says where to comment, with the city's links, and what the data lacks", async () => {
    const result = await call(client, "how_to_comment");
    const out = result.structuredContent as { steps: { links: { url: string }[] }[]; sources: { licence: string; url: string }[]; not_in_the_data: string[] };
    expect(out.steps.length).toBe(3);
    for (const link of out.steps.flatMap((step) => step.links)) expect(link.url).toMatch(/^https:\/\/(vancouver\.ca|www\.shapeyourcity\.ca)\//);
    expect(out.sources.length).toBe(5);
    for (const source of out.sources) expect(source.licence).toContain("Open Government Licence");
    expect(out.not_in_the_data.join(" ")).toMatch(/closing dates/i);
  });

  it("has no resources or prompts to pretend about", () => {
    expect(client.getServerCapabilities()?.resources).toBeUndefined();
    expect(client.getServerCapabilities()?.prompts).toBeUndefined();
  });
});
