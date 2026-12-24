// Builds the static site into site/.
//   node scripts/build-site.mjs --data <published data dir> [--tiles <vancouver.pmtiles>]
// Without --tiles the site still works: the map draws the records on a plain background.
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { build } from "esbuild";
import { layers, namedFlavor } from "@protomaps/basemaps";

const { values } = parseArgs({ options: { data: { type: "string" }, tiles: { type: "string" }, out: { type: "string" } } });
const out = values.out ?? "site";
const pkg = JSON.parse(await readFile("package.json", "utf8"));

await rm(out, { recursive: true, force: true });
await mkdir(`${out}/map`, { recursive: true });

const result = await build({
  entryPoints: { app: "web/app.ts" },
  outdir: out,
  bundle: true,
  format: "esm",
  splitting: true,
  chunkNames: "chunks/[name]-[hash]",
  minify: true,
  target: ["es2022"],
  define: { __VERSION__: JSON.stringify(pkg.version) },
  metafile: true,
  logLevel: "warning",
  legalComments: "linked",
});

for (const file of ["index.html", "styles.css", "manifest.webmanifest"]) await cp(`web/${file}`, `${out}/${file}`);
await cp("web/icons", `${out}/icons`, { recursive: true });
await cp("web/fonts", `${out}/fonts`, { recursive: true });
await cp("node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs", `${out}/map/maplibre-gl-worker.mjs`);

// MapLibre's stylesheet is fetched with the map, not with the page.
await cp("node_modules/maplibre-gl/dist/maplibre-gl.css", `${out}/map/maplibre-gl.css`);

// Two base map styles, written here from the Protomaps style package. Layers
// that need icon sprites are left out, so there is no sprite sheet to serve.
for (const theme of ["light", "dark"]) {
  const base = layers("protomaps", namedFlavor(theme), { lang: "en" })
    .filter((layer) => !["pois", "roads_shields", "roads_oneway"].includes(layer.id))
    .map((layer) => {
      if (layer.layout && "icon-image" in layer.layout) {
        const layout = { ...layer.layout };
        delete layout["icon-image"];
        return { ...layer, layout };
      }
      return layer;
    });
  const style = {
    version: 8,
    glyphs: "fonts/{fontstack}/{range}.pbf",
    sources: {
      protomaps: {
        type: "vector",
        url: "pmtiles://tiles/vancouver.pmtiles",
      },
    },
    layers: base,
  };
  await writeFile(`${out}/map/style-${theme}.json`, JSON.stringify(style));
}

if (values.data && existsSync(`${values.data}/index.json`)) await cp(values.data, `${out}/data`, { recursive: true });
else console.warn("build-site: no data directory given, so the site has no data/.");
if (values.tiles && existsSync(values.tiles)) {
  await mkdir(`${out}/tiles`, { recursive: true });
  await cp(values.tiles, `${out}/tiles/vancouver.pmtiles`);
} else console.warn("build-site: no tiles given, so the map will have no base layer.");

// The service worker's cache name changes whenever the shell does.
const hash = createHash("sha256");
for (const file of ["index.html", "styles.css", "app.js"]) hash.update(await readFile(`${out}/${file}`));
const sw = (await readFile("web/sw.js", "utf8")).replace("__BUILD__", `${pkg.version}-${hash.digest("hex").slice(0, 10)}`);
await writeFile(`${out}/sw.js`, sw);
// GitHub Pages would otherwise run the files through Jekyll.
await writeFile(`${out}/.nojekyll`, "");

const sizes = Object.entries(result.metafile.outputs)
  .filter(([name]) => name.endsWith(".js"))
  .map(([name, info]) => `${name} ${(info.bytes / 1024).toFixed(0)} kB`);
console.log(sizes.join("\n"));
