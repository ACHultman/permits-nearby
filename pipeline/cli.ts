/**
 * node build/pipeline.mjs --out <dir> [--prev <dir>] [--fixtures <dir>] [--now <ISO time>] [--site <url>]
 *
 * Exit code 0: the data in --out is new and complete.
 * Exit code 3: the portal's data failed a check. Nothing was written.
 * Exit code 1: anything else, such as the network. Nothing was written.
 */
import { parseArgs } from "node:util";

import { run } from "./run.js";
import { SchemaDriftError, fixtureSource, portalSource } from "./sources.js";

export const DEFAULT_SITE = "https://achultman.github.io/permits-nearby/";

const { values } = parseArgs({
  options: {
    out: { type: "string" },
    prev: { type: "string" },
    fixtures: { type: "string" },
    now: { type: "string" },
    site: { type: "string" },
  },
  strict: true,
});

if (values.out === undefined) {
  console.error("pipeline: --out <dir> is required.");
  process.exit(2);
}
const now = values.now === undefined ? new Date() : new Date(values.now);
if (Number.isNaN(now.getTime())) {
  console.error(`pipeline: --now ${JSON.stringify(values.now)} is not a time.`);
  process.exit(2);
}
const log = (line: string): void => {
  console.error(line);
};

try {
  const summary = await run({
    source: values.fixtures === undefined ? portalSource(log) : fixtureSource(values.fixtures),
    out: values.out,
    prev: values.prev ?? null,
    now,
    site: values.site ?? DEFAULT_SITE,
    log,
  });
  console.log(JSON.stringify(summary, null, 2));
} catch (error) {
  if (error instanceof SchemaDriftError) {
    console.error(`pipeline: the data failed a check, so nothing was published.\n${error.message}`);
    process.exitCode = 3;
  } else {
    console.error(`pipeline: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    process.exitCode = 1;
  }
}
