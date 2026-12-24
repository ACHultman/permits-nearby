/**
 * The five datasets the pipeline reads from the City of Vancouver Open Data
 * Portal, the fields it needs from each, and the code that fetches them.
 *
 * The portal's API is asked for metadata first. If a field this file names is
 * missing or has changed type, the run stops before any record is read.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const PORTAL = "https://opendata.vancouver.ca";
const API = `${PORTAL}/api/explore/v2.1/catalog/datasets`;

/** Says what this is and where to find it. No personal contact details. */
export const USER_AGENT = "permits-nearby-pipeline/0.1 (+https://github.com/ACHultman/permits-nearby)";

/** Wait this long between requests to the portal. */
const POLITE_DELAY_MS = 1100;
const TIMEOUT_MS = 120_000;
const ATTEMPTS = 3;

export type FieldType = "text" | "date" | "int" | "double" | "geo_point_2d" | "geo_shape";

export interface DatasetSpec {
  id: string;
  /** Field name to the type the portal must report for it. */
  fields: Record<string, FieldType>;
  /** Fewer rows than this means the export is broken, not that the city shrank. */
  minRows: number;
  /** Rows must carry these, non-null, or they are counted as bad. */
  required: string[];
  /** The run fails when more than this share of rows are bad. */
  maxBadShare: number;
  format: "json" | "geojson";
  select?: string;
  groupBy?: string;
  where?: (from: string) => string;
}

export const DATASETS = {
  permits: {
    id: "issued-building-permits",
    // The applicant and contractor fields are not listed, so they are never requested.
    fields: {
      permitnumber: "text",
      permitnumbercreateddate: "date",
      issuedate: "date",
      projectvalue: "double",
      typeofwork: "text",
      address: "text",
      projectdescription: "text",
      propertyuse: "text",
      specificusecategory: "text",
      geolocalarea: "text",
      geo_point_2d: "geo_point_2d",
    },
    minRows: 1000,
    required: ["permitnumber", "issuedate", "typeofwork", "address"],
    maxBadShare: 0.02,
    format: "json",
    where: (from) => `issuedate >= date'${from}'`,
  },
  votes: {
    id: "council-voting-records",
    fields: {
      meeting_id: "int",
      meeting_type: "text",
      vote_date: "date",
      vote_number: "text",
      agenda_description: "text",
      decision: "text",
    },
    minRows: 50,
    required: ["meeting_id", "meeting_type", "vote_date", "vote_number", "agenda_description", "decision"],
    maxBadShare: 0.02,
    format: "json",
    // One row per vote, not one per council member. Names of members are not requested.
    groupBy: "meeting_id,meeting_type,vote_date,vote_number,agenda_description,decision",
    where: (from) =>
      `vote_date >= date'${from}' and (search(agenda_description,'rezoning') or search(agenda_description,'CD-1') or search(agenda_description,'amendment'))`,
  },
  housing: {
    id: "non-market-housing",
    fields: {
      index_number: "int",
      name: "text",
      address: "text",
      project_status: "text",
      operator: "text",
      url: "text",
      geom: "geo_shape",
    },
    minRows: 100,
    // Some unfinished projects have no name yet, only an address.
    required: ["index_number", "project_status"],
    maxBadShare: 0.02,
    format: "json",
    // Unit counts are spread over two dozen design_* columns, so take them all.
    select: "*",
  },
  addresses: {
    id: "property-addresses",
    fields: { civic_number: "text", std_street: "text", geo_point_2d: "geo_point_2d" },
    minRows: 80_000,
    // About one row in a hundred is a parcel with no civic address.
    required: ["civic_number", "std_street", "geo_point_2d"],
    maxBadShare: 0.05,
    format: "json",
  },
  areas: {
    id: "local-area-boundary",
    fields: { name: "text", geom: "geo_shape" },
    minRows: 22,
    required: [],
    maxBadShare: 0,
    format: "geojson",
  },
} as const satisfies Record<string, DatasetSpec>;

export type DatasetKey = keyof typeof DATASETS;

/** Only the fields this pipeline reads are requested, unless a dataset asks for every column. */
function selectFor(spec: DatasetSpec): string | null {
  if (spec.select === "*") return null;
  return spec.select ?? spec.groupBy ?? Object.keys(spec.fields).join(",");
}

/** Raised when the portal's data is not what this pipeline was written against. Nothing is published. */
export class SchemaDriftError extends Error {
  override name = "SchemaDriftError";
}

export interface DatasetMeta {
  title: string;
  licence: string;
  portalUpdated: string | null;
  fields: Record<string, string>;
}

export type Row = Record<string, unknown>;

export interface Fetched {
  meta: DatasetMeta;
  rows: Row[];
}

interface CatalogEntry {
  fields?: { name?: unknown; type?: unknown }[];
  metas?: { default?: { title?: unknown; license?: unknown; data_processed?: unknown } };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function parseMeta(spec: DatasetSpec, body: unknown): DatasetMeta {
  const entry = body as CatalogEntry;
  if (typeof entry !== "object" || !Array.isArray(entry.fields)) {
    throw new SchemaDriftError(`${spec.id}: the portal's metadata has no field list.`);
  }
  const fields: Record<string, string> = {};
  for (const field of entry.fields) {
    if (typeof field.name === "string" && typeof field.type === "string") fields[field.name] = field.type;
  }
  for (const [name, type] of Object.entries(spec.fields)) {
    const found = fields[name];
    if (found === undefined) {
      throw new SchemaDriftError(
        `${spec.id}: the field "${name}" is gone. The portal now has: ${Object.keys(fields).sort().join(", ")}.`,
      );
    }
    if (found !== type) {
      throw new SchemaDriftError(`${spec.id}: the field "${name}" was ${type} and is now ${found}.`);
    }
  }
  const defaults = entry.metas?.default ?? {};
  const licence = typeof defaults.license === "string" ? defaults.license : "";
  if (!/open government licence/i.test(licence)) {
    throw new SchemaDriftError(
      `${spec.id}: the licence is now ${JSON.stringify(licence)}, not the Open Government Licence. Read it before publishing.`,
    );
  }
  return {
    title: typeof defaults.title === "string" ? defaults.title : spec.id,
    licence,
    portalUpdated: typeof defaults.data_processed === "string" ? defaults.data_processed : null,
    fields,
  };
}

/** Geojson exports are unwrapped so every dataset is a list of flat rows. */
export function parseRows(spec: DatasetSpec, body: unknown, minRows: number = spec.minRows): Row[] {
  let rows: unknown = body;
  if (spec.format === "geojson") {
    const features = (body as { features?: unknown }).features;
    if (!Array.isArray(features)) throw new SchemaDriftError(`${spec.id}: the export is not a feature collection.`);
    rows = features.map((feature) => {
      const f = feature as { properties?: Row; geometry?: unknown };
      return { ...(f.properties ?? {}), geom: f.geometry ?? null };
    });
  }
  if (!Array.isArray(rows)) throw new SchemaDriftError(`${spec.id}: the export is not a list of rows.`);
  if (rows.length < minRows) {
    throw new SchemaDriftError(`${spec.id}: ${rows.length} rows, and fewer than ${minRows} cannot be right.`);
  }
  let bad = 0;
  for (const row of rows) {
    if (typeof row !== "object" || row === null) {
      bad++;
      continue;
    }
    for (const name of spec.required) {
      const value = (row as Row)[name];
      if (value === null || value === undefined || value === "") {
        bad++;
        break;
      }
    }
  }
  if (bad > rows.length * spec.maxBadShare) {
    throw new SchemaDriftError(
      `${spec.id}: ${bad} of ${rows.length} rows are missing one of ${spec.required.join(", ")}. The limit is ${spec.maxBadShare * 100}%.`,
    );
  }
  return rows as Row[];
}

export interface Source {
  fetch(key: DatasetKey, from: string): Promise<Fetched>;
}

async function getJson(url: string, log: (line: string) => void): Promise<unknown> {
  let last: unknown;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const response = await fetch(url, {
        headers: { "user-agent": USER_AGENT, accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).pathname}`);
      return await response.json();
    } catch (error) {
      last = error;
      log(`  attempt ${attempt} failed: ${error instanceof Error ? error.message : String(error)}`);
      if (attempt < ATTEMPTS) await sleep(5000 * attempt);
    } finally {
      await sleep(POLITE_DELAY_MS);
    }
  }
  throw new Error(`Could not fetch ${url}: ${last instanceof Error ? last.message : String(last)}`);
}

export function exportUrl(spec: DatasetSpec, from: string): string {
  const params = new URLSearchParams();
  const select = selectFor(spec);
  if (spec.format === "json" && select !== null) params.set("select", select);
  if (spec.groupBy !== undefined) params.set("group_by", spec.groupBy);
  if (spec.where) params.set("where", spec.where(from));
  // No timezone parameter: the portal then writes a date field as the calendar
  // date the city entered, at midnight UTC, and the first ten characters are it.
  return `${API}/${spec.id}/exports/${spec.format}?${params.toString()}`;
}

/** The live portal: one metadata request and one export per dataset, a second apart. */
export function portalSource(log: (line: string) => void = () => undefined): Source {
  return {
    async fetch(key, from) {
      const spec: DatasetSpec = DATASETS[key];
      log(`${spec.id}: metadata`);
      const meta = parseMeta(spec, await getJson(`${API}/${spec.id}`, log));
      log(`${spec.id}: export`);
      const rows = parseRows(spec, await getJson(exportUrl(spec, from), log));
      log(`${spec.id}: ${rows.length} rows`);
      return { meta, rows };
    },
  };
}

/**
 * Recorded responses on disk: <dir>/<dataset>.meta.json and <dir>/<dataset>.rows.json.
 * Fixtures are samples, so the row floors are off unless `enforceMinRows` is set.
 */
export function fixtureSource(dir: string, options: { enforceMinRows?: boolean } = {}): Source {
  return {
    async fetch(key) {
      const spec: DatasetSpec = DATASETS[key];
      const read = async (name: string): Promise<unknown> => JSON.parse(await readFile(join(dir, name), "utf8"));
      const meta = parseMeta(spec, await read(`${spec.id}.meta.json`));
      const rows = parseRows(spec, await read(`${spec.id}.rows.json`), options.enforceMinRows ? spec.minRows : 1);
      return { meta, rows };
    },
  };
}
