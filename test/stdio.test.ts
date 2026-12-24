import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SERVER_VERSION } from "../src/server.js";
import { runFixtures, scratch } from "./fixtures.js";
import { ERAS, call, textOf } from "./helpers.js";

/**
 * The compiled binary over real pipes, reading a data directory the fixture
 * pipeline run just wrote. This is the path a user's client takes.
 */
const entry = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const run = promisify(execFile);
const work = scratch();
let env: Record<string, string>;

beforeAll(async () => {
  await runFixtures(`${work.dir}/data`);
  env = { ...(process.env as Record<string, string>), PERMITS_NEARBY_DATA_URL: `${work.dir}/data`, PERMITS_NEARBY_CACHE_DIR: `${work.dir}/cache` };
});
afterAll(() => {
  work.remove();
});

describe("the command line", () => {
  it("prints its version and stops", async () => {
    const { stdout } = await run(process.execPath, [entry, "--version"]);
    expect(stdout.trim()).toBe(SERVER_VERSION);
  });

  it("prints help that names both environment variables", async () => {
    const { stdout } = await run(process.execPath, [entry, "--help"]);
    expect(stdout).toContain("PERMITS_NEARBY_DATA_URL");
    expect(stdout).toContain("PERMITS_NEARBY_CACHE_DIR");
    expect(stdout).toContain("not a City of Vancouver service");
  });

  it("refuses an argument it does not know, with exit code 2", async () => {
    await expect(run(process.execPath, [entry, "--serve"])).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining("unknown argument") as string });
  });

  it("refuses a data location that is not https, file or a path", async () => {
    await expect(run(process.execPath, [entry], { env: { ...env, PERMITS_NEARBY_DATA_URL: "http://example.test/" } })).rejects.toMatchObject({
      stderr: expect.stringContaining("PERMITS_NEARBY_DATA_URL") as string,
    });
  });
});

describe.each(ERAS)("the binary over stdio in $era", ({ mode, negotiated }) => {
  let client: Client;
  let stderr = "";
  beforeAll(async () => {
    const transport = new StdioClientTransport({ command: process.execPath, args: [entry], env, stderr: "pipe" });
    transport.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    client = new Client({ name: "test", version: "0" }, { versionNegotiation: { mode } });
    await client.connect(transport);
  });
  afterAll(async () => {
    await client.close();
  });

  it("negotiates the era and keeps stdout for the protocol", async () => {
    expect(client.getNegotiatedProtocolVersion()).toBe(negotiated);
    await expect.poll(() => stderr).toContain(`permits-nearby ${SERVER_VERSION} on stdio`);
  });

  it("answers a search from the data directory", async () => {
    const result = await call(client, "nearby_records", { address: "2267 W 7th Ave", radius_m: 300 });
    expect(result.isError).not.toBe(true);
    const out = result.structuredContent as { total: number; records: { id: string }[] };
    expect(out.total).toBeGreaterThan(0);
    const one = await call(client, "get_record", { id: out.records[0]?.id ?? "" });
    expect(one.isError).not.toBe(true);
    expect(textOf(one)).toContain("opendata.vancouver.ca");
  });

  it("answers the tools that take no arguments", async () => {
    for (const name of ["pending_hearings", "how_to_comment"]) {
      const result = await call(client, name);
      expect(result.isError, name).not.toBe(true);
      expect(result.structuredContent, name).toBeDefined();
    }
  });
});

describe("the binary with nowhere to read from", () => {
  it("starts, and turns the failure into a tool error that says what to check", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [entry],
      env: { ...env, PERMITS_NEARBY_DATA_URL: `${work.dir}/nothing-here` },
      stderr: "ignore",
    });
    const client = new Client({ name: "test", version: "0" });
    await client.connect(transport);
    const result = await call(client, "how_to_comment");
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("PERMITS_NEARBY_DATA_URL");
    await client.close();
  });
});
