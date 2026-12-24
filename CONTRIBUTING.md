# Contributing

## Running it

Node 22 or later.

```sh
npm install            # also builds dist/
npm run check          # lint, typecheck, tests, and a packed-tarball smoke test
npm run pedant         # audit the built MCP server with mcp-pedant
npm run site:fixtures  # build site/ from the recorded fixtures
npm run e2e            # the browser tests (first: npx playwright install)
```

CI runs `check` on Linux (Node 22, 24, 26), macOS and Windows, the browser tests in Chromium, Firefox and WebKit with axe, an [mcp-pedant](https://github.com/ACHultman/mcp-pedant) audit at `--fail-on low`, gitleaks over the history, and an install from git on npm 10, 11 and 12. A pull request needs all of it green.

`npm test` does not touch the network. The pipeline tests run on the responses recorded in `fixtures/portal`. `npm run smoke` runs `npm install`, so it needs the registry.

## Where things are

- `src/core/`: rules shared by the pipeline, the page and the MCP server. Dates in Pacific time, distances, address matching, and the sentences that describe a record.
- `pipeline/`: fetch, check, normalise, diff, write. `pipeline/sources.ts` lists every field requested from the portal.
- `web/`: the page. `web/map.ts` is loaded only when the map is opened.
- `src/server.ts`, `src/data.ts`: the MCP server and its cached reader.
- `e2e/`: Playwright.

## Rules I hold the project to

- A sentence about a record comes from that record's fields by a fixed rule, or it is not said. No model-written summaries.
- Every record links to the city's own copy.
- No field that names a person is requested from the portal. A new field goes in `pipeline/sources.ts` with a reason.
- The copy is neutral. This is a notification tool. It does not argue for or against any project.
- Nothing is loaded from another origin. The content security policy in `web/index.html` enforces it and a test checks it.
- Shape Your City and vancouver.ca are linked to, not scraped.

## The tests, by level

- `test/pipeline.test.ts`: the pipeline on recorded responses, including a field that disappears, a type that changes, and counts that collapse. Each must fail the run and leave the previous output alone.
- `test/dates.test.ts`, `test/geo.test.ts`, `test/address.test.ts`: the shared rules. Dates are tested across the 2025 and 2026 clock changes.
- `test/server.test.ts`: the MCP server and an SDK client in one process, in both protocol eras.
- `test/stdio.test.ts`: the compiled binary as a child process.
- `test/data.test.ts`: the cache.
- `e2e/app.spec.ts`: the built site in three engines.
- `scripts/check-live.mjs`: the deployed site, against the portal.

## Releasing

1. Bump `version` in `package.json` (`npm version --no-git-tag-version <x.y.z>` also updates the lockfile) and in `server.json`, in all three places it appears there.
2. Move the "Unreleased" notes in `CHANGELOG.md` under the new version, with the date.
3. Update the pinned tag in the README. `test/release.test.ts` fails if any of these disagree.
4. Tag `vX.Y.Z` on `main` and publish a GitHub Release from the changelog entry.

Publishing the release runs `.github/workflows/release.yml`, which checks the tag against `package.json`, runs `npm run check`, builds the MCP Bundle and attaches it and its `server.json` to the release. Nothing is published to npm or to the MCP Registry.
