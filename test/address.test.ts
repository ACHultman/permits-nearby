import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  decodeStreet,
  encodeStreet,
  findAddresses,
  parseQuery,
  pickNumber,
  searchAddresses,
  shardOf,
  streetCandidates,
} from "../src/core/address.js";
import { distanceMetres } from "../src/core/geo.js";
import { addressSource, runFixtures, scratch } from "./fixtures.js";

describe("street names in the city's form", () => {
  it.each([
    ["w 22nd ave", "W 22ND AV"],
    ["West 22nd Avenue", "W 22ND AV"],
    ["west 22", "W 22ND"],
    ["Main Street", "MAIN ST"],
    ["main st.", "MAIN ST"],
    ["East Hastings Street", "E HASTINGS ST"],
    ["Southwest Marine Drive", "SW MARINE DRIVE"],
    ["sw marine dr", "SW MARINE DRIVE"],
    ["West Broadway", "W BROADWAY"],
    ["Kingsway", "KINGSWAY"],
    ["St. George Street", "ST. GEORGE ST"],
    ["st george st", "ST. GEORGE ST"],
    ["East Kent Avenue South", "E KENT AV SOUTH"],
    ["River District Crossing", "RIVER DIST. CROSSING"],
    ["Angler\u2019s Place", "ANGLER'S PLACE"],
    ["W 1st Ave", "W 1ST AV"],
    ["e 13th", "E 13TH"],
    ["W 11 Av", "W 11TH AV"],
    ["E 3rd Avenue", "E 3RD AV"],
  ])("%s is %s", (typed, expected) => {
    expect(streetCandidates(typed)).toContain(expected);
  });

  it("keeps West Boulevard as a street, and also offers the direction reading", () => {
    expect(streetCandidates("West Boulevard")).toEqual(["WEST BOULEVARD", "W BOULEVARD"]);
  });
});

describe("what a person types", () => {
  it.each([
    ["3538 w 22nd ave", 3538, "w 22nd ave"],
    ["3538 West 22nd Avenue, Vancouver, BC V6S 1J3", 3538, "West 22nd Avenue"],
    ["#2-3538 W 22nd Av", 3538, "W 22nd Av"],
    ["2 - 3538 W 22nd Av", 3538, "W 22nd Av"],
    ["unit 4, 3538 W 22nd Av", 3538, "W 22nd Av"],
    ["5229-5249 Ash Street", 5229, "Ash Street"],
    ["1234A Main St", 1234, "Main St"],
  ])("%s", (typed, number, street) => {
    expect(parseQuery(typed)).toEqual({ number, street });
  });

  it("has no number when none was typed", () => {
    expect(parseQuery("  main   street ")).toEqual({ number: null, street: "main street" });
  });
});

describe("the address index", () => {
  it("survives being written and read back, to within a metre", () => {
    const points = [
      { number: 3538, lat: 49.25282, lon: -123.18293 },
      { number: 10, lat: 49.2, lon: -123.2 },
      { number: 3540, lat: 49.25283, lon: -123.18301 },
    ];
    const back = decodeStreet(encodeStreet(points));
    expect(back.map((p) => p.number)).toEqual([10, 3538, 3540]);
    for (const p of back) {
      const original = points.find((o) => o.number === p.number);
      expect(original).toBeDefined();
      if (original) expect(distanceMetres(p.lat, p.lon, original.lat, original.lon)).toBeLessThan(1.5);
    }
  });

  it("puts a street in the same shard every time", () => {
    expect(shardOf("W 22ND AV")).toBe(shardOf("W 22ND AV"));
    expect(shardOf("W 22ND AV", 32)).toBeLessThan(32);
    expect(new Set(["MAIN ST", "W 22ND AV", "KINGSWAY", "ASH ST", "E 8TH AV"].map((s) => shardOf(s))).size).toBeGreaterThan(1);
  });

  it("picks the number, or the nearest on the same side, or nothing", () => {
    const street = [100, 102, 104, 201, 203].map((number) => ({ number, lat: 49.25, lon: -123.1 }));
    expect(pickNumber(street, 102)).toMatchObject({ exact: true, point: { number: 102 } });
    expect(pickNumber(street, 106)).toMatchObject({ exact: false, point: { number: 104 } });
    expect(pickNumber(street, 103)).toMatchObject({ exact: false });
    expect(pickNumber(street, 205)).toMatchObject({ exact: false, point: { number: 203 } });
    // Two blocks away is not a neighbour.
    expect(pickNumber(street, 900)).toBeNull();
    expect(pickNumber([], 100)).toBeNull();
  });
});

describe("search over the published index", () => {
  const tmp = scratch();
  beforeAll(async () => {
    await runFixtures(tmp.dir);
  });
  afterAll(tmp.remove);

  it("finds an address the city lists, wherever the person puts the abbreviations", async () => {
    for (const typed of ["3536 w 22nd ave", "3536 West 22nd Avenue, Vancouver, BC", "#2-3536 W 22ND AV"]) {
      const [first] = await searchAddresses(typed, addressSource(tmp.dir));
      expect(first, typed).toMatchObject({ address: "3536 W 22ND AV", precision: "exact" });
      // The city's coordinates for that permit address.
      if (first) expect(distanceMetres(first.lat, first.lon, 49.2528, -123.1829)).toBeLessThan(60);
    }
  });

  it("offers both sides of town when the direction is missing", async () => {
    const matches = await searchAddresses("3536 22nd", addressSource(tmp.dir));
    expect(matches.map((m) => m.street)).toContain("W 22ND AV");
    expect(matches.map((m) => m.street)).toContain("E 22ND AV");
  });

  it("says when it is giving the nearest number, not the one typed", async () => {
    // The city issued a permit for a new duplex at 3538 in December 2026. Its address file still has only 3536.
    const [first] = await searchAddresses("3538 W 22nd Ave", addressSource(tmp.dir));
    expect(first).toMatchObject({ address: "3536 W 22ND AV", precision: "nearest" });
  });

  it("gives the middle of the street when there is no number", async () => {
    const [first] = await searchAddresses("st george", addressSource(tmp.dir));
    expect(first).toMatchObject({ street: "ST. GEORGE ST", number: null, precision: "street" });
  });

  it("lists exact hits before near misses when two streets start the same way", async () => {
    const matches = await searchAddresses("1038 main", addressSource(tmp.dir));
    expect(matches[0]?.precision).toBe("exact");
    expect(matches.map((m) => m.street)).toEqual(expect.arrayContaining(["MAIN ST", "MAINLAND ST"]));
    const order = matches.map((m) => m.precision);
    expect(order).toEqual([...order].sort((a, b) => ["exact", "nearest", "street"].indexOf(a) - ["exact", "nearest", "street"].indexOf(b)));
  });

  it("returns nothing for a street that is not in Vancouver, and for noise", async () => {
    expect(await searchAddresses("10 Downing Street", addressSource(tmp.dir))).toEqual([]);
    expect(await searchAddresses("x", addressSource(tmp.dir))).toEqual([]);
    expect(await searchAddresses("   ", addressSource(tmp.dir))).toEqual([]);
    expect(await searchAddresses("'; DROP TABLE", addressSource(tmp.dir))).toEqual([]);
  });

  it("reads only the shards of the streets it is considering", async () => {
    const source = addressSource(tmp.dir);
    await searchAddresses("3536 w 22nd ave", source);
    expect(source.shardsRead).toEqual([shardOf("W 22ND AV")]);
  });
});

describe("addresses in a council agenda title", () => {
  const streets = new Set(["ASH ST", "W BROADWAY", "KINGSWAY", "E 33RD AV", "SW MARINE DRIVE", "W 18TH AV", "W 19TH AV", "LAUREL ST", "E PENDER ST", "COMMERCIAL DRIVE", "ST. CATHERINES ST"]);

  it.each([
    ["CD-1 Rezoning: 5229-5249 Ash Street", ["5229 ASH ST"]],
    ["CD-1 Rezonings: (i) 1795 West Broadway (ii) 1368-1398 West Broadway", ["1795 W BROADWAY", "1368 W BROADWAY"]],
    ["Vancouver ODP Amendment and CD-1 Rezoning: 2396-2400 Kingsway and 2441-2493 East 33rd Avenue", ["2396 KINGSWAY", "2441 E 33RD AV"]],
    ["Miscellaneous Amendments Concerning CD-1 (475) By-law No. 9763 for 26 Southwest Marine Drive", ["26 SW MARINE DRIVE"]],
    ["Rezoning: 906-982 West 18th Avenue, 907-975 West 19th Avenue and 3403-3415 Laurel Street (Commonly Known as 966 West 18th Avenue - Balfour Block)", ["906 W 18TH AV", "907 W 19TH AV", "3403 LAUREL ST", "966 W 18TH AV"]],
    ["Rezoning: 859-883 East 33rd Avenue and 4895 St. Catherines Street", ["859 E 33RD AV", "4895 ST. CATHERINES ST"]],
    ["Vancouver ODP Amendment and CD-1 Rezoning: 1683-1691 East Pender Street and 485 Commercial Drive", ["1683 E PENDER ST", "485 COMMERCIAL DRIVE"]],
  ])("%s", (title, expected) => {
    expect(findAddresses(title, streets).map((a) => `${a.number} ${a.street}`)).toEqual(expected);
  });

  it("finds none in a title about policy", () => {
    expect(findAddresses("2027 Fee Increases for Rezoning, Development, Building, and Other Related Applications and Permits", streets)).toEqual([]);
    expect(findAddresses("CD-1 (59) Text Amendment: Vancouver General Hospital", streets)).toEqual([]);
  });
});
