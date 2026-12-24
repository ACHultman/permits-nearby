/**
 * The map. It is loaded only when someone asks for it, and draws from files
 * on this site: vector tiles in one PMTiles archive, a style and the label
 * fonts. No tile server, no key, no request to anyone else.
 */
import { Map as MapLibreMap, AttributionControl, NavigationControl, addProtocol, setWorkerUrl, type GeoJSONSource, type StyleSpecification } from "maplibre-gl";
import type { FeatureCollection } from "geojson";
import { Protocol } from "pmtiles";

import { CITY_BBOX } from "../src/core/geo.js";
import { CATEGORIES, type Category } from "../src/core/types.js";

export interface MapRecord {
  id: string;
  lat: number | null;
  lon: number | null;
  category: Category;
  title: string;
}

export interface MapHandle {
  setPlace(lat: number, lon: number, radius: number): void;
  setRecords(records: MapRecord[]): void;
  centre(): { lat: number; lon: number };
  resize(): void;
}

export interface MapOptions {
  dark: MediaQueryList;
  onPick: (lat: number, lon: number) => void;
  onSelect: (id: string) => void;
  onStatus: (text: string) => void;
}

const TILES = "tiles/vancouver.pmtiles";
const COLOURS: Record<"light" | "dark", Record<Category, string>> = {
  light: { new: "#1f5fbf", demolition: "#b8480a", alteration: "#5f6670", "other-permit": "#6b4fa0", council: "#a8327a", housing: "#0b7a5a" },
  dark: { new: "#8ab4ff", demolition: "#ffa366", alteration: "#c2c7ce", "other-permit": "#c4acf5", council: "#f59bd0", housing: "#6fdcb8" },
};

const empty = (): FeatureCollection => ({ type: "FeatureCollection", features: [] });

/** A circle of `radius` metres as a polygon, good enough to draw. */
function ring(lat: number, lon: number, radius: number): FeatureCollection {
  const points: [number, number][] = [];
  const dLat = radius / 111_195;
  const dLon = dLat / Math.cos((lat * Math.PI) / 180);
  for (let i = 0; i <= 72; i++) {
    const angle = (i / 72) * 2 * Math.PI;
    points.push([lon + dLon * Math.cos(angle), lat + dLat * Math.sin(angle)]);
  }
  return {
    type: "FeatureCollection",
    features: [
      { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [points] } },
      { type: "Feature", properties: { centre: true }, geometry: { type: "Point", coordinates: [lon, lat] } },
    ],
  };
}

async function loadStyle(theme: "light" | "dark", withTiles: boolean): Promise<StyleSpecification> {
  if (withTiles) {
    const response = await fetch(`map/style-${theme}.json`, { credentials: "omit" });
    if (response.ok) {
      const style = (await response.json()) as StyleSpecification;
      // The style is written with paths relative to the page; MapLibre wants whole URLs.
      const base = new URL(".", location.href).href;
      style.glyphs = `${base}fonts/{fontstack}/{range}.pbf`;
      for (const source of Object.values(style.sources)) {
        if (source.type === "vector" && typeof source.url === "string") source.url = `pmtiles://${base}${TILES}`;
      }
      return style;
    }
  }
  return {
    version: 8,
    sources: {},
    layers: [{ id: "background", type: "background", paint: { "background-color": theme === "dark" ? "#1f2226" : "#e8e6df" } }],
  };
}

/** The map library's stylesheet, added to the page the first time a map is made. */
function loadStylesheet(): Promise<void> {
  return new Promise((resolve, reject) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "map/maplibre-gl.css";
    link.addEventListener("load", () => {
      resolve();
    });
    link.addEventListener("error", () => {
      reject(new Error("the map's stylesheet did not load"));
    });
    document.head.append(link);
  });
}

export async function createMap(container: HTMLElement, options: MapOptions): Promise<MapHandle> {
  await loadStylesheet();
  setWorkerUrl(new URL("map/maplibre-gl-worker.mjs", location.href).href);
  addProtocol("pmtiles", new Protocol().tile);

  // Without the tile archive the map is a plain background with the records on it.
  let withTiles = false;
  try {
    const head = await fetch(TILES, { method: "GET", headers: { range: "bytes=0-15" }, credentials: "omit" });
    withTiles = head.ok && new TextDecoder().decode((await head.arrayBuffer()).slice(0, 7)) === "PMTiles";
  } catch {
    withTiles = false;
  }
  let theme: "light" | "dark" = options.dark.matches ? "dark" : "light";
  let place: { lat: number; lon: number; radius: number } | null = null;
  let records: MapRecord[] = [];

  const map = new MapLibreMap({
    container,
    style: await loadStyle(theme, withTiles),
    center: [-123.1207, 49.2578],
    zoom: 11.3,
    minZoom: 9.5,
    maxZoom: 18,
    maxBounds: [
      [CITY_BBOX[0] - 0.25, CITY_BBOX[1] - 0.12],
      [CITY_BBOX[2] + 0.25, CITY_BBOX[3] + 0.12],
    ],
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new NavigationControl({ showCompass: false }), "top-right");
  map.addControl(
    new AttributionControl({
      compact: false,
      customAttribution: withTiles
        ? '© <a href="https://www.openstreetmap.org/copyright" rel="noopener noreferrer">OpenStreetMap</a> contributors, tiles by <a href="https://protomaps.com" rel="noopener noreferrer">Protomaps</a>. Records: City of Vancouver open data.'
        : "Records: City of Vancouver open data.",
    }),
    "bottom-right",
  );

  const recordData = (): FeatureCollection => ({
    type: "FeatureCollection",
    features: records
      .filter((record): record is MapRecord & { lat: number; lon: number } => record.lat !== null && record.lon !== null)
      .map((record) => ({
        type: "Feature",
        properties: { id: record.id, category: record.category, title: record.title },
        geometry: { type: "Point", coordinates: [record.lon, record.lat] },
      })),
  });

  /** Our own layers sit on top of whatever base style is loaded, so they are added again after a style change. */
  const addOverlays = (): void => {
    const colours = COLOURS[theme];
    const ink = theme === "dark" ? "#ecebe7" : "#1b1d1f";
    const paper = theme === "dark" ? "#16181b" : "#ffffff";
    map.addSource("place", { type: "geojson", data: place ? ring(place.lat, place.lon, place.radius) : empty() });
    map.addSource("records", { type: "geojson", data: recordData() });
    map.addLayer({ id: "place-fill", type: "fill", source: "place", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": ink, "fill-opacity": 0.06 } });
    map.addLayer({ id: "place-line", type: "line", source: "place", filter: ["==", ["geometry-type"], "Polygon"], paint: { "line-color": ink, "line-width": 2, "line-dasharray": [2, 2] } });
    map.addLayer({
      id: "records",
      type: "circle",
      source: "records",
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 4, 15, 8],
        "circle-color": ["match", ["get", "category"], ...CATEGORIES.flatMap((category) => [category, colours[category]]), ink] as unknown as string,
        "circle-stroke-color": paper,
        "circle-stroke-width": 2,
      },
    });
    map.addLayer({
      id: "place-centre",
      type: "circle",
      source: "place",
      filter: ["==", ["geometry-type"], "Point"],
      paint: { "circle-radius": 6, "circle-color": paper, "circle-stroke-color": ink, "circle-stroke-width": 3 },
    });
  };

  await new Promise<void>((resolve) => {
    map.once("load", () => {
      resolve();
    });
  });
  addOverlays();
  options.onStatus(
    withTiles
      ? "Click or tap the map to set the place there. Click a dot to jump to its record in the list."
      : "The base map is not available, so the records are drawn on a plain background. Click or tap to set the place.",
  );

  map.on("click", (event) => {
    const [hit] = map.queryRenderedFeatures(event.point, { layers: ["records"] });
    const id: unknown = hit?.properties.id;
    if (typeof id === "string") {
      options.onSelect(id);
      return;
    }
    options.onPick(event.lngLat.lat, event.lngLat.lng);
  });
  map.on("mouseenter", "records", () => {
    map.getCanvas().style.cursor = "pointer";
  });
  map.on("mouseleave", "records", () => {
    map.getCanvas().style.cursor = "";
  });

  options.dark.addEventListener("change", () => {
    theme = options.dark.matches ? "dark" : "light";
    void loadStyle(theme, withTiles).then((style) => {
      map.once("style.load", addOverlays);
      map.setStyle(style);
    });
  });

  // The canvas is not a tab stop of its own: the container is, and takes the keys.
  map.getCanvas().setAttribute("tabindex", "-1");
  map.getCanvas().setAttribute("aria-hidden", "true");
  container.addEventListener("keydown", (event) => {
    const step = 80;
    if (event.key === "ArrowUp") map.panBy([0, -step]);
    else if (event.key === "ArrowDown") map.panBy([0, step]);
    else if (event.key === "ArrowLeft") map.panBy([-step, 0]);
    else if (event.key === "ArrowRight") map.panBy([step, 0]);
    else if (event.key === "+" || event.key === "=") map.zoomIn();
    else if (event.key === "-") map.zoomOut();
    else return;
    event.preventDefault();
  });

  return {
    setPlace(lat, lon, radius) {
      place = { lat, lon, radius };
      void map.getSource<GeoJSONSource>("place")?.setData(ring(lat, lon, radius));
      const span = radius / 111_195;
      const spanLon = span / Math.cos((lat * Math.PI) / 180);
      map.fitBounds(
        [
          [lon - spanLon, lat - span],
          [lon + spanLon, lat + span],
        ],
        { padding: 28, animate: !window.matchMedia("(prefers-reduced-motion: reduce)").matches, maxZoom: 16 },
      );
    },
    setRecords(next) {
      records = next;
      void map.getSource<GeoJSONSource>("records")?.setData(recordData());
    },
    centre() {
      const centre = map.getCenter();
      return { lat: centre.lat, lon: centre.lng };
    },
    resize() {
      map.resize();
    },
  };
}
