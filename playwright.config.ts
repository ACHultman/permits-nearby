import { defineConfig, devices } from "@playwright/test";

/**
 * The browser tests run against the built site (site/), served by the same
 * small static server used for local preview. Build it first:
 *   npm run site:fixtures && npm run e2e
 */
const PORT = 4517;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  timeout: 30_000,
  use: {
    baseURL: `http://127.0.0.1:${PORT}/`,
    trace: "retain-on-failure",
    // The page registers its service worker only over https, so tests see the network as it is.
    serviceWorkers: "block",
  },
  webServer: {
    command: `node scripts/serve.mjs ${PORT} site`,
    url: `http://127.0.0.1:${PORT}/index.html`,
    reuseExistingServer: !process.env.CI,
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["iPhone 13"] } },
  ],
});
