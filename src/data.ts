/**
 * Where the server gets its data: the static files the pipeline publishes
 * with the site. It never calls the city's API. Files are cached on disk,
 * revalidated after a few hours, and the stale copy is used when the network
 * is not there.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, win32 } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { AddressSource, ShardFile, StreetsFile } from "./core/address.js";
import { bboxAround, bboxIntersects } from "./core/geo.js";
import { UNPLACED_SLUG, type AnyRecord, type AreaFile, type ChangesFile, type DataIndex } from "./core/types.js";

export const DEFAULT_DATA_URL = "https://achultman.github.io/permits-nearby/data/";
export const USER_AGENT = "permits-nearby-mcp (+https://github.com/ACHultman/permits-nearby)";
/** A cached file younger than this is used without asking the network. The data changes once a day. */
export const FRESH_MS = 3 * 60 * 60 * 1000;
const TIMEOUT_MS = 20_000;
/** No published file is near this size. A larger answer is not one of ours. */
const MAX_BYTES = 8 * 1024 * 1024;

/** A failure the model can be told about in a sentence. */
export class DataError extends Error {
  override name = "DataError";
}

/**
 * The cache directory: $PERMITS_NEARBY_CACHE_DIR if set, else the XDG cache
 * directory, else %LOCALAPPDATA% on Windows, else ~/.cache.
 */
export function defaultCacheDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  const path = platform === "win32" ? win32 : { isAbsolute, join };
  const explicit = env.PERMITS_NEARBY_CACHE_DIR;
  if (explicit !== undefined && explicit !== "") {
    // Client config files pass values through without a shell, so "~" arrives unexpanded.
    const expanded = explicit === "~" ? home : /^~[/\\]/.test(explicit) ? path.join(home, explicit.slice(2)) : explicit;
    if (!path.isAbsolute(expanded)) {
      throw new DataError(`PERMITS_NEARBY_CACHE_DIR must be an absolute path or start with ~/. It is ${JSON.stringify(explicit)}.`);
    }
    return expanded;
  }
  const xdg = env.XDG_CACHE_HOME;
  if (xdg !== undefined && xdg !== "" && path.isAbsolute(xdg)) return path.join(xdg, "permits-nearby");
  const local = env.LOCALAPPDATA;
  if (platform === "win32" && local !== undefined && local !== "") return path.join(local, "permits-nearby", "cache");
  return path.join(home, ".cache", "permits-nearby");
}

/** The data location as a URL ending in a slash. Accepts https:, file:, or an absolute directory path. */
export function dataUrl(env: NodeJS.ProcessEnv = process.env): URL {
  const raw = env.PERMITS_NEARBY_DATA_URL;
  if (raw === undefined || raw === "") return new URL(DEFAULT_DATA_URL);
  let url: URL;
  if (isAbsolute(raw) || win32.isAbsolute(raw)) url = pathToFileURL(raw);
  else {
    try {
      url = new URL(raw);
    } catch {
      throw new DataError(`PERMITS_NEARBY_DATA_URL is not a URL or an absolute path: ${JSON.stringify(raw)}.`);
    }
  }
  if (url.protocol !== "https:" && url.protocol !== "file:" && !(url.protocol === "http:" && url.hostname === "localhost")) {
    throw new DataError("PERMITS_NEARBY_DATA_URL must be https:, file:, or an absolute directory path.");
  }
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url;
}

interface CacheMeta {
  fetched: number;
  etag: string | null;
}

export interface StoreOptions {
  base: URL;
  cacheDir: string;
  now?: () => number;
  fetch?: typeof fetch;
}

export class DataStore implements AddressSource {
  readonly base: URL;
  readonly cacheDir: string;
  private readonly now: () => number;
  private readonly fetcher: typeof fetch;
  /** Parsed files, for the life of one process, keyed by path. */
  private readonly memory = new Map<string, { at: number; value: unknown }>();
  /** Set when any answer came from a cache the network could not refresh. */
  staleSince: number | null = null;

  constructor(options: StoreOptions) {
    this.base = options.base;
    this.cacheDir = options.cacheDir;
    this.now = options.now ?? Date.now;
    this.fetcher = options.fetch ?? fetch;
  }

  private async load(path: string): Promise<unknown> {
    if (!/^[a-z0-9/-]+\.json$/.test(path)) throw new DataError(`Not a data file: ${path}`);
    const held = this.memory.get(path);
    if (held && this.now() - held.at < FRESH_MS) return held.value;
    const url = new URL(path, this.base);
    let value: unknown;
    if (url.protocol === "file:") {
      try {
        value = JSON.parse(await readFile(fileURLToPath(url), "utf8"));
      } catch {
        throw new DataError(`Could not read ${path} from the data directory. Is PERMITS_NEARBY_DATA_URL a published data directory?`);
      }
    } else {
      value = await this.remote(path, url);
    }
    this.memory.set(path, { at: this.now(), value });
    return value;
  }

  private async remote(path: string, url: URL): Promise<unknown> {
    const file = join(this.cacheDir, path.replaceAll("/", "__"));
    let cached: { meta: CacheMeta; text: string } | null;
    try {
      const meta = JSON.parse(await readFile(`${file}.meta`, "utf8")) as CacheMeta;
      cached = { meta, text: await readFile(file, "utf8") };
    } catch {
      cached = null;
    }
    if (cached && this.now() - cached.meta.fetched < FRESH_MS) return JSON.parse(cached.text);
    try {
      const headers: Record<string, string> = { "user-agent": USER_AGENT, accept: "application/json" };
      if (cached?.meta.etag) headers["if-none-match"] = cached.meta.etag;
      const response = await this.fetcher(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
      if (response.status === 304 && cached) {
        await this.save(file, cached.text, cached.meta.etag);
        return JSON.parse(cached.text);
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      if (text.length > MAX_BYTES) throw new Error("the file is far larger than any published data file");
      const value: unknown = JSON.parse(text);
      await this.save(file, text, response.headers.get("etag"));
      return value;
    } catch (error) {
      if (cached) {
        // Old data with a warning is more use than none.
        this.staleSince ??= cached.meta.fetched;
        return JSON.parse(cached.text);
      }
      const reason = error instanceof Error ? error.message : String(error);
      throw new DataError(`Could not fetch ${url.href} (${reason}) and there is no cached copy. Check the network and try again.`);
    }
  }

  private async save(file: string, text: string, etag: string | null): Promise<void> {
    try {
      await mkdir(this.cacheDir, { recursive: true });
      // Write beside, then rename: another copy of the server may be reading.
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, text);
      await rename(tmp, file);
      await writeFile(`${file}.meta`, JSON.stringify({ fetched: this.now(), etag } satisfies CacheMeta));
    } catch (error) {
      // A cache that cannot be written is slower, not wrong.
      console.error(`permits-nearby: could not write the cache: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async index(): Promise<DataIndex> {
    const index = (await this.load("index.json")) as DataIndex;
    if (typeof index !== "object" || (index as { version?: unknown }).version !== 1 || !Array.isArray(index.areas)) {
      throw new DataError("The data at PERMITS_NEARBY_DATA_URL is not in the format this version reads.");
    }
    return index;
  }

  /** Council items referred to a public hearing, city-wide. */
  async pending(): Promise<AnyRecord[]> {
    return ((await this.load("pending.json")) as { records: AnyRecord[] }).records;
  }

  async changes(): Promise<ChangesFile> {
    return (await this.load("changes.json")) as ChangesFile;
  }

  async area(slug: string): Promise<AnyRecord[]> {
    return ((await this.load(`areas/${slug}.json`)) as AreaFile).records;
  }

  async streets(): Promise<StreetsFile> {
    return (await this.load("addr/streets.json")) as StreetsFile;
  }

  async shard(index: number): Promise<ShardFile> {
    return (await this.load(`addr/${index}.json`)) as ShardFile;
  }

  /** Records from every area a circle touches. */
  async around(lat: number, lon: number, radius: number): Promise<AnyRecord[]> {
    const box = bboxAround(lat, lon, radius);
    const index = await this.index();
    const out: AnyRecord[] = [];
    for (const area of index.areas) {
      if (area.count > 0 && bboxIntersects(area.bbox, box)) out.push(...(await this.area(area.slug)));
    }
    return out;
  }

  /** Every record, or those of one area. The whole city is 23 files. */
  async all(areaSlug?: string): Promise<AnyRecord[]> {
    if (areaSlug !== undefined) return this.area(areaSlug);
    const index = await this.index();
    const out: AnyRecord[] = [];
    for (const area of index.areas) if (area.count > 0) out.push(...(await this.area(area.slug)));
    if (index.unplaced > 0) out.push(...(await this.area(UNPLACED_SLUG)));
    return out;
  }
}
