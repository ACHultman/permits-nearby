import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { SERVER_NAME, SERVER_VERSION } from "../src/server.js";

/**
 * One version number, written in five places. A release where they disagree
 * is a release nobody can pin, so the disagreement fails here first.
 */
const read = (name: string): string => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const pkg = JSON.parse(read("package.json")) as {
  name: string;
  version: string;
  mcpName: string;
  bin: Record<string, string>;
  repository: { url: string };
};
const lock = JSON.parse(read("package-lock.json")) as { name: string; version: string };
const registry = JSON.parse(read("server.json")) as {
  name: string;
  version: string;
  description: string;
  packages: { registryType: string; identifier: string; version: string }[];
};
/** "owner/repo", from the repository URL in package.json. */
const slug = /github\.com\/([^/]+\/[^/.]+)/.exec(pkg.repository.url)?.[1] ?? "";

describe("release metadata", () => {
  it("has one version: package.json, the lockfile, server.json and the server itself", () => {
    expect(SERVER_VERSION).toBe(pkg.version);
    expect(lock).toMatchObject({ name: pkg.name, version: pkg.version });
    expect(registry.version).toBe(pkg.version);
  });

  it("has one name: the package, its command and the server", () => {
    expect(SERVER_NAME).toBe(pkg.name);
    expect(Object.keys(pkg.bin)).toEqual([pkg.name]);
  });

  it("has a changelog entry for this version", () => {
    expect(read("CHANGELOG.md")).toContain(`## [${pkg.version}]`);
  });

  it("describes itself to the MCP Registry the way the registry requires", () => {
    expect(slug).not.toBe("");
    expect(registry.name).toBe(pkg.mcpName);
    expect(registry.name.toLowerCase()).toBe(`io.github.${slug.toLowerCase()}`);
    // The registry rejects descriptions over 100 characters.
    expect(registry.description.length).toBeLessThanOrEqual(100);
    expect(registry.packages).toEqual([
      {
        registryType: "mcpb",
        identifier: `https://github.com/${slug}/releases/download/v${pkg.version}/${pkg.name}-${pkg.version}.mcpb`,
        version: pkg.version,
        transport: { type: "stdio" },
      },
    ]);
  });

  it("audits with the same mcp-pedant release in CI and in `npm run pedant`", () => {
    // Dependabot moves the pin in the workflow. It cannot see the one in a script string.
    const inCi = /ACHultman\/mcp-pedant@(v[\d.]+)/.exec(read(".github/workflows/ci.yml"))?.[1];
    const inScript = /ACHultman\/mcp-pedant#(v[\d.]+)/.exec(read("package.json"))?.[1];
    expect(inCi).toBeTruthy();
    expect(inScript).toBe(inCi);
  });

  it("pins every install command in the README to this version's tag", () => {
    const specs = [...read("README.md").matchAll(new RegExp(`github:${slug}(#[\\w.-]+)?`, "g"))];
    expect(specs.length).toBeGreaterThan(0);
    // Not one left unpinned, and not a 40-character SHA: npm 10 cannot install those.
    expect(new Set(specs.map((match) => match[1]))).toEqual(new Set([`#v${pkg.version}`]));
  });
});
