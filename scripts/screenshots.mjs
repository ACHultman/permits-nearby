// Takes the screenshots in docs/ from a running copy of the site.
//   node scripts/screenshots.mjs [site URL]
// Defaults to the deployed site. Needs Playwright's Chromium (npx playwright install chromium).
import { chromium } from "@playwright/test";

const site = process.argv[2] ?? "https://achultman.github.io/permits-nearby/";
const browser = await chromium.launch();

async function shot(file, options, scrollTo) {
  const page = await browser.newPage(options);
  await page.goto(site);
  await page.getByLabel("Address in Vancouver").fill("3536 W 22nd Ave");
  await page.getByRole("option").first().waitFor();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.locator("#results article").first().waitFor();
  await page.getByRole("button", { name: "Show the map" }).click();
  await page.locator("#map-status").filter({ hasText: /set the place/ }).waitFor({ timeout: 30_000 });
  await page.waitForTimeout(4000);
  await page.evaluate((id) => (id === "top" ? window.scrollTo(0, 0) : document.getElementById(id)?.scrollIntoView()), scrollTo);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: file });
  await page.close();
}

await shot("docs/screenshot.png", { viewport: { width: 420, height: 1180 }, deviceScaleFactor: 2, colorScheme: "light" }, "map-heading");
await shot("docs/screenshot-top.png", { viewport: { width: 420, height: 900 }, deviceScaleFactor: 2, colorScheme: "light" }, "top");
await shot("docs/screenshot-dark.png", { viewport: { width: 1100, height: 900 }, colorScheme: "dark" }, "map-heading");
await browser.close();
console.log(`screenshots of ${site} written to docs/`);
