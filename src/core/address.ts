/**
 * Addresses. The city publishes every civic address with coordinates, and
 * writes street names one way: "W 22ND AV", "MAIN ST", "SW MARINE DRIVE".
 * This file turns what a person types, and what a council agenda says, into
 * that form, and looks the result up in an index built from the city's file.
 * Nothing here talks to a geocoding service.
 */

export interface AddressMatch {
  /** The address in the city's form, e.g. "3538 W 22ND AV". */
  address: string;
  street: string;
  number: number | null;
  lat: number;
  lon: number;
  /**
   * "exact": this civic number is in the city's file.
   * "nearest": the number is not; this is the closest number on the same street.
   * "street": no number was given; this is the middle address on the street.
   */
  precision: "exact" | "nearest" | "street";
}

/** [name, shard, number of addresses] */
export type StreetEntry = [string, number, number];

export interface StreetsFile {
  version: 1;
  /** When the index was built from the city's address file, ISO 8601 UTC. */
  generated: string;
  shards: number;
  /** Coordinates in a shard are integers: round((value - origin) * 1e5). */
  origin: { lat: number; lon: number };
  streets: StreetEntry[];
}

/**
 * One shard: street name to a flat list of [number, x, y] triples, sorted by
 * number. Each value is the difference from the triple before it.
 */
export type ShardFile = Record<string, number[]>;

export const ADDRESS_SHARDS = 32;
export const ADDRESS_ORIGIN = { lat: 49.19, lon: -123.3 } as const;

const DIRECTIONS: Record<string, string> = {
  WEST: "W",
  EAST: "E",
  NORTH: "N",
  SOUTH: "S",
  SOUTHWEST: "SW",
  SOUTHEAST: "SE",
  NORTHWEST: "NW",
  NORTHEAST: "NE",
  W: "W",
  E: "E",
  N: "N",
  S: "S",
  SW: "SW",
  SE: "SE",
  NW: "NW",
  NE: "NE",
};

/** The city abbreviates only these two. Every other street type is written out. */
const TYPES: Record<string, string> = {
  STREET: "ST",
  ST: "ST",
  AVENUE: "AV",
  AVE: "AV",
  AV: "AV",
  DR: "DRIVE",
  RD: "ROAD",
  PL: "PLACE",
  CRES: "CRESCENT",
  CR: "CRESCENT",
  BLVD: "BOULEVARD",
  CRT: "COURT",
  CT: "COURT",
  SQ: "SQUARE",
  LN: "LANE",
  HWY: "HWY",
  HIGHWAY: "HWY",
  DIVERSION: "DIVERSION",
  DISTRICT: "DIST.",
};

const SAINTS = new Set(["CATHERINES", "CLAIR", "GEORGE", "LAWRENCE", "MARGARETS"]);

function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}TH`;
  const suffix = ["TH", "ST", "ND", "RD"][n % 10];
  return `${n}${suffix ?? "TH"}`;
}

function tokens(text: string): string[] {
  return text
    .toUpperCase()
    .replace(/[,;()]/g, " ")
    .replace(/[\u2018\u2019]/g, "'")
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * The ways a street name might be written in the city's form. More than one,
 * because "WEST BOULEVARD" is a street and "WEST BROADWAY" is "W BROADWAY",
 * and only the street list can say which.
 */
export function streetCandidates(text: string): string[] {
  const words = tokens(text).map((word) => word.replace(/\.$/, ""));
  if (words.length === 0) return [];
  const base = words.map((word, i) => {
    // "ST GEORGE", "ST. CLAIR": the saints keep their period.
    if (word === "ST" || word === "SAINT") {
      const next = words[i + 1];
      if (next !== undefined && SAINTS.has(next)) return "ST.";
    }
    if (i > 0 && word in TYPES) return TYPES[word] ?? word;
    if (/^\d+$/.test(word)) return ordinal(Number(word));
    return word;
  });
  const out = new Set<string>();
  out.add(base.join(" "));
  const first = base[0];
  if (first !== undefined && first in DIRECTIONS && base.length > 1) {
    out.add([DIRECTIONS[first], ...base.slice(1)].join(" "));
  }
  // "KENT AVENUE SOUTH" and "E KENT AV SOUTH" keep the trailing word; the type before it still abbreviates.
  return [...out];
}

export interface ParsedQuery {
  number: number | null;
  /** Street text with any leading number and unit removed. */
  street: string;
}

/** "#2-3538 w 22nd ave" becomes { number: 3538, street: "w 22nd ave" }. */
export function parseQuery(query: string): ParsedQuery {
  let text = query.trim().replace(/\s+/g, " ");
  // Drop "Vancouver", "BC" and a postal code from the end.
  text = text.replace(/,?\s*vancouver\b.*$/i, "").replace(/,?\s*\b[A-Z]\d[A-Z]\s?\d[A-Z]\d\s*$/i, "");
  // Drop a unit: "#2-3538", "unit 2, 3538".
  text = text.replace(/^(?:unit|suite|apt)\.?\s*\w+\s*[-,]?\s*/i, "").replace(/^#\w+\s*-\s*(?=\d)/, "");
  const m = /^(\d{1,5})(?:\s*-\s*(\d{1,5}))?[A-Za-z]?\s+(.*)$/.exec(text);
  if (m) {
    const first = m[1] ?? "";
    const second = m[2];
    // "5229-5249 Ash" is a range and starts at 5229. "2-3538 W 22nd" is unit 2 at 3538.
    const isRange = second === undefined || (second.length === first.length && Number(second) > Number(first));
    return { number: Number(isRange ? first : second), street: (m[3] ?? "").trim() };
  }
  return { number: null, street: text };
}

/** 32-bit FNV-1a. Decides which shard a street's addresses are in. */
export function shardOf(street: string, shards: number = ADDRESS_SHARDS): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < street.length; i++) {
    hash ^= street.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % shards;
}

export interface StreetPoint {
  number: number;
  lat: number;
  lon: number;
}

export function encodeStreet(points: StreetPoint[], origin = ADDRESS_ORIGIN): number[] {
  const sorted = [...points].sort((a, b) => a.number - b.number);
  const out: number[] = [];
  let pn = 0;
  let px = 0;
  let py = 0;
  for (const point of sorted) {
    const x = Math.round((point.lon - origin.lon) * 1e5);
    const y = Math.round((point.lat - origin.lat) * 1e5);
    out.push(point.number - pn, x - px, y - py);
    pn = point.number;
    px = x;
    py = y;
  }
  return out;
}

export function decodeStreet(flat: number[], origin: { lat: number; lon: number } = ADDRESS_ORIGIN): StreetPoint[] {
  const out: StreetPoint[] = [];
  let n = 0;
  let x = 0;
  let y = 0;
  for (let i = 0; i + 2 < flat.length; i += 3) {
    n += flat[i] ?? 0;
    x += flat[i + 1] ?? 0;
    y += flat[i + 2] ?? 0;
    out.push({ number: n, lon: origin.lon + x / 1e5, lat: origin.lat + y / 1e5 });
  }
  return out;
}

/**
 * The number itself if the street has it. Otherwise the closest number,
 * preferring the same side of the street (odd or even), and only within the
 * same block or the next one.
 */
export function pickNumber(points: StreetPoint[], wanted: number): { point: StreetPoint; exact: boolean } | null {
  let best: StreetPoint | null = null;
  let bestScore = Infinity;
  for (const point of points) {
    if (point.number === wanted) return { point, exact: true };
    const gap = Math.abs(point.number - wanted);
    const score = gap + (point.number % 2 === wanted % 2 ? 0 : 0.5);
    if (score < bestScore) {
      best = point;
      bestScore = score;
    }
  }
  if (!best || Math.abs(best.number - wanted) > 150) return null;
  return { point: best, exact: false };
}

/** How well a street name answers what was typed. Lower is better; null is no match. */
function rank(name: string, candidates: string[], typed: string[]): number | null {
  for (const candidate of candidates) {
    if (name === candidate) return 0;
  }
  for (const candidate of candidates) {
    if (name.startsWith(candidate)) return 1;
  }
  // Every typed word starts some word of the name, in order: "22nd" finds "W 22ND AV".
  const words = name.split(" ");
  let at = 0;
  for (const word of typed) {
    let found = -1;
    for (let i = at; i < words.length; i++) {
      if (words[i]?.startsWith(word)) {
        found = i;
        break;
      }
    }
    if (found < 0) return null;
    at = found + 1;
  }
  return 2;
}

export interface AddressSource {
  streets(): Promise<StreetsFile>;
  shard(index: number): Promise<ShardFile>;
}

export const MAX_QUERY_LENGTH = 120;

/**
 * Finds addresses for a typed query. Reads the street list, then only the
 * shards for the best few streets.
 */
export async function searchAddresses(query: string, source: AddressSource, limit = 6): Promise<AddressMatch[]> {
  const parsed = parseQuery(query.slice(0, MAX_QUERY_LENGTH));
  if (parsed.street.length < 2) return [];
  const file = await source.streets();
  const candidates = streetCandidates(parsed.street);
  const typed = (candidates[candidates.length - 1] ?? "").split(" ").filter(Boolean);
  const ranked: { entry: StreetEntry; score: number }[] = [];
  for (const entry of file.streets) {
    const score = rank(entry[0], candidates, typed);
    if (score !== null) ranked.push({ entry, score });
  }
  ranked.sort((a, b) => a.score - b.score || b.entry[2] - a.entry[2] || a.entry[0].localeCompare(b.entry[0]));
  const out: AddressMatch[] = [];
  for (const { entry } of ranked.slice(0, limit)) {
    const [street, shardIndex] = entry;
    const flat = (await source.shard(shardIndex))[street];
    if (!flat) continue;
    const points = decodeStreet(flat, file.origin);
    if (parsed.number === null) {
      const middle = points[Math.floor(points.length / 2)];
      if (middle) out.push({ address: street, street, number: null, lat: middle.lat, lon: middle.lon, precision: "street" });
      continue;
    }
    const picked = pickNumber(points, parsed.number);
    if (!picked) continue;
    out.push({
      address: `${picked.point.number} ${street}`,
      street,
      number: picked.point.number,
      lat: picked.point.lat,
      lon: picked.point.lon,
      precision: picked.exact ? "exact" : "nearest",
    });
  }
  // Exact numbers first: "1200 main" should not offer a near miss on Main above a hit on Mainland.
  const order = { exact: 0, nearest: 1, street: 2 };
  return out.sort((a, b) => order[a.precision] - order[b.precision]);
}

export interface TextAddress {
  number: number;
  street: string;
  /** The words as they appeared, e.g. "5229-5249 Ash Street". */
  text: string;
}

/**
 * Finds civic addresses in a sentence, such as a council agenda title, by
 * testing the words after each number against the city's street list.
 */
export function findAddresses(text: string, streetNames: ReadonlySet<string>): TextAddress[] {
  const out: TextAddress[] = [];
  const words = text.replace(/[,;()]/g, " ").split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(words[i] ?? "");
    if (!m) continue;
    for (let take = Math.min(5, words.length - i - 1); take >= 1; take--) {
      const phrase = words.slice(i + 1, i + 1 + take).join(" ");
      const hit = streetCandidates(phrase).find((candidate) => streetNames.has(candidate));
      if (hit !== undefined) {
        out.push({ number: Number(m[1]), street: hit, text: `${words[i] ?? ""} ${phrase}` });
        i += take;
        break;
      }
    }
  }
  return out;
}
