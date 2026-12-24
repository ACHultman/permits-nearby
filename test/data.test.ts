import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DataError, DataStore, DEFAULT_DATA_URL, FRESH_MS, USER_AGENT, dataUrl, defaultCacheDir } from "../src/data.js";
import { scratch } from "./fixtures.js";

const INDEX = { version: 1, generated: "2026-12-24T20:00:00.000Z", from: "2024-12-24", sources: [], areas: [], unplaced: 0, referralToHearing: null };

/** A stand-in for the published site: counts requests, answers 304 to a matching ETag, and can be switched off. */
function site(): { fetch: typeof fetch; requests: { url: string; headers: Record<string, string> }[]; down: boolean; body: unknown } {
  const state = {
    requests: [] as { url: string; headers: Record<string, string> }[],
    down: false,
    body: INDEX as unknown,
    fetch: ((input: URL | string, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      state.requests.push({ url: String(input), headers });
      if (state.down) return Promise.reject(new TypeError("fetch failed"));
      if (headers["if-none-match"] === '"v1"') return Promise.resolve(new Response(null, { status: 304 }));
      return Promise.resolve(new Response(JSON.stringify(state.body), { status: 200, headers: { etag: '"v1"' } }));
    }) as typeof fetch,
  };
  return state;
}

describe("the data store's cache", () => {
  let work: ReturnType<typeof scratch>;
  let clock: number;
  beforeEach(() => {
    work = scratch();
    clock = Date.parse("2026-12-24T20:00:00Z");
  });
  afterEach(() => {
    work.remove();
  });
  const open = (remote: ReturnType<typeof site>): DataStore =>
    new DataStore({ base: new URL("https://example.test/data/"), cacheDir: join(work.dir, "cache"), now: () => clock, fetch: remote.fetch });

  it("fetches once, names itself without personal details, and then answers from memory", async () => {
    const remote = site();
    const store = open(remote);
    await store.index();
    await store.index();
    expect(remote.requests).toHaveLength(1);
    expect(remote.requests[0]?.url).toBe("https://example.test/data/index.json");
    expect(remote.requests[0]?.headers["user-agent"]).toBe(USER_AGENT);
    expect(USER_AGENT).not.toMatch(/@/);
    expect(readdirSync(join(work.dir, "cache")).sort()).toEqual(["index.json", "index.json.meta"]);
  });

  it("lets a second process use the disk copy while it is fresh, without a request", async () => {
    const remote = site();
    await open(remote).index();
    clock += FRESH_MS - 1000;
    await open(remote).index();
    expect(remote.requests).toHaveLength(1);
  });

  it("revalidates with the ETag once the copy is old", async () => {
    const remote = site();
    await open(remote).index();
    clock += FRESH_MS + 1000;
    const store = open(remote);
    expect((await store.index()).generated).toBe(INDEX.generated);
    expect(remote.requests).toHaveLength(2);
    expect(remote.requests[1]?.headers["if-none-match"]).toBe('"v1"');
    expect(store.staleSince).toBeNull();
    // The 304 renewed the copy, so the next process does not ask again.
    await open(remote).index();
    expect(remote.requests).toHaveLength(2);
  });

  it("serves the old copy, and says so, when the network is gone", async () => {
    const remote = site();
    await open(remote).index();
    const fetched = clock;
    clock += 5 * FRESH_MS;
    remote.down = true;
    const store = open(remote);
    expect((await store.index()).generated).toBe(INDEX.generated);
    expect(store.staleSince).toBe(fetched);
  });

  it("fails with a message a model can act on when there is no copy at all", async () => {
    const remote = site();
    remote.down = true;
    await expect(open(remote).index()).rejects.toThrow(DataError);
    await expect(open(remote).index()).rejects.toThrow(/Could not fetch https:\/\/example\.test\/data\/index\.json .* no cached copy/);
  });

  it("refuses data in a format it does not read, and does not keep a broken download", async () => {
    const remote = site();
    remote.body = { version: 2 };
    await expect(open(remote).index()).rejects.toThrow(/not in the format/);
    const broken = site();
    broken.fetch = (() => Promise.resolve(new Response("<html>not json</html>", { status: 200 })));
    await expect(open(broken).index()).rejects.toThrow(DataError);
    expect(existsSync(join(work.dir, "cache", "index.json")) && readFileSync(join(work.dir, "cache", "index.json"), "utf8").startsWith("<")).toBe(false);
  });

  it("will not be talked into reading a path outside the data", async () => {
    const remote = site();
    const store = open(remote);
    await expect(store.area("../../etc/passwd")).rejects.toThrow(DataError);
    expect(remote.requests).toHaveLength(0);
  });
});

describe("where the data and the cache are", () => {
  it("defaults to the published site", () => {
    expect(dataUrl({}).href).toBe(DEFAULT_DATA_URL);
    expect(DEFAULT_DATA_URL).toMatch(/^https:\/\/achultman\.github\.io\/permits-nearby\/data\/$/);
  });

  it("accepts https, file and absolute paths, and adds the trailing slash", () => {
    expect(dataUrl({ PERMITS_NEARBY_DATA_URL: "https://example.test/x" }).href).toBe("https://example.test/x/");
    expect(dataUrl({ PERMITS_NEARBY_DATA_URL: "file:///srv/data/" }).href).toBe("file:///srv/data/");
    expect(dataUrl({ PERMITS_NEARBY_DATA_URL: "http://localhost:4173/data" }).href).toBe("http://localhost:4173/data/");
    expect(dataUrl({ PERMITS_NEARBY_DATA_URL: process.platform === "win32" ? "C:\\data" : "/srv/data" }).protocol).toBe("file:");
  });

  it.each(["http://example.test/data/", "ftp://example.test/", "relative/dir", "javascript:alert(1)"])("refuses %s", (value) => {
    expect(() => dataUrl({ PERMITS_NEARBY_DATA_URL: value })).toThrow(DataError);
  });

  it("puts the cache where the platform expects it", () => {
    expect(defaultCacheDir({}, "linux", "/home/a")).toBe("/home/a/.cache/permits-nearby");
    expect(defaultCacheDir({ XDG_CACHE_HOME: "/x" }, "linux", "/home/a")).toBe("/x/permits-nearby");
    expect(defaultCacheDir({ LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" }, "win32", "C:\\Users\\a")).toBe("C:\\Users\\a\\AppData\\Local\\permits-nearby\\cache");
    expect(defaultCacheDir({ PERMITS_NEARBY_CACHE_DIR: "~/c" }, "linux", "/home/a")).toBe("/home/a/c");
    expect(() => defaultCacheDir({ PERMITS_NEARBY_CACHE_DIR: "c" }, "linux", "/home/a")).toThrow(/absolute/);
  });
});
