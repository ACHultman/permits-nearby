# Fixtures

`portal/` holds responses from the City of Vancouver Open Data Portal, recorded on 2026-12-24, for the tests and for the site the browser tests run against. For each of the five datasets there is the catalog metadata (`<dataset>.meta.json`, cut down to the field list and licence) and the export rows (`<dataset>.rows.json`).

Contains information licensed under the [Open Government Licence – Vancouver](https://opendata.vancouver.ca/pages/licence/).

They are excerpts, and they were altered:

- **Permits**: 299 of about 9,100 rows. Permits in Kitsilano, Mount Pleasant and Dunbar-Southlands, plus a few rows with no location or no address to exercise those paths. Only the fields the pipeline requests were recorded, so there are no applicant or contractor fields.
- **Descriptions**: where a permit description named a person, a firm, a phone number or an email address, it was replaced with a stand-in ("Test Person", "Example Engineering", 555-01xx numbers). The stand-ins keep the shape of the text, so the scrubbing rules are tested against the real patterns without republishing anyone's name.
- **Council votes**: 78 grouped rows (vote counts by decision, no member names), covering 22 zoning items chosen to include referrals, hearings, amendments and procedural motions.
- **Non-market housing**: 70 of 632 rows.
- **Addresses**: every address on 29 streets, as number, street and point.
- **Local areas**: complete.

The tests set the clock to noon Pacific on 2026-12-24, so "new this week" and "hearing may still be ahead" do not drift as the fixtures age.
