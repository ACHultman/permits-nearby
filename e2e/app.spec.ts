import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/**
 * The site under test is built from the recorded fixtures, so the clock is
 * set to the day they were recorded: "new this week" and "may still be open"
 * depend on today's date.
 */
const RECORDED = new Date("2026-12-24T20:00:00Z");
const ADDRESS = "3536 w 22nd ave";

interface Seen {
  requests: string[];
  problems: string[];
}

async function open(page: Page, path = "./"): Promise<Seen> {
  const seen: Seen = { requests: [], problems: [] };
  page.on("request", (request) => seen.requests.push(request.url()));
  page.on("pageerror", (error) => seen.problems.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    // WebGL drivers in headless browsers are chatty; a Content-Security-Policy report is never noise.
    if (message.type() === "error" || /Content[- ]Security[- ]Policy/i.test(message.text())) seen.problems.push(`${message.type()}: ${message.text()}`);
  });
  await page.clock.setFixedTime(RECORDED);
  await page.goto(path);
  await expect(page.locator("#freshness")).toContainText("Fetched from the city");
  return seen;
}

async function search(page: Page, text = ADDRESS): Promise<void> {
  await page.getByLabel("Address in Vancouver").fill(text);
  await expect(page.getByRole("option").first()).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.locator("#status")).toContainText("within 500 m of");
}

const count = async (page: Page): Promise<number> => Number(/^(\d+) record/.exec((await page.locator("#status").textContent()) ?? "")?.[1]);

test("opens with the freshness of the data, the disclaimer, and no request to anyone else", async ({ page, baseURL }) => {
  const seen = await open(page);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Permits Nearby");
  await expect(page.getByText("Not a City of Vancouver service.")).toBeVisible();
  await expect(page.locator("#freshness")).toContainText("Permits issued up to Dec 22, 2026");
  await expect(page.locator("#freshness")).toContainText("Council votes up to Dec 15, 2026");
  await expect(page.locator("#freshness")).not.toHaveClass(/old/);
  await expect(page.getByRole("table")).toContainText("Issued building permits");
  await search(page);
  expect(seen.requests.length).toBeGreaterThan(5);
  for (const url of seen.requests) expect(url.startsWith(baseURL ?? "-"), url).toBe(true);
  expect(seen.problems).toEqual([]);
});

test("warns when the data is old", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2027-01-05T20:00:00Z"));
  await page.goto("./");
  await expect(page.locator("#freshness")).toContainText("has not succeeded for 12 days");
  await expect(page.locator("#freshness")).toHaveClass(/old/);
});

test("says so when the data cannot be loaded", async ({ page }) => {
  await page.route("**/data/index.json", (route) => route.abort());
  await page.goto("./");
  await expect(page.getByRole("alert")).toContainText("The data could not be loaded");
});

test("finds an address with the keyboard alone and lists what is near it", async ({ page }) => {
  await open(page);
  const input = page.getByRole("combobox", { name: "Address in Vancouver" });
  await input.focus();
  await page.keyboard.type("3536 west 22nd");
  await expect(input).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowDown");
  await expect(input).toHaveAttribute("aria-activedescendant", "address-option-0");
  await expect(page.locator("#address-options").getByRole("option", { selected: true })).toContainText("3536 W 22ND AV");
  await page.keyboard.press("Enter");
  await expect(page.locator("#status")).toContainText("within 500 m of 3536 W 22ND AV");
  await expect(page.getByRole("heading", { name: "Results" })).toBeFocused();
  const cards = page.locator("#results article");
  expect(await cards.count()).toBeGreaterThan(3);
  const first = cards.first();
  await expect(first.getByRole("heading")).toHaveText("3607 DUNBAR STREET");
  await expect(first).toContainText("New this week");
  await expect(first).toContainText("Permit issued for a new building.");
  await expect(first).toContainText("There is no comment period on an issued permit.");
  const link = first.getByRole("link", { name: "The city's record on the Open Data Portal" });
  await expect(link).toHaveAttribute("href", /^https:\/\/opendata\.vancouver\.ca\/explore\/assets\/issued-building-permits\/view\/\?search=BP-/);
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  // The place is in the fragment, which is not sent to any server.
  expect(new URL(page.url()).hash).toContain("p=49.");
  expect(new URL(page.url()).search).toBe("");
});

test("explains a number the city does not list, and an address outside the city", async ({ page }) => {
  await open(page);
  await search(page, "3538 w 22nd ave");
  await expect(page.locator("#status")).toContainText("3536 W 22ND AV");
  await expect(page.locator("#status")).toContainText("That number is not in the city's address file");
  await page.getByLabel("Address in Vancouver").fill("1 Yonge Street Toronto");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.locator("#status")).toContainText("No address in the city's file matches");
});

test("filters by kind and period, and sorts", async ({ page }) => {
  await open(page);
  await search(page);
  const before = await count(page);
  await page.getByLabel("Addition and alteration permits").check();
  await expect.poll(() => count(page)).toBeGreaterThan(before);
  await page.getByLabel("Addition and alteration permits").uncheck();
  await page.getByLabel("Demolition permits").uncheck();
  await expect.poll(() => count(page)).toBeLessThan(before);
  await expect(page.locator("#results")).not.toContainText("Demolition permit");
  await expect(page.locator("#status")).toContainText("hidden by the choices under Show");
  await page.getByLabel("Dated in the last").selectOption("30");
  const recent = await count(page);
  expect(recent).toBeLessThan(before);
  await page.getByLabel("Dated in the last").selectOption("730");
  await page.getByLabel("Order").selectOption("nearest");
  const distances = (await page.locator("#results article .meta").allTextContents()).map((text) => {
    const found = /([\d.]+) (m|km) away/.exec(text);
    return found ? Number(found[1]) * (found[2] === "km" ? 1000 : 1) : NaN;
  });
  expect(distances.length).toBeGreaterThan(2);
  expect(distances).toEqual([...distances].sort((a, b) => a - b));
  await page.getByLabel("Within").selectOption("250");
  await expect(page.locator("#status")).toContainText("within 250 m of");
});

test("filters council items by stage and leaves the other kinds alone", async ({ page }) => {
  await open(page);
  await search(page, "2267 W 7th Ave");
  await page.getByLabel("Within").selectOption("2000");
  await expect(page.locator("#status")).toContainText("within 2.0 km of");
  const all = await count(page);
  const council = page.locator("#results article.cat-council");
  const councilBefore = await council.count();
  expect(councilBefore).toBeGreaterThan(0);
  await page.getByLabel("Council items at stage").selectOption("referred");
  await expect.poll(() => count(page)).toBeLessThan(all);
  expect(await count(page)).toBeGreaterThanOrEqual(all - councilBefore);
  for (const text of await council.allTextContents()) expect(text).toMatch(/referred/i);
  await page.getByLabel("Council items at stage").selectOption("any");
  await expect.poll(() => count(page)).toBe(all);
});

test("keeps saved places in this browser, and forgets them when asked", async ({ page }) => {
  await open(page);
  await search(page);
  await page.getByLabel("Name for this place").fill("Home");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("#status")).toContainText("in this browser only");
  await page.goto("./");
  await expect(page.getByText("None yet.")).toBeHidden();
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual(["permits-nearby:places"]);
  expect(await page.evaluate(() => document.cookie)).toBe("");
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await expect(page.locator("#status")).toContainText("within 500 m of 3536 W 22ND AV");
  await page.getByRole("button", { name: "Remove saved place Home" }).click();
  await expect(page.getByText("None yet.")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("permits-nearby:places"))).toBe("[]");
});

test("shows the item referred to a public hearing, with where to comment and no invented date", async ({ page }) => {
  await open(page);
  const panel = page.locator("section", { has: page.getByRole("heading", { name: "Can I still comment?" }) });
  await expect(panel).toContainText("does not publish applications under review, comment deadlines or hearing dates as open data");
  await expect(panel).toContainText("One item in the city has been referred to a public hearing");
  const item = panel.locator("article");
  await expect(item).toHaveCount(1);
  await expect(item).toContainText("26 Southwest Marine Drive");
  await expect(item).toContainText("Hearing may still be ahead");
  await expect(panel).toContainText("That is history, not a schedule.");
  await panel.getByText("Where the city lists what is open for comment").click();
  const links = panel.locator("#guidance-steps a");
  expect(await links.count()).toBeGreaterThan(3);
  for (const href of await links.evaluateAll((nodes) => nodes.map((node) => (node as HTMLAnchorElement).href))) {
    expect(href).toMatch(/^https:\/\/(vancouver\.ca|www\.shapeyourcity\.ca)\//);
  }
});

test("stops calling a referral open once it is four months old", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2027-05-01T20:00:00Z"));
  await page.goto("./");
  await expect(page.locator("#pending")).toContainText("no item referred to a public hearing and still waiting");
});

test("opens a record from a feed link", async ({ page }) => {
  await open(page, "./#a=dunbar-southlands&r=DB-2026-02796");
  const single = page.locator("#single");
  await expect(single.getByRole("heading", { name: "The record you followed a link to" })).toBeVisible();
  await expect(single.locator("article")).toContainText("DB-2026-02796");
  await single.getByRole("button", { name: "Show what else is on record near it" }).click();
  await expect(page.locator("#status")).toContainText("within 500 m of");
  await page.goto("./#a=kitsilano&r=BP-1999-00001");
  await page.reload();
  await expect(page.locator("#single")).toContainText("There is no record BP-1999-00001");
});

test("ignores a fragment that is not a place in Vancouver", async ({ page }) => {
  const seen = await open(page, "./#p=43.65000,-79.38000&n=<img src=x onerror=alert(1)>&m=500");
  await expect(page.locator("#status")).toContainText("Enter an address");
  await page.goto("./#p=49.25800,-123.18500&n=%3Cb%3Ehello&m=250");
  await page.reload();
  await expect(page.locator("#status")).toContainText("within 250 m of <b>hello");
  expect(await page.locator("#status b").count()).toBe(0);
  expect(seen.problems).toEqual([]);
});

test("offers Atom feeds for the areas in the results", async ({ page, request }) => {
  await open(page);
  await search(page);
  const link = page.getByRole("link", { name: "Dunbar-Southlands feed" });
  await expect(link).toBeVisible();
  const feed = await request.get((await link.getAttribute("href")) ?? "");
  expect(feed.ok()).toBe(true);
  const xml = await feed.text();
  expect(xml).toContain('<feed xmlns="http://www.w3.org/2005/Atom">');
  expect(xml).toContain("Open Government Licence");
});

test("the map is optional, shows the same records, and can set the place", async ({ page, browserName }) => {
  const seen = await open(page);
  await search(page);
  const toggle = page.getByRole("button", { name: "Show the map" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  const status = page.locator("#map-status");
  await expect(status).toContainText(/set the place|could not start/, { timeout: 20_000 });
  const started = !((await status.textContent()) ?? "").includes("could not start");
  // Chromium always has WebGL here. The others may not in a headless run, and then the page has to say so.
  if (browserName === "chromium") expect(started).toBe(true);
  if (started) {
    await expect(page.locator("#map canvas")).toBeVisible();
    if (process.env.EXPECT_TILES) await expect(status).toContainText("Click or tap the map to set the place there.");
    await expect(page.locator("#map")).toContainText("OpenStreetMap");
    const box = await page.locator("#map canvas").boundingBox();
    if (!box) throw new Error("the map has no size");
    await page.mouse.click(box.x + box.width * 0.04, box.y + box.height * 0.05);
    await expect(page.locator("#status")).toContainText("of Pin at 49.");
    await page.getByRole("button", { name: "Use the centre of the map as the place" }).click();
    await expect(page.getByRole("heading", { name: "Results" })).toBeFocused();
  } else {
    await expect(status).toContainText("The list below has everything.");
  }
  await expect(page.locator("#status")).toContainText(/\d+ records? within 500 m of/);
  await page.getByRole("button", { name: "Hide the map" }).click();
  await expect(page.locator("#map-wrap")).toBeHidden();
  expect(seen.problems.filter((problem) => /Content[- ]Security[- ]Policy/i.test(problem))).toEqual([]);
});

test("does not load the map library until the map is asked for", async ({ page }) => {
  const seen = await open(page);
  await search(page);
  expect(seen.requests.filter((url) => /chunks\/map-|maplibre|\.pmtiles|fonts\//.test(url))).toEqual([]);
});

test("ships a strict content security policy and an installable manifest", async ({ page, request, baseURL }) => {
  await open(page);
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content");
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("script-src 'self'");
  expect(csp).toContain("connect-src 'self'");
  expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|https?:|\*/);
  const manifest = (await (await request.get(`${baseURL ?? ""}manifest.webmanifest`)).json()) as { display: string; icons: { src: string }[]; start_url: string };
  expect(manifest).toMatchObject({ display: "standalone", start_url: "./" });
  for (const icon of manifest.icons) expect((await request.get(`${baseURL ?? ""}${icon.src}`)).ok(), icon.src).toBe(true);
  expect((await request.get(`${baseURL ?? ""}sw.js`)).ok()).toBe(true);
});

test("fits a 320 pixel screen without sideways scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await open(page);
  await search(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

for (const scheme of ["light", "dark"] as const) {
  test(`has no accessibility violations axe can find, ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page);
    const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];
    expect((await new AxeBuilder({ page }).withTags(tags).analyze()).violations).toEqual([]);
    await search(page);
    await page.getByText("Where the city lists what is open for comment").click();
    await page.getByLabel("Addition and alteration permits").check();
    await page.getByRole("button", { name: "Show the map" }).click();
    await expect(page.locator("#map-status")).toContainText(/set the place|could not start/, { timeout: 20_000 });
    const results = await new AxeBuilder({ page }).withTags(tags).analyze();
    expect(results.violations.map((violation) => ({ id: violation.id, nodes: violation.nodes.map((node) => node.target.join(" ")) }))).toEqual([]);
  });
}
