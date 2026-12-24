import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { AddressSource, ShardFile, StreetsFile } from "../src/core/address.js";
import type { AnyRecord, AreaFile, ChangesFile, DataIndex } from "../src/core/types.js";
import { run, type RunSummary } from "../pipeline/run.js";
import { fixtureSource } from "../pipeline/sources.js";

export const FIXTURES = fileURLToPath(new URL("../fixtures/portal", import.meta.url));
/** The moment the fixtures were recorded: noon on Dec 24, 2026 in Vancouver. */
export const RECORDED = new Date("2026-12-24T20:00:00Z");
export const SITE = "https://example.test/permits-nearby/";

/** A throwaway directory, removed by the returned function. */
export function scratch(): { dir: string; remove: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "permits-nearby-test-"));
  return { dir, remove: () => { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } };
}

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller says what the file holds
export const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;

/** A copy of the recorded responses that a test may damage. */
export function fixtureCopy(into: string): string {
  const dir = join(into, "portal");
  cpSync(FIXTURES, dir, { recursive: true });
  return dir;
}

export function edit<T>(path: string, change: (value: T) => T | undefined): void {
  const value = readJson<T>(path);
  writeFileSync(path, JSON.stringify(change(value) ?? value));
}

export async function runFixtures(out: string, options: { prev?: string; now?: Date; fixtures?: string } = {}): Promise<RunSummary> {
  return run({
    source: fixtureSource(options.fixtures ?? FIXTURES),
    out,
    prev: options.prev ?? null,
    now: options.now ?? RECORDED,
    site: SITE,
  });
}

export interface Published {
  index: DataIndex;
  changes: ChangesFile;
  records: AnyRecord[];
  byId: Map<string, AnyRecord>;
}

export function published(dir: string): Published {
  const index = readJson<DataIndex>(join(dir, "index.json"));
  const records: AnyRecord[] = [];
  for (const slug of [...index.areas.map((area) => area.slug), "unplaced"]) {
    records.push(...readJson<AreaFile>(join(dir, "areas", `${slug}.json`)).records);
  }
  return {
    index,
    changes: readJson<ChangesFile>(join(dir, "changes.json")),
    records,
    byId: new Map(records.map((record) => [record.id, record])),
  };
}

export function addressSource(dir: string): AddressSource & { shardsRead: number[] } {
  const shardsRead: number[] = [];
  return {
    shardsRead,
    streets: () => Promise.resolve(readJson<StreetsFile>(join(dir, "addr", "streets.json"))),
    shard: (index) => {
      shardsRead.push(index);
      return Promise.resolve(readJson<ShardFile>(join(dir, "addr", `${index}.json`)));
    },
  };
}
