# Data, licences and attributions

The code in this repository is MIT licensed (see [LICENSE](LICENSE)). That licence does not cover the data the pipeline fetches or the map the site serves. Those belong to others, under the terms below.

## City of Vancouver open data

Contains information licensed under the [Open Government Licence – Vancouver](https://opendata.vancouver.ca/pages/licence/).

Datasets used, all from https://opendata.vancouver.ca/:

- [issued-building-permits](https://opendata.vancouver.ca/explore/dataset/issued-building-permits/)
- [council-voting-records](https://opendata.vancouver.ca/explore/dataset/council-voting-records/)
- [non-market-housing](https://opendata.vancouver.ca/explore/dataset/non-market-housing/)
- [property-addresses](https://opendata.vancouver.ca/explore/dataset/property-addresses/)
- [local-area-boundary](https://opendata.vancouver.ca/explore/dataset/local-area-boundary/)

What the licence asks for, and where this project does it:

- **Acknowledge the source with the attribution statement and a link to the licence.** The statement above is on the page under "About the data", in every Atom feed, in every MCP tool result, in the README and here.
- **No personal information.** The licence does not grant rights to it. Applicant names, contractor names and individual council members' votes are never downloaded. Permit descriptions are published only as a scrubbed excerpt. See "Personal data" in the README.
- **No official marks, no suggestion of endorsement.** The site uses no city logo or crest, says "Not a City of Vancouver service" at the top of the page, and the City of Vancouver has not reviewed or endorsed it.

The data is provided by the city "as is". It can be late, incomplete or wrong, and so can anything derived from it here. Every record links to the city's own copy.

The recorded responses in [`fixtures/portal`](fixtures/portal) are excerpts of the same datasets under the same licence. See the README there for how they were altered.

## Not used: Shape Your City and vancouver.ca

Applications under review, comment periods and hearing dates are published on shapeyourcity.ca and vancouver.ca. Those sites are not under the open licence. Their terms of use prohibit copying their content and automated access. This project links to them and takes nothing from them. The guidance under "Where the city lists what is open for comment" was written by hand after reading the pages on 2026-12-24.

## Base map

- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, available under the [Open Database License](https://opendatacommons.org/licenses/odbl/).
- Vector tiles from the [Protomaps](https://protomaps.com) daily build of OpenStreetMap, in the Protomaps basemap schema. The publish workflow cuts the Vancouver area out with [go-pmtiles](https://github.com/protomaps/go-pmtiles) and serves the result from this site as `tiles/vancouver.pmtiles`. The file is not committed to the repository.
- Map style from [@protomaps/basemaps](https://github.com/protomaps/basemaps) (BSD-3-Clause).

The attribution is shown on the map and under "About the data".

## Software shipped in the site

- [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js) (BSD-3-Clause). Its licence text is deployed next to the script that contains it.
- [PMTiles](https://github.com/protomaps/PMTiles) (BSD-3-Clause).

## Fonts

The map labels use Noto Sans glyph ranges from [protomaps/basemaps-assets](https://github.com/protomaps/basemaps-assets) (commit `028c18f713ba`), vendored in [`web/fonts`](web/fonts). Noto Sans is © The Noto Project Authors, under the [SIL Open Font License 1.1](https://openfontlicense.org/). The page text uses the system font.
