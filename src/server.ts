import { readFileSync } from "node:fs";

import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import { MAX_QUERY_LENGTH, searchAddresses, type AddressMatch } from "./core/address.js";
import { formatDate, formatPacificDateTime, isRecent, isYmd, pacificDate } from "./core/dates.js";
import { distanceMetres, formatDistance, inCityBox } from "./core/geo.js";
import { GUIDANCE, GUIDANCE_CHECKED, facts, headline, say, voteLine } from "./core/summary.js";
import { CATEGORIES, CHANGE_TYPES, KINDS, categoryOf, slugify, type AnyRecord, type DataIndex } from "./core/types.js";
import { DataError, type DataStore } from "./data.js";

export const SERVER_NAME = "permits-nearby";
/** Read from package.json, one directory up from both src/ and dist/, so there is one place to bump. */
export const SERVER_VERSION = (
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }
).version;

// Every limit a handler enforces is declared in the schema, where the model
// can read it before it trips over it.
export const MAX_RADIUS = 3000;
export const MIN_RADIUS = 50;
export const DEFAULT_RADIUS = 500;
export const MAX_RESULTS = 50;
export const DEFAULT_RESULTS = 20;
const MAX_AREA = 40;
const ID = /^(?:[A-Z]{2}-\d{4}-\d{5}|CV-[A-Z0-9'.-]{3,60}|NMH-\d{1,6})$/;
const ID_RULE = 'An id as returned by another tool, such as "BP-2026-04028", "CV-1550-W-11TH-AV" or "NMH-832".';

export const ATTRIBUTION = "Contains information licensed under the Open Government Licence – Vancouver.";
const NOT_OFFICIAL = `This is not a City of Vancouver service. The city's own record, linked from each result, is the source of truth. ${ATTRIBUTION}`;

const INSTRUCTIONS = [
  "Building permits issued, council votes on rezonings, and unfinished non-market housing projects near a place in Vancouver, BC, from the city's open data.",
  "Start with nearby_records, which takes an address or coordinates. Use find_address only when an address is ambiguous.",
  "Ids come from nearby_records, pending_hearings and changes_since; pass one to get_record for the votes and the city's link.",
  "The open data has no applications still under review, no comment deadlines and no hearing dates: when asked about those, call how_to_comment and say so.",
  "Repeat only what a result states. Do not infer height, unit counts or approval from a record that does not give them.",
].join(" ");

// ---- wire shapes -----------------------------------------------------------

const recordShape = z.object({
  id: z.string().describe("Pass it to get_record."),
  kind: z.enum(KINDS),
  category: z.enum(CATEGORIES),
  title: z.string().describe("The address or agenda title as the city wrote it."),
  area: z.string().nullable().describe("Local area, or null if the record could not be placed."),
  date: z.string().describe("Issue date, latest vote date, or first-seen date. YYYY-MM-DD."),
  headline: z.string().describe("What the record is, by rule from its fields."),
  facts: z.array(z.string()).describe("Sentences assembled from the record's fields."),
  city_excerpt: z.string().nullable().describe("The city's own description, shortened. Quote it; do not embellish it."),
  can_still_comment: z.boolean().describe("True only for an item referred to a public hearing with no hearing vote on record."),
  comment_note: z.string(),
  first_seen: z.string().describe("When this tool's pipeline first saw the record. YYYY-MM-DD."),
  new_this_week: z.boolean(),
  distance_m: z.number().int().nullable().describe("Metres from the search centre, when there is one."),
  lat: z.number().nullable(),
  lon: z.number().nullable(),
  city_url: z.string().describe("The city's page for this record."),
});
type WireRecord = z.infer<typeof recordShape>;

const voteShape = z.object({
  date: z.string(),
  meeting: z.string(),
  item: z.string(),
  motion: z.string(),
  decision: z.string(),
});

const freshnessShape = z.object({
  generated: z.string().describe("When the published data was built, ISO 8601 UTC."),
  stale_cache: z.boolean().describe("True when the network could not be reached and an older cached copy was used."),
});

function toWire(record: AnyRecord, today: string, distance: number | null): WireRecord {
  const said = say(record, today);
  return {
    id: record.id,
    kind: record.kind,
    category: categoryOf(record),
    title: record.title,
    area: record.area,
    date: record.date,
    headline: headline(record),
    facts: facts(record, today),
    city_excerpt: record.kind === "permit" ? record.excerpt : null,
    can_still_comment: said.open,
    comment_note: said.text,
    first_seen: record.seen,
    new_this_week: isRecent(record.seen, today),
    distance_m: distance === null ? null : Math.round(distance),
    lat: record.lat,
    lon: record.lon,
    city_url: record.url,
  };
}

const line = (record: WireRecord): string =>
  `${record.id}  ${record.title}${record.distance_m === null ? "" : ` (${formatDistance(record.distance_m)})`}: ${record.headline}, ${formatDate(record.date)}`;

// ---- results ---------------------------------------------------------------

/**
 * A result says the same thing twice: `structuredContent` for a client that
 * wants data, checked against the tool's output schema, and text for a client
 * or a model that reads prose.
 */
function ok<T extends Record<string, unknown>>(text: string, structuredContent: T) {
  return { content: [{ type: "text" as const, text }], structuredContent };
}

/**
 * A tool execution error. The model reads the text, fixes its arguments and
 * tries again, so the text has to say what was wrong and what would be right.
 */
function fail(text: string): CallToolResult & { isError: true } {
  return { content: [{ type: "text", text }], isError: true };
}

/** Failures the data layer expects become tool errors. Anything else is a bug, and is reported as one. */
function failure(error: unknown): CallToolResult & { isError: true } {
  if (error instanceof DataError) return fail(error.message);
  console.error(`${SERVER_NAME}: unexpected error:`, error);
  return fail("Something went wrong inside the server. The details are in its log (stderr), not here.");
}

// ---- server ----------------------------------------------------------------

export interface ServerOptions {
  store: DataStore;
  /** Injectable clock, so tests do not depend on today's date. */
  now?: () => Date;
}

const READ_ONLY = { readOnlyHint: true, idempotentHint: true, openWorldHint: true } as const;

/**
 * Builds one server instance. The stdio entry calls this once per
 * connection, so the store, with its cache, is passed in.
 */
export function createServer({ store, now = () => new Date() }: ServerOptions): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, title: "Permits Nearby", version: SERVER_VERSION },
    { instructions: INSTRUCTIONS },
  );

  const freshness = (index: DataIndex): z.infer<typeof freshnessShape> => ({
    generated: index.generated,
    stale_cache: store.staleSince !== null,
  });
  const freshnessLine = (index: DataIndex): string =>
    `Data built ${formatPacificDateTime(new Date(index.generated))}${store.staleSince !== null ? " (from a cached copy; the network could not be reached)" : ""}.`;

  async function areaSlug(name: string | undefined): Promise<{ slug?: string; name?: string; error?: string }> {
    if (name === undefined) return {};
    const index = await store.index();
    const found = index.areas.find((area) => area.slug === slugify(name));
    if (!found) return { error: `There is no local area called ${JSON.stringify(name)}. The 22 areas are: ${index.areas.map((a) => a.name).join(", ")}.` };
    return { slug: found.slug, name: found.name };
  }

  server.registerTool(
    "find_address",
    {
      title: "Find a Vancouver address",
      description: [
        "Look up a civic address in the City of Vancouver's address file and return its coordinates.",
        "Use it when nearby_records says an address is ambiguous or not found, or when the user asks where an address is.",
        "Do not call it before nearby_records as a matter of course: nearby_records takes an address directly.",
        "It covers the City of Vancouver only, not Burnaby, Richmond, UBC or the North Shore.",
      ].join(" "),
      inputSchema: z.strictObject({
        query: z
          .string()
          .min(3, "Give a street name, with a civic number if you have one.")
          .max(MAX_QUERY_LENGTH)
          .describe('A civic number and street, e.g. "3538 W 22nd Ave" or "1200 Main Street". A street alone returns its middle.'),
      }),
      outputSchema: z.object({
        matches: z
          .array(
            z.object({
              address: z.string().describe("In the city's form, e.g. 3538 W 22ND AV."),
              lat: z.number(),
              lon: z.number(),
              precision: z.enum(["exact", "nearest", "street"]).describe("exact: the number is in the city's file. nearest: the closest number on that street. street: the middle of the street."),
            }),
          )
          .describe("Best first. At most 6."),
      }),
      annotations: READ_ONLY,
    },
    async ({ query }) => {
      try {
        const matches = (await searchAddresses(query, store)).map(({ address, lat, lon, precision }) => ({ address, lat, lon, precision }));
        if (matches.length === 0) {
          return ok(`No address in the city's file matches ${JSON.stringify(query)}. Check the street name; this covers the City of Vancouver only.`, { matches });
        }
        return ok(
          [`${matches.length} ${matches.length === 1 ? "match" : "matches"}.`, ...matches.map((m) => `${m.address} (${m.precision}): ${m.lat}, ${m.lon}`)].join("\n"),
          { matches },
        );
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "nearby_records",
    {
      title: "Records near a place",
      description: [
        "List building permits issued, council votes on rezonings and unfinished non-market housing projects within a radius of a Vancouver address or point, nearest first.",
        "Use it for questions like what is being built near an address, or what council decided about a site.",
        "Give either address, or lat and lon. It does not list applications still under review or any comment deadline: for those call how_to_comment.",
      ].join(" "),
      inputSchema: z.strictObject({
        address: z.string().min(3).max(MAX_QUERY_LENGTH).optional().describe('A Vancouver civic address, e.g. "3538 W 22nd Ave". Use this or lat and lon.'),
        lat: z.number().min(49.19).max(49.32).optional().describe("Latitude in degrees, e.g. 49.2528. Needs lon."),
        lon: z.number().min(-123.23).max(-123.02).optional().describe("Longitude in degrees, e.g. -123.1829. Needs lat."),
        radius_m: z.number().int().min(MIN_RADIUS).max(MAX_RADIUS).optional().describe(`Radius in metres. Defaults to ${DEFAULT_RADIUS}.`),
        categories: z
          .array(z.enum(CATEGORIES))
          .max(CATEGORIES.length)
          .optional()
          .describe('Only these categories. Defaults to all but "alteration" and "other-permit", which are mostly interior work.'),
        since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A date as YYYY-MM-DD.").optional().describe('Only records dated on or after this day, e.g. "2026-06-01". The data goes back two years.'),
        limit: z.number().int().min(1).max(MAX_RESULTS).optional().describe(`Most records to return. Defaults to ${DEFAULT_RESULTS}.`),
      }),
      outputSchema: z.object({
        centre: z.object({ label: z.string(), lat: z.number(), lon: z.number(), precision: z.enum(["exact", "nearest", "street", "point"]) }),
        radius_m: z.number().int(),
        total: z.number().int().describe("Matches before the limit was applied."),
        records: z.array(recordShape).describe("Nearest first."),
        other_addresses: z.array(z.string()).describe("Other addresses the query could have meant."),
        freshness: freshnessShape,
        attribution: z.string(),
      }),
      annotations: READ_ONLY,
    },
    async ({ address, lat, lon, radius_m = DEFAULT_RADIUS, categories, since, limit = DEFAULT_RESULTS }) => {
      try {
        if (since !== undefined && !isYmd(since)) return fail(`${JSON.stringify(since)} is not a calendar date. Use YYYY-MM-DD.`);
        let centre: { label: string; lat: number; lon: number; precision: AddressMatch["precision"] | "point" };
        let others: string[] = [];
        if (address !== undefined) {
          if (lat !== undefined || lon !== undefined) return fail("Give either address, or lat and lon, not both.");
          const matches = await searchAddresses(address, store);
          const [first, ...rest] = matches;
          if (!first) return fail(`No address in the city's file matches ${JSON.stringify(address)}. Try find_address with the street name alone, or give lat and lon.`);
          centre = { label: first.address, lat: first.lat, lon: first.lon, precision: first.precision };
          others = rest.map((match) => match.address);
        } else if (lat !== undefined && lon !== undefined) {
          if (!inCityBox(lat, lon)) return fail("That point is outside the City of Vancouver, which is all this covers.");
          centre = { label: `${lat.toFixed(5)}, ${lon.toFixed(5)}`, lat, lon, precision: "point" };
        } else {
          return fail('Give an address, e.g. {"address": "3538 W 22nd Ave"}, or both lat and lon.');
        }
        const today = pacificDate(now());
        const wanted = new Set<string>(categories ?? ["new", "demolition", "council", "housing"]);
        const found: { record: AnyRecord; distance: number }[] = [];
        for (const record of await store.around(centre.lat, centre.lon, radius_m)) {
          if (record.lat === null || record.lon === null) continue;
          if (!wanted.has(categoryOf(record))) continue;
          if (since !== undefined && record.date < since) continue;
          const distance = distanceMetres(centre.lat, centre.lon, record.lat, record.lon);
          if (distance <= radius_m) found.push({ record, distance });
        }
        found.sort((a, b) => a.distance - b.distance || b.record.date.localeCompare(a.record.date));
        const records = found.slice(0, limit).map(({ record, distance }) => toWire(record, today, distance));
        const index = await store.index();
        const head = [
          `${found.length} ${found.length === 1 ? "record" : "records"} within ${formatDistance(radius_m)} of ${centre.label}${
            centre.precision === "nearest" ? " (the nearest address on record to the one given)" : centre.precision === "street" ? " (the middle of the street; no number was given)" : ""
          }${records.length < found.length ? `, showing the nearest ${records.length}` : ""}.`,
          ...records.map(line),
          others.length > 0 ? `The address could also be: ${others.join("; ")}.` : "",
          freshnessLine(index),
          NOT_OFFICIAL,
        ].filter(Boolean);
        return ok(head.join("\n"), {
          centre,
          radius_m,
          total: found.length,
          records,
          other_addresses: others,
          freshness: freshness(index),
          attribution: ATTRIBUTION,
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "get_record",
    {
      title: "One record in full",
      description: [
        "Return one record by id: its facts, the city's own description where there is one, every recorded council vote for a zoning item, and the link to the city's page.",
        "Use it after nearby_records, pending_hearings or changes_since when the user asks about one result.",
        "Do not guess an id; get it from one of those tools.",
      ].join(" "),
      inputSchema: z.strictObject({
        id: z.string().regex(ID, ID_RULE).describe(ID_RULE),
      }),
      outputSchema: z.object({
        record: recordShape,
        votes: z.array(voteShape).describe("Oldest first. Empty unless the record is a council item."),
        freshness: freshnessShape,
        attribution: z.string(),
      }),
      annotations: READ_ONLY,
    },
    async ({ id }) => {
      try {
        const record = (await store.all()).find((candidate) => candidate.id === id);
        if (!record) {
          return fail(`There is no record ${id} in the published data, which covers the last two years. Ids come from nearby_records, pending_hearings or changes_since.`);
        }
        const today = pacificDate(now());
        const wire = toWire(record, today, null);
        const votes = record.kind === "council" ? record.votes.map(({ date, meeting, item, motion, decision }) => ({ date, meeting, item, motion, decision })) : [];
        const index = await store.index();
        const text = [
          `${wire.id}  ${wire.title}${wire.area === null ? "" : ` (${wire.area})`}`,
          `${wire.headline}.`,
          ...wire.facts,
          wire.city_excerpt === null ? "" : `The city's description: "${wire.city_excerpt}"`,
          ...(record.kind === "council" ? ["Recorded votes:", ...record.votes.map((vote) => `  ${voteLine(vote)}`)] : []),
          wire.comment_note,
          `City record: ${wire.city_url}`,
          freshnessLine(index),
        ].filter(Boolean);
        return ok(text.join("\n"), { record: wire, votes, freshness: freshness(index), attribution: ATTRIBUTION });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "pending_hearings",
    {
      title: "Items referred to a public hearing",
      description: [
        "List zoning items Council has referred to a public hearing for which no hearing vote is on record yet, newest referral first.",
        "Use it when the user asks what they can still comment on, or what is coming to a hearing, in the city or in one local area.",
        "It is the closest the open data gets to an upcoming hearing: it has no hearing dates, it lags Council by a week or more, and it misses items decided without a hearing. Say so, and call how_to_comment for where the dates are.",
      ].join(" "),
      inputSchema: z.strictObject({
        area: z.string().min(3).max(MAX_AREA).optional().describe('One of the 22 local areas, e.g. "Kitsilano" or "Mount Pleasant". Omit for the whole city.'),
        include_stale: z.boolean().optional().describe("Also list referrals so old the hearing has probably been held. Defaults to false."),
      }),
      outputSchema: z.object({
        area: z.string().nullable(),
        records: z.array(recordShape).describe(`Newest referral first. At most ${MAX_RESULTS}.`),
        typical_days_to_hearing: z
          .object({ matters: z.number().int(), min: z.number().int(), median: z.number().int(), max: z.number().int() })
          .nullable()
          .describe("Days from referral vote to first hearing vote, over past items in the data. Not a forecast."),
        freshness: freshnessShape,
        attribution: z.string(),
      }),
      annotations: READ_ONLY,
    },
    async ({ area, include_stale = false }) => {
      try {
        const where = await areaSlug(area);
        if (where.error !== undefined) return fail(where.error);
        const today = pacificDate(now());
        const records = (await store.pending())
          .filter((record) => where.name === undefined || record.area === where.name)
          .filter((record) => include_stale || say(record, today).open)
          .sort((a, b) => b.date.localeCompare(a.date))
          .slice(0, MAX_RESULTS)
          .map((record) => toWire(record, today, null));
        const index = await store.index();
        const gap = index.referralToHearing;
        const typical = gap === null ? null : { matters: gap.matters, min: gap.minDays, median: gap.medianDays, max: gap.maxDays };
        const text = [
          records.length === 0
            ? `No item referred to a public hearing is waiting for a hearing vote${where.name === undefined ? "" : ` in ${where.name}`}, as far as the open data shows.`
            : `${records.length} ${records.length === 1 ? "item" : "items"} referred to a public hearing with no hearing vote on record${where.name === undefined ? "" : ` in ${where.name}`}.`,
          ...records.map(line),
          typical === null ? "" : `In the data, a hearing vote has followed a referral by ${typical.min} to ${typical.max} days (median ${typical.median}, over ${typical.matters} items). That is history, not a schedule.`,
          "The open data has no hearing dates. Call how_to_comment for where the city lists them.",
          freshnessLine(index),
        ].filter(Boolean);
        return ok(text.join("\n"), { area: where.name ?? null, records, typical_days_to_hearing: typical, freshness: freshness(index), attribution: ATTRIBUTION });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "changes_since",
    {
      title: "What changed since a date",
      description: [
        "List what the daily pipeline saw change on or after a date: new records, a council item moving stage, a housing project changing status.",
        "Use it for questions like what is new this week in an area. The log keeps about four months.",
        "Do not use it to list everything near an address; that is nearby_records.",
      ].join(" "),
      inputSchema: z.strictObject({
        since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A date as YYYY-MM-DD.").describe('The first day to include, Pacific time, e.g. "2026-12-17".'),
        area: z.string().min(3).max(MAX_AREA).optional().describe('One of the 22 local areas, e.g. "Kitsilano". Omit for the whole city.'),
        categories: z.array(z.enum(CATEGORIES)).max(CATEGORIES.length).optional().describe("Only these categories. Defaults to all."),
        limit: z.number().int().min(1).max(MAX_RESULTS).optional().describe(`Most changes to return. Defaults to ${DEFAULT_RESULTS}.`),
      }),
      outputSchema: z.object({
        since: z.string(),
        area: z.string().nullable(),
        total: z.number().int().describe("Matches before the limit was applied."),
        changes: z
          .array(
            z.object({
              date: z.string(),
              type: z.enum(CHANGE_TYPES),
              id: z.string().describe("Pass it to get_record."),
              category: z.enum(CATEGORIES),
              title: z.string(),
              area: z.string().nullable(),
              from: z.string().nullable(),
              to: z.string().nullable(),
              text: z.string(),
            }),
          )
          .describe("Newest first."),
        log_starts: z.string().describe("The pipeline's first run. Entries dated before it come from the city's own dates."),
        freshness: freshnessShape,
        attribution: z.string(),
      }),
      annotations: READ_ONLY,
    },
    async ({ since, area, categories, limit = DEFAULT_RESULTS }) => {
      try {
        if (!isYmd(since)) return fail(`${JSON.stringify(since)} is not a calendar date. Use YYYY-MM-DD.`);
        const where = await areaSlug(area);
        if (where.error !== undefined) return fail(where.error);
        const log = await store.changes();
        const wanted = categories === undefined ? null : new Set<string>(categories);
        const matches = log.changes.filter(
          (entry) => entry.date >= since && (where.name === undefined || entry.area === where.name) && (wanted === null || wanted.has(entry.category)),
        );
        const changes = matches.slice(0, limit).map((entry) => ({
          date: entry.date,
          type: entry.type,
          id: entry.id,
          category: entry.category,
          title: entry.title,
          area: entry.area,
          from: entry.from ?? null,
          to: entry.to ?? null,
          text: entry.text,
        }));
        const index = await store.index();
        const text = [
          `${matches.length} ${matches.length === 1 ? "change" : "changes"} since ${formatDate(since)}${where.name === undefined ? "" : ` in ${where.name}`}${changes.length < matches.length ? `, showing the newest ${changes.length}` : ""}.`,
          ...changes.map((entry) => `${entry.date}  ${entry.type}  ${entry.id}  ${entry.title}`),
          freshnessLine(index),
        ];
        return ok(text.join("\n"), {
          since,
          area: where.name ?? null,
          total: matches.length,
          changes,
          log_starts: log.baseline,
          freshness: freshness(index),
          attribution: ATTRIBUTION,
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "how_to_comment",
    {
      title: "Where comments and hearing dates are",
      description: [
        "Say where the City of Vancouver lists applications still under review, hearing dates and the ways to comment, with links to the city's pages, and how fresh each open dataset behind this server is.",
        "Use it whenever the user asks about a comment deadline, a hearing date, or an application that is not yet decided: none of those are in the open data.",
        "It takes no arguments and returns the same guidance for every site.",
      ].join(" "),
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        checked: z.string().describe("The day the guidance was last read against the city's pages."),
        steps: z.array(z.object({ heading: z.string(), text: z.string(), links: z.array(z.object({ label: z.string(), url: z.string() })) })),
        sources: z.array(
          z.object({
            dataset: z.string(),
            url: z.string(),
            licence: z.string(),
            portal_updated: z.string().nullable(),
            newest_record: z.string().nullable(),
          }),
        ),
        not_in_the_data: z.array(z.string()),
        freshness: freshnessShape,
        attribution: z.string(),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const index = await store.index();
        const sources = index.sources.map((source) => ({
          dataset: source.dataset,
          url: source.url,
          licence: source.licence,
          portal_updated: source.portalUpdated,
          newest_record: source.newestRecord,
        }));
        const missing = [
          "Rezoning and development permit applications that are still under review.",
          "Comment periods and their closing dates.",
          "Public hearing dates and Council meeting dates.",
          "Anything Council adopted on consent or by blanket motion, which the city leaves out of its voting records.",
        ];
        const text = [
          `Checked against the city's pages on ${formatDate(GUIDANCE_CHECKED)}.`,
          ...GUIDANCE.flatMap((step) => [`${step.heading}: ${step.text}`, ...step.links.map((link) => `  ${link.label}: ${link.url}`)]),
          "Not in the open data:",
          ...missing.map((item) => `  ${item}`),
          ...sources.map((source) => `${source.dataset}: newest record ${source.newest_record ?? "n/a"}, portal updated ${source.portal_updated ?? "unknown"}.`),
          freshnessLine(index),
          NOT_OFFICIAL,
        ];
        return ok(text.join("\n"), {
          checked: GUIDANCE_CHECKED,
          steps: GUIDANCE,
          sources,
          not_in_the_data: missing,
          freshness: freshness(index),
          attribution: ATTRIBUTION,
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  return server;
}
