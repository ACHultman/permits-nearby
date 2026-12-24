/**
 * The pipeline: fetch, check, normalise, compare with the last published
 * data, and write the static files the site and the MCP server read.
 *
 * It writes nothing until everything has passed. A run that fails leaves the
 * previous files as they were, and the workflow that calls it opens an issue.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { decodeStreet, type ShardFile, type StreetsFile } from "../src/core/address.js";
import { addDays, daysBetween, pacificDate } from "../src/core/dates.js";
import {
  UNPLACED_SLUG,
  slugify,
  type AnyRecord,
  type AreaFile,
  type AreaIndexEntry,
  type ChangesFile,
  type DataIndex,
  type SourceStatus,
} from "../src/core/types.js";
import { diff } from "./diff.js";
import { allFeeds } from "./feeds.js";
import {
  buildAddressFiles,
  normaliseAddresses,
  normaliseAreas,
  normaliseHousing,
  normalisePermits,
  normaliseVotes,
  referralGaps,
  type AddressBook,
  type Skipped,
} from "./normalise.js";
import { DATASETS, PORTAL, SchemaDriftError, type DatasetKey, type DatasetMeta, type Source } from "./sources.js";

/** Permits issued and votes recorded in this many days are published. */
export const WINDOW_DAYS = 730;
/** The address file changes slowly and is the largest download, so it is fetched weekly. */
export const ADDRESS_MAX_AGE_DAYS = 7;

export interface RunOptions {
  source: Source;
  out: string;
  /** The last published data directory, or null on the first run. */
  prev: string | null;
  now: Date;
  /** The site's address, ending in a slash. */
  site: string;
  log?: (line: string) => void;
}

export interface RunSummary {
  generated: string;
  records: number;
  added: number;
  moved: number;
  unplaced: number;
  skipped: Record<string, Skipped>;
  addressesReused: boolean;
}

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

interface Previous {
  index: DataIndex;
  records: AnyRecord[];
  changes: ChangesFile;
  streets: StreetsFile | null;
  book: AddressBook | null;
}

export async function readPrevious(dir: string | null): Promise<Previous | null> {
  if (dir === null || !existsSync(join(dir, "index.json"))) return null;
  const index = await readJson<DataIndex>(join(dir, "index.json"));
  const changes = await readJson<ChangesFile>(join(dir, "changes.json"));
  const records: AnyRecord[] = [];
  for (const name of await readdir(join(dir, "areas"))) {
    if (name.endsWith(".json")) records.push(...(await readJson<AreaFile>(join(dir, "areas", name))).records);
  }
  let streets: StreetsFile | null = null;
  let book: AddressBook | null = null;
  if (existsSync(join(dir, "addr", "streets.json"))) {
    streets = await readJson<StreetsFile>(join(dir, "addr", "streets.json"));
    book = new Map();
    for (let i = 0; i < streets.shards; i++) {
      const shard = await readJson<ShardFile>(join(dir, "addr", `${i}.json`));
      for (const [street, flat] of Object.entries(shard)) book.set(street, decodeStreet(flat, streets.origin));
    }
  }
  return { index, records, changes, streets, book };
}

function status(key: DatasetKey, meta: DatasetMeta, rows: number, published: number, newest: string | null): SourceStatus {
  const id = DATASETS[key].id;
  return {
    dataset: id,
    title: meta.title,
    url: `${PORTAL}/explore/dataset/${id}/`,
    licence: meta.licence,
    portalUpdated: meta.portalUpdated,
    newestRecord: newest,
    rows,
    published,
  };
}

/** The portal can return a short or old export without an error. Compare with last time before believing it. */
function checkAgainstPrevious(sources: SourceStatus[], previous: Previous | null): void {
  if (!previous) return;
  for (const source of sources) {
    const before = previous.index.sources.find((entry) => entry.dataset === source.dataset);
    if (!before) continue;
    if (before.rows > 0 && source.rows < before.rows * 0.6) {
      throw new SchemaDriftError(
        `${source.dataset}: ${source.rows} rows, down from ${before.rows} last run. That is not a normal day.`,
      );
    }
    if (before.newestRecord !== null && source.newestRecord !== null && daysBetween(source.newestRecord, before.newestRecord) > 30) {
      throw new SchemaDriftError(
        `${source.dataset}: the newest record is ${source.newestRecord}, and last run it was ${before.newestRecord}.`,
      );
    }
  }
}

const newest = (dates: string[]): string | null => dates.reduce<string | null>((max, d) => (max === null || d > max ? d : max), null);

export async function run(options: RunOptions): Promise<RunSummary> {
  const log = options.log ?? (() => undefined);
  const generated = options.now.toISOString();
  const today = pacificDate(options.now);
  const from = addDays(today, -WINDOW_DAYS);
  const previous = await readPrevious(options.prev);
  const { source } = options;

  const areasData = await source.fetch("areas", from);
  const areas = normaliseAreas(areasData.rows);

  const addressAge = previous?.streets ? daysBetween(pacificDate(new Date(previous.streets.generated)), today) : Infinity;
  const previousAddressStatus = previous?.index.sources.find((entry) => entry.dataset === DATASETS.addresses.id);
  let book: AddressBook;
  let addressStatus: SourceStatus;
  let addressGenerated = generated;
  let addressesReused = false;
  if (previous?.book && previous.streets && previousAddressStatus && addressAge >= 0 && addressAge < ADDRESS_MAX_AGE_DAYS) {
    log(`property-addresses: reusing the index built ${addressAge} days ago`);
    book = previous.book;
    addressStatus = previousAddressStatus;
    addressGenerated = previous.streets.generated;
    addressesReused = true;
  } else {
    const data = await source.fetch("addresses", from);
    book = normaliseAddresses(data.rows);
    let count = 0;
    for (const points of book.values()) count += points.length;
    addressStatus = status("addresses", data.meta, data.rows.length, count, null);
  }
  if (book.size < 20) throw new SchemaDriftError(`property-addresses: only ${book.size} streets could be read.`);

  const permitsData = await source.fetch("permits", from);
  const permits = normalisePermits(permitsData.rows, areas, from);
  const votesData = await source.fetch("votes", from);
  const votes = normaliseVotes(votesData.rows, book, areas, from);
  const housingData = await source.fetch("housing", from);
  const housing = normaliseHousing(housingData.rows, areas, today);

  if (permits.records.length < permitsData.rows.length * 0.9) {
    throw new SchemaDriftError(
      `issued-building-permits: only ${permits.records.length} of ${permitsData.rows.length} rows could be read: ${JSON.stringify(permits.skipped)}.`,
    );
  }
  const placedPermits = permits.records.filter((record) => record.lat !== null).length;
  if (placedPermits < permits.records.length * 0.9) {
    throw new SchemaDriftError(
      `issued-building-permits: only ${placedPermits} of ${permits.records.length} permits have coordinates inside the city.`,
    );
  }

  const sources: SourceStatus[] = [
    status("permits", permitsData.meta, permitsData.rows.length, permits.records.length, newest(permits.records.map((r) => r.issued))),
    status(
      "votes",
      votesData.meta,
      votesData.rows.length,
      votes.records.length,
      newest(votes.records.flatMap((r) => r.votes.map((v) => v.date))),
    ),
    status("housing", housingData.meta, housingData.rows.length, housing.records.length, null),
    addressStatus,
    status("areas", areasData.meta, areasData.rows.length, areas.length, null),
  ];
  checkAgainstPrevious(sources, previous);

  const compared = diff(
    [...permits.records, ...votes.records, ...housing.records],
    previous ? { records: previous.records, changes: previous.changes } : null,
    today,
  );

  const byArea = new Map<string, AnyRecord[]>();
  for (const record of compared.records) {
    const slug = record.area === null || record.lat === null ? UNPLACED_SLUG : slugify(record.area);
    const list = byArea.get(slug);
    if (list) list.push(record);
    else byArea.set(slug, [record]);
  }
  const areaIndex: AreaIndexEntry[] = areas.map((area) => ({
    name: area.name,
    slug: slugify(area.name),
    bbox: area.bbox.map((value) => Math.round(value * 1e5) / 1e5) as AreaIndexEntry["bbox"],
    count: byArea.get(slugify(area.name))?.length ?? 0,
  }));
  const gaps = referralGaps(votes.records);
  const index: DataIndex = {
    version: 1,
    generated,
    from,
    sources,
    areas: areaIndex,
    unplaced: byArea.get(UNPLACED_SLUG)?.length ?? 0,
    referralToHearing:
      gaps.length >= 5
        ? {
            matters: gaps.length,
            minDays: gaps[0] ?? 0,
            medianDays: gaps[Math.floor(gaps.length / 2)] ?? 0,
            maxDays: gaps[gaps.length - 1] ?? 0,
          }
        : null,
  };

  // Everything has passed. Only now does anything touch the output directory.
  const out = options.out;
  await rm(out, { recursive: true, force: true });
  await mkdir(join(out, "areas"), { recursive: true });
  await mkdir(join(out, "addr"), { recursive: true });
  await mkdir(join(out, "feeds"), { recursive: true });
  const write = (path: string, value: unknown): Promise<void> => writeFile(join(out, path), JSON.stringify(value));
  for (const area of areaIndex) {
    await write(`areas/${area.slug}.json`, { area: area.name, records: byArea.get(area.slug) ?? [] } satisfies AreaFile);
  }
  await write(`areas/${UNPLACED_SLUG}.json`, { area: "Not placed", records: byArea.get(UNPLACED_SLUG) ?? [] } satisfies AreaFile);
  const addressFiles = buildAddressFiles(book, addressGenerated);
  await write("addr/streets.json", addressFiles.streets);
  for (const [i, shard] of addressFiles.shards.entries()) await write(`addr/${i}.json`, shard);
  // The few items that may still be open, for the whole city, so no reader has to load every area to find them.
  await write("pending.json", {
    records: compared.records.filter((record) => record.kind === "council" && record.stage === "referred"),
  });
  await write("changes.json", compared.changes);
  for (const [name, xml] of allFeeds(options.site, generated, areaIndex, compared.changes.changes)) {
    await writeFile(join(out, "feeds", name), xml);
  }
  // Written last: a reader that finds index.json finds everything it points at.
  await write("index.json", index);

  return {
    generated,
    records: compared.records.length,
    added: compared.added,
    moved: compared.moved,
    unplaced: index.unplaced,
    skipped: { permits: permits.skipped, votes: votes.skipped, housing: housing.skipped },
    addressesReused,
  };
}
