# Changelog

All notable changes to this project are written here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-12-24

First release.

### Added

- The web app: address search against the city's address file, radius, filters, sorting, saved places, an optional self-hosted map, per-area Atom feeds, light and dark, installable.
- The daily pipeline over five City of Vancouver open datasets, with schema checks, sanity checks, last-good fallback and one tracking issue.
- Change tracking between runs: new records, council stage changes, housing status changes.
- The MCP server over the published data: `nearby_records`, `get_record`, `pending_hearings`, `changes_since`, `find_address`, `how_to_comment`.
- A check of the deployed site against the portal after every deploy.

[Unreleased]: https://github.com/ACHultman/permits-nearby/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/ACHultman/permits-nearby/releases/tag/v0.1.0
