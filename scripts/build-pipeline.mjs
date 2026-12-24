// Bundles pipeline/cli.ts into build/pipeline.mjs, so the scheduled workflow runs plain JavaScript.
import { build } from "esbuild";

await build({
  entryPoints: ["pipeline/cli.ts"],
  outfile: "build/pipeline.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  logLevel: "warning",
});
