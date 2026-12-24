#!/usr/bin/env node
// Checks the deployed site, from outside, after a deploy.
//
//   node scripts/check-live.mjs [--site <url>] [--sample 5] [--max-age-days 4]
//
// 1. The page and the files it needs are there, and the page carries its
//    content security policy.
// 2. The data is recent.
// 3. A sample of the newest published permits is looked up on the city's
//    portal, one request each, and the fields are compared. This is the one
//    place outside the pipeline that asks the city's API anything.
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: { site: { type: "string" }, sample: { type: "string" }, "max-age-days": { type: "string" } },
});
const site = new URL(values.site ?? "https://achultman.github.io/permits-nearby/");
const sample = Number(values.sample ?? 5);
const maxAgeDays = Number(values["max-age-days"] ?? 4);
const PORTAL = "https://opendata.vancouver.ca/api/explore/v2.1/catalog/datasets";
const USER_AGENT = "permits-nearby-check/0.1 (+https://github.com/ACHultman/permits-nearby)";

const problems = [];
const note = (line) => console.log(line);
const problem = (line) => {
  problems.push(line);
  console.log(`PROBLEM: ${line}`);
};

async function get(path, init) {
  const response = await fetch(new URL(path, site), { redirect: "follow", ...init });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const html = await (await get("./")).text();
if (!/<meta http-equiv="Content-Security-Policy" content="default-src 'none';/.test(html)) problem("index.html has no strict content security policy.");
if (/https?:\/\/(?!opendata\.vancouver\.ca|www\.openstreetmap\.org|protomaps\.com|github\.com)[^"' ]+\.(js|css)/.test(html)) problem("index.html loads a script or stylesheet from another site.");
if (!html.includes("Not a City of Vancouver service")) problem("index.html has lost its disclaimer.");
if (!html.includes("Open Government Licence – Vancouver")) problem("index.html has lost the licence attribution.");

for (const path of ["app.js", "styles.css", "sw.js", "manifest.webmanifest", "icons/icon-192.png", "map/style-light.json", "map/style-dark.json", "map/maplibre-gl.css", "map/maplibre-gl-worker.mjs", "fonts/Noto%20Sans%20Regular/0-255.pbf", "data/pending.json", "data/changes.json", "data/addr/streets.json", "data/feeds/all.xml"]) {
  try {
    await get(path, { method: "HEAD" });
  } catch (error) {
    problem(error.message);
  }
}
try {
  const tiles = await get("tiles/vancouver.pmtiles", { headers: { range: "bytes=0-6" } });
  const magic = new TextDecoder().decode(await tiles.arrayBuffer());
  if (tiles.status !== 206 || magic !== "PMTiles") problem(`tiles/vancouver.pmtiles did not answer a range request with a PMTiles header (status ${tiles.status}).`);
  else note("ok: the base map answers byte-range requests");
} catch (error) {
  // The site is built to work without a base map, so this is reported, not fatal.
  note(`note: no base map tiles (${error.message})`);
}

const index = await (await get("data/index.json")).json();
const ageDays = (Date.now() - Date.parse(index.generated)) / 86_400_000;
note(`data built ${index.generated}, ${ageDays.toFixed(1)} days ago`);
if (index.version !== 1) problem(`data/index.json is version ${index.version}.`);
if (!(ageDays <= maxAgeDays)) problem(`The data is ${ageDays.toFixed(1)} days old. The limit is ${maxAgeDays}.`);
for (const source of index.sources) {
  note(`  ${source.dataset}: ${source.published} published of ${source.rows} rows, newest ${source.newestRecord ?? "n/a"}`);
  if (!String(source.licence).includes("Open Government Licence")) problem(`${source.dataset} has lost its licence.`);
}
const total = index.areas.reduce((sum, area) => sum + area.count, 0);
if (total < 1000) problem(`Only ${total} records are published.`);

// The newest permits, from the three busiest areas.
const busiest = [...index.areas].sort((a, b) => b.count - a.count).slice(0, 3);
const permits = [];
for (const area of busiest) {
  const file = await (await get(`data/areas/${area.slug}.json`)).json();
  permits.push(...file.records.filter((record) => record.kind === "permit"));
}
permits.sort((a, b) => b.issued.localeCompare(a.issued) || a.id.localeCompare(b.id));
let compared = 0;
for (const record of permits.slice(0, sample)) {
  await sleep(1100);
  const url = `${PORTAL}/issued-building-permits/records?${new URLSearchParams({
    where: `permitnumber="${record.id}"`,
    select: "permitnumber,issuedate,typeofwork,address,projectvalue,geolocalarea",
    limit: "2",
  })}`;
  let rows;
  try {
    const response = await fetch(url, { headers: { "user-agent": USER_AGENT, accept: "application/json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    rows = (await response.json()).results;
  } catch (error) {
    // The portal being down is the pipeline's business, not a fault in the deployed site.
    note(`note: could not ask the portal about ${record.id} (${error.message})`);
    continue;
  }
  if (rows.length === 0) {
    // The city does withdraw rows. The next pipeline run drops them here too.
    note(`note: ${record.id} is no longer on the portal`);
    continue;
  }
  const row = rows[0];
  const differences = [];
  if (String(row.issuedate).slice(0, 10) !== record.issued) differences.push(`issued ${row.issuedate} vs ${record.issued}`);
  if (row.typeofwork !== record.workLabel) differences.push(`type of work ${row.typeofwork} vs ${record.workLabel}`);
  if (!String(row.address).toUpperCase().startsWith(record.title.toUpperCase())) differences.push(`address ${row.address} vs ${record.title}`);
  if ((row.projectvalue ?? null) !== record.value && Math.round(row.projectvalue ?? 0) !== Math.round(record.value ?? 0)) differences.push(`value ${row.projectvalue} vs ${record.value}`);
  if ((row.geolocalarea ?? null) !== record.area) differences.push(`area ${row.geolocalarea} vs ${record.area}`);
  compared++;
  if (differences.length > 0) problem(`${record.id} differs from the portal: ${differences.join("; ")}`);
  else note(`ok: ${record.id} ${record.title}, ${record.workLabel}, issued ${record.issued}, matches the portal`);
}
note(`${compared} of ${Math.min(sample, permits.length)} sampled permits compared with the portal`);

if (problems.length > 0) {
  console.error(`\n${problems.length} problem(s) with ${site.href}`);
  process.exit(1);
}
console.log(`\nok: ${site.href}`);
