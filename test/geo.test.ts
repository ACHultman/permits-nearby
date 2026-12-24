import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  bboxAround,
  bboxIntersects,
  bboxOf,
  distanceMetres,
  formatDistance,
  inCityBox,
  inPolygon,
  type Polygon,
} from "../src/core/geo.js";
import { areaAt, normaliseAreas } from "../pipeline/normalise.js";
import { parseRows, DATASETS, type Row } from "../pipeline/sources.js";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/portal/${name}`, import.meta.url), "utf8"));

describe("distance", () => {
  it("matches distances worked out by hand", () => {
    // City Hall to Science World. 1,571 m by the haversine formula on a 6,371,008.8 m sphere.
    expect(distanceMetres(49.2609, -123.1139, 49.2734, -123.1038)).toBeGreaterThan(1565);
    expect(distanceMetres(49.2609, -123.1139, 49.2734, -123.1038)).toBeLessThan(1585);
    // One thousandth of a degree of latitude is 111.2 m anywhere.
    expect(distanceMetres(49.25, -123.1, 49.251, -123.1)).toBeCloseTo(111.2, 0);
    // One thousandth of a degree of longitude at 49.25 N is 72.6 m.
    expect(distanceMetres(49.25, -123.1, 49.25, -123.101)).toBeCloseTo(72.6, 0);
    expect(distanceMetres(49.25, -123.1, 49.25, -123.1)).toBe(0);
  });

  it("is symmetric", () => {
    expect(distanceMetres(49.2, -123.2, 49.3, -123.03)).toBeCloseTo(distanceMetres(49.3, -123.03, 49.2, -123.2), 6);
  });

  it("is written for people", () => {
    expect(formatDistance(42)).toBe("40 m");
    expect(formatDistance(455)).toBe("460 m");
    expect(formatDistance(1234)).toBe("1.2 km");
  });
});

describe("boxes", () => {
  it("a box around a circle contains every point on the circle and little else", () => {
    const [w, s, e, n] = bboxAround(49.25, -123.1, 500);
    expect(distanceMetres(49.25, -123.1, n, -123.1)).toBeCloseTo(500, 0);
    expect(distanceMetres(49.25, -123.1, s, -123.1)).toBeCloseTo(500, 0);
    expect(distanceMetres(49.25, -123.1, 49.25, e)).toBeCloseTo(500, 0);
    expect(distanceMetres(49.25, -123.1, 49.25, w)).toBeCloseTo(500, 0);
  });

  it("knows when two boxes touch", () => {
    expect(bboxIntersects([0, 0, 2, 2], [1, 1, 3, 3])).toBe(true);
    expect(bboxIntersects([0, 0, 1, 1], [1, 1, 2, 2])).toBe(true);
    expect(bboxIntersects([0, 0, 1, 1], [1.1, 0, 2, 1])).toBe(false);
  });

  it("knows the city from elsewhere", () => {
    expect(inCityBox(49.2609, -123.1139)).toBe(true);
    // Burnaby, Richmond, and the null island of failed geocodes.
    expect(inCityBox(49.2488, -122.9805)).toBe(false);
    expect(inCityBox(49.1666, -123.1336)).toBe(false);
    expect(inCityBox(0, 0)).toBe(false);
  });
});

describe("point in polygon", () => {
  const square: Polygon = [
    [[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]],
    [[1, 1], [2, 1], [2, 2], [1, 2], [1, 1]],
  ];

  it("is inside the ring and outside the hole", () => {
    expect(inPolygon(3, 3, square)).toBe(true);
    expect(inPolygon(1.5, 1.5, square)).toBe(false);
    expect(inPolygon(5, 3, square)).toBe(false);
    expect(inPolygon(-0.1, 2, square)).toBe(false);
    expect(bboxOf([square])).toEqual([0, 0, 4, 4]);
  });
});

describe("the 22 local areas", () => {
  const areas = normaliseAreas(parseRows(DATASETS.areas, fixture("local-area-boundary.rows.json")));

  it("place known addresses where the city does", () => {
    // 3538 W 22nd Av, Broadway at Kingsway, Kitsilano Beach.
    expect(areaAt(areas, 49.2528, -123.1829)).toBe("Dunbar-Southlands");
    expect(areaAt(areas, 49.2625, -123.0975)).toBe("Mount Pleasant");
    expect(areaAt(areas, 49.2743, -123.1544)).toBe("Kitsilano");
  });

  it("place nothing in the water or in Burnaby", () => {
    expect(areaAt(areas, 49.31, -123.2)).toBeNull();
    expect(areaAt(areas, 49.2488, -122.9805)).toBeNull();
  });

  it("agree with the area the city wrote on every recorded permit", () => {
    const rows = fixture("issued-building-permits.rows.json") as Row[];
    let checked = 0;
    let agreed = 0;
    for (const row of rows) {
      const at = row.geo_point_2d as { lat: number; lon: number } | null;
      if (!at || typeof row.geolocalarea !== "string") continue;
      checked++;
      if (areaAt(areas, at.lat, at.lon) === row.geolocalarea) agreed++;
    }
    expect(checked).toBeGreaterThan(200);
    // A permit on a boundary street can fall either side. Nothing else should disagree.
    expect(agreed / checked).toBeGreaterThan(0.98);
  });

  it("do not overlap: no point is in two areas", () => {
    for (let lat = 49.2; lat < 49.3; lat += 0.0071) {
      for (let lon = -123.22; lon < -123.03; lon += 0.0093) {
        const hits = areas.filter((area) => area.polygons.some((polygon) => inPolygon(lon, lat, polygon)));
        expect(hits.length).toBeLessThanOrEqual(1);
      }
    }
  });
});
