# permits-nearby

[![CI](https://github.com/ACHultman/permits-nearby/actions/workflows/ci.yml/badge.svg)](https://github.com/ACHultman/permits-nearby/actions/workflows/ci.yml)

I wanted to know what is being built near my home in Vancouver, and whether I could still say something about it. This is the part of that question the city's open data can answer: building permits issued and Council's rezoning votes near any address, refreshed daily, with a link to the city's own record on every item.

**The app: https://achultman.github.io/permits-nearby/**

![The app on a phone: an address, the map with permits around it, and the list](docs/screenshot.png)

It is not a City of Vancouver service. The city's record is the source of truth, and it can be late, incomplete or wrong.

## What it cannot tell you

I set out to show applications under review, with comment deadlines and hearing dates. The city does not publish any of that as open data. I checked all 203 datasets on the portal on 2026-12-24.

- Rezoning and development permit applications are listed on [Shape Your City](https://www.shapeyourcity.ca/rezoning). Its terms of use prohibit copying the content and automated access, so I do not scrape it.
- Hearing dates and agendas are on vancouver.ca, which blocks scripts and has similar terms.
- The open data has permits once they are **issued**, and Council votes once they are **recorded**. Both are after the decision.

There is one useful exception. When Council refers a rezoning to a public hearing, that vote appears in the voting records, usually before the hearing happens. The app lists those items as "hearing may still be ahead" until a hearing vote shows up or 120 days pass. It gives no hearing date, because there is none in the data. It links to the city's pages where the date and the comment form are.

So the app answers "what was approved and permitted around here, and what changed this week". For "what can I comment on today" it shows the referrals and sends you to the city.

## What it does

- Type an address, or click the map. The address is looked up in a copy of the city's address file that ships with the page. Nothing you type leaves your browser, and the page never asks for your location.
- Pick a radius from 250 m to 2 km. Filter by kind of record and by period. Sort by "may still be open first", newest or nearest.
- Each record says what it is in a sentence built by fixed rules from the city's fields. No language model writes anything. The city's own description is quoted, shortened.
- "New this week" marks records the daily run first saw in the last seven days.
- Save places (home, work, a parent's house). They stay in `localStorage` in your browser.
- The map is optional. Everything on it is in the list. The list works with a keyboard and a screen reader.
- Atom feeds per local area: `data/feeds/<area>.xml`, and `data/feeds/all.xml`.
- Installable as an app, light and dark, phone first.

There is no calendar file of hearing dates. I would have to invent the dates.

## Data sources

All from the [City of Vancouver Open Data Portal](https://opendata.vancouver.ca/). Contains information licensed under the [Open Government Licence – Vancouver](https://opendata.vancouver.ca/pages/licence/).

| Dataset | What I take | How fresh |
| --- | --- | --- |
| [Issued building permits](https://opendata.vancouver.ca/explore/dataset/issued-building-permits/) | Permits issued in the last two years: number, dates, type of work, address, use, value, description, location. About 9,100 rows. | Updated by the city daily. Two days behind on the day I checked. |
| [Council voting records](https://opendata.vancouver.ca/explore/dataset/council-voting-records/) | Votes whose agenda title is a rezoning, CD-1 or text amendment and names a civic address. Tallies only. | Updated after meetings. About a week behind. |
| [Non-market housing](https://opendata.vancouver.ca/explore/dataset/non-market-housing/) | Projects not yet completed: name, address, status, unit counts. About 40 rows. | Updated irregularly. A month old when I checked. |
| [Property addresses](https://opendata.vancouver.ca/explore/dataset/property-addresses/) | Civic number, street and point, for the address search. 99,705 rows. | Weekly. I refetch it weekly. |
| [Local area boundary](https://opendata.vancouver.ca/explore/dataset/local-area-boundary/) | The 22 local areas, to group records and feeds. | Static. |

The page shows the newest record date and the fetch time at the top, and the per-dataset figures under "About the data". If the daily run has not succeeded for more than three days the page says so in a warning.

The base map is © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL), cut from the [Protomaps](https://protomaps.com) daily build into one 7 MB file and served from this site. No tile server, no API key, no third-party request. Details and all other attributions are in [DATA.md](DATA.md).

## Limits

- A building permit is issued after the decisions are made. It tells you what is about to be built, not what you can still object to.
- Council's voting records leave out anything adopted on consent or by blanket motion. Some approvals never appear.
- Since 2024, provincial law bars public hearings for most housing rezonings that fit the official plan. Those go to a regular meeting, and show up here only after the vote.
- Only the last two years are kept. A council item with older votes shows the recent ones here and all of them on the city's page.
- A council item is placed on the map at the first address in its agenda title. Titles without a civic address are skipped (26 vote rows on the day I checked).
- Storeys and unit counts are shown only when the city's description states one unambiguous number. Otherwise they are left out.
- 14 of 9,140 permit rows lacked a required field and were skipped. 58 records have no usable location. They are left off the map and out of the nearby lists, and appear only in the city-wide feed.
- The address file has one row per civic number the city lists. If yours is missing, the search offers the nearest number on the street and says so.
- The 120-day cut-off for "hearing may still be ahead" is my choice. In two years of votes the gap from referral to hearing vote ran from 14 to 163 days, median 35.

## Personal data

The permit dataset carries applicant and contractor names, and the voting records carry how each member voted. I do not download either. The pipeline asks the portal for named fields only, and for vote counts grouped by decision.

Permit descriptions sometimes name a person or a firm. I publish only the first paragraph that describes the work, cut to 280 characters, and drop the whole excerpt if it matches a pattern for names, phone numbers or email addresses. That check is a heuristic. If it lets something through, [tell me](https://github.com/ACHultman/permits-nearby/issues) and I will tighten it.

The app has no analytics, no cookies and no server of mine. GitHub Pages sees the requests for the static files, as it does for any site it hosts. The place you look up is kept in the URL fragment, which browsers do not send.

## The pipeline

[`publish.yml`](.github/workflows/publish.yml) runs once a day at 14:17 UTC.

1. Fetch the five datasets from the portal's export API. Ten requests, one at a time, 1.1 seconds apart, with a User-Agent that names this repository.
2. Check each dataset's schema against what I expect. A missing field, a changed type or a changed licence stops the run before anything is written.
3. Normalise, place each record in a local area, and compare with the last run to find what is new or changed.
4. Sanity checks: at least 90% of rows readable and placed, no drop below 60% of the last run's count, newest record not a month older than before.
5. Write compact JSON per local area, the address index (32 shards, about 10 kB each gzipped), the feeds, and `index.json` last.
6. Build the site and deploy it to GitHub Pages. The browser reads these files and never calls the city's API.

The last good data lives on the `data` branch. If a run fails, the site is redeployed with that data, one issue labelled `pipeline` is opened or updated, and the run ends red. The next good run closes the issue. The workflow has a `rehearse_failure` switch that makes the pipeline fail on purpose, and I have run it: see issue #2.

After each deploy, [`check-live.mjs`](scripts/check-live.mjs) fetches the deployed site and compares five of the newest permits with the portal, field by field.

## The MCP server

The same published data, for an assistant. It reads the static files from the site above, with a three-hour disk cache. It does not call the city's API.

```sh
npx -y --allow-git=root github:ACHultman/permits-nearby#v0.1.0
```

In Claude Code:

```sh
claude mcp add permits-nearby -- npx -y --allow-git=root github:ACHultman/permits-nearby#v0.1.0
```

In a client that takes JSON:

```json
{
  "mcpServers": {
    "permits-nearby": {
      "command": "npx",
      "args": ["-y", "--allow-git=root", "github:ACHultman/permits-nearby#v0.1.0"]
    }
  }
}
```

`--allow-git=root` is what npm 12 needs to install from git. npm 10 and 11 ignore it. It is not on npm.

| Tool | What it does |
| --- | --- |
| `nearby_records` | Records within 50 to 3,000 m of an address or coordinates, nearest first. |
| `get_record` | One record, with Council's vote tallies and the city's link. |
| `pending_hearings` | Items referred to a public hearing with no hearing vote on record. |
| `changes_since` | What the daily run saw appear or change since a date, optionally in one local area. |
| `find_address` | Resolve an address against the city's address file. |
| `how_to_comment` | Where the city lists what is open for comment, and what the data lacks. |

All six are read-only and say so in their annotations. Inputs are strict schemas with bounds. Results are capped at 50 records. Every result carries the licence line and the time the data was built. It scores 100 on [mcp-pedant](https://github.com/ACHultman/mcp-pedant) at `--fail-on low`, in both protocol eras (2026-07-28 and the 2025 handshake).

`PERMITS_NEARBY_DATA_URL` points it at another copy of the data (an https URL or a directory). `PERMITS_NEARBY_CACHE_DIR` moves the cache.

It is built from my [careful-mcp-server](https://github.com/ACHultman/careful-mcp-server) template.

## What already exists

- The city mails notices to nearby addresses, puts up site signs, and lets you follow a single project on Shape Your City. None of these is "tell me about anything near this address".
- [RezoningScraper](https://github.com/rgwood/RezoningScraper) and the Discretionary Vancouver bot post every new Shape Your City application, city-wide. They scrape the site.
- [PlanningAlerts](https://www.planningalerts.org.au/) does address alerts well in Australia, where councils publish applications.

I found nothing for Vancouver that works from an address and a radius, and nothing built only on the open data.

## Development

```sh
npm install
npm run check          # lint, typecheck, unit and MCP tests, packed-tarball smoke test
npm run site:fixtures  # build the site from recorded portal responses
npm run e2e            # Playwright in Chromium, Firefox and WebKit, with axe
npm run serve          # preview site/ on http://127.0.0.1:4173/
npm run pipeline -- --out build/data   # a real run against the portal
```

More in [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md).

## Licence

The code is MIT, © Adam Hultman. The data is not mine and has its own licences: see [DATA.md](DATA.md).
