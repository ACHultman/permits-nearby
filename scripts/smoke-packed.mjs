#!/usr/bin/env node
// Pack the project the way npm would ship it, install the tarball somewhere
// clean, and use what got installed: --version through the bin shim, then a
// real session in both protocol eras. This is the test that notices a file
// missing from "files" in package.json. In Node, not bash, so it runs on Windows.
//
//   npm run smoke
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const root = fileURLToPath(new URL("..", import.meta.url));
const windows = process.platform === "win32";
// npm and the bin shims are .cmd files on Windows, which need a shell to start.
const run = (command, args, options = {}) =>
  execFileSync(command, args, { encoding: "utf8", shell: windows, ...options });
const { name, version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

const work = mkdtempSync(join(tmpdir(), `${name}-smoke-`));
try {
  // `npm pack` runs the prepare script, so the tarball is built from this source.
  const tarball = run("npm", ["pack", "--silent", "--pack-destination", work], { cwd: root }).trim().split(/\r?\n/).at(-1);
  writeFileSync(join(work, "package.json"), JSON.stringify({ name: "smoke", private: true }));
  run("npm", ["install", "--silent", "--no-audit", "--no-fund", `./${tarball}`], { cwd: work });

  const shim = join(work, "node_modules", ".bin", windows ? `${name}.cmd` : name);
  const reported = run(windows ? `"${shim}"` : shim, ["--version"]).trim();
  assert.equal(reported, version, "--version from the installed bin");

  const entry = join(work, "node_modules", name, "dist", "index.js");
  // The installed server reads the recorded fixtures' published form, not the network.
  run(process.execPath, [join(root, "scripts", "build-pipeline.mjs")], { cwd: root });
  run(process.execPath, [join(root, "build", "pipeline.mjs"), "--fixtures", join(root, "fixtures", "portal"), "--out", join(work, "data"), "--now", "2026-12-24T20:00:00Z"], { cwd: root, stdio: "ignore" });
  const env = { ...process.env, PERMITS_NEARBY_DATA_URL: join(work, "data"), PERMITS_NEARBY_CACHE_DIR: join(work, "cache") };
  for (const mode of [{ pin: "2026-07-28" }, "legacy"]) {
    const client = new Client({ name: "smoke", version: "0" }, { versionNegotiation: { mode } });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [entry], env, stderr: "ignore" }));
    try {
      assert.deepEqual(client.getServerVersion()?.version, version);
      const near = await client.callTool({ name: "nearby_records", arguments: { address: "3536 W 22nd Ave" } });
      assert.notEqual(near.isError, true, JSON.stringify(near.content));
      assert.ok(near.structuredContent.total >= 1);
      const one = await client.callTool({ name: "get_record", arguments: { id: near.structuredContent.records[0].id } });
      assert.notEqual(one.isError, true, JSON.stringify(one.content));
      console.log(`ok: ${client.getNegotiatedProtocolVersion()} session against the installed package`);
    } finally {
      await client.close();
    }
  }
  console.log(`ok: ${tarball} installs, reports ${reported}, and serves both protocol eras`);
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 3 });
}
