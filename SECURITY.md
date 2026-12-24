# Security

## Reporting a vulnerability

Use GitHub's private vulnerability reporting: [Report a vulnerability](https://github.com/ACHultman/permits-nearby/security/advisories/new). Please do not open a public issue for something exploitable.

Fixes land on `main` and in a new tagged release. Only the latest release is supported.

If the app is showing someone's personal information, that is worth a private report too.

## What this is

- **A static site** on GitHub Pages. No server of mine, no accounts, no cookies, no analytics. It loads scripts, styles, fonts, data and map tiles from its own origin only, under a content security policy of `default-src 'none'` with `'self'` for each kind it needs. Saved places are kept in `localStorage`.
- **A pipeline** in GitHub Actions that reads the city's public open data API and writes static files. It holds no secrets beyond the workflow's own token.
- **An MCP server**: a local process that speaks MCP on stdin and stdout. It makes HTTPS GET requests to one place, the published data (by default `https://achultman.github.io/permits-nearby/data/`), and writes only to its cache directory. No subprocesses, no telemetry. Its runtime dependencies are the MCP SDK and zod.

## What it defends against

- **Text from the city in the page.** Every string from the data is put into the page as text, never as HTML. The URL fragment is validated before use.
- **Malformed tool input.** Tool arguments are checked against strict schemas with bounds before a handler runs. Record ids and file paths are matched against patterns, so a tool argument cannot name a file outside the data.
- **A bad upstream day.** A missing field, a changed type or implausible counts stop the pipeline before it publishes. The site keeps the last good data.
- **Redirects and oversize files.** The MCP server refuses redirects and files far larger than any it publishes.

## What it does not defend against

- **The city's data being wrong.** It is copied, not verified.
- **The model.** Permit descriptions and agenda titles are free text written by city staff and applicants. The MCP server hands them to whatever model is connected. Treat them as untrusted input: text in a permit description could be phrased as an instruction.
- **Whoever controls the data location.** The MCP server trusts the JSON at `PERMITS_NEARBY_DATA_URL`. The default is this repository's Pages site, which anyone with write access to the repository can change.
- **The install path.** `npx github:ACHultman/permits-nearby` clones this repository, installs its dependencies and runs the TypeScript compiler on your machine. Pin a release tag so you get what you reviewed. A tag can be moved by whoever controls the repository.
- **The client.** Everything the tools return goes wherever your MCP client sends tool results.
