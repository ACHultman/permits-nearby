/**
 * The published data, as the pipeline writes it and the web app and the MCP
 * server read it. Every field comes from a field in one of the city's open
 * datasets, or is computed from such fields by a rule in this repository.
 */

export const KINDS = ["permit", "council", "housing"] as const;
export type Kind = (typeof KINDS)[number];

export const PERMIT_WORK = ["new", "demolition", "alteration", "salvage", "temporary", "outdoor", "other"] as const;
export type PermitWork = (typeof PERMIT_WORK)[number];

/** What the app filters on. Permits split by type of work; the other kinds stand alone. */
export const CATEGORIES = ["new", "demolition", "alteration", "other-permit", "council", "housing"] as const;
export type Category = (typeof CATEGORIES)[number];

export const COUNCIL_STAGES = ["referred", "hearing-voted", "council-voted"] as const;
export type CouncilStage = (typeof COUNCIL_STAGES)[number];

interface RecordBase {
  /** Stable across runs. Permit number, "CV-…" for a council matter, "NMH-…" for a housing project. */
  id: string;
  kind: Kind;
  /** The address or title as the city wrote it. */
  title: string;
  /** One of the 22 local areas, or null when the record could not be placed. */
  area: string | null;
  lat: number | null;
  lon: number | null;
  /** The record's main date, YYYY-MM-DD: issue date, latest vote date, or first-seen date. */
  date: string;
  /** The date the pipeline first saw the record, YYYY-MM-DD in Pacific time. */
  seen: string;
  /** The city's own page for this record. */
  url: string;
}

export interface PermitRecord extends RecordBase {
  kind: "permit";
  work: PermitWork;
  /** The city's "type of work" value, verbatim. */
  workLabel: string;
  issued: string;
  /** The date the application received its permit number, if the city recorded it. */
  applied: string | null;
  /** Declared construction value in dollars at issue, if any. */
  value: number | null;
  uses: string[];
  specificUses: string[];
  /** A scrubbed excerpt of the city's project description, or null. */
  excerpt: string | null;
  /** Read from the excerpt by a pattern; null when the excerpt does not say. */
  storeys: number | null;
  units: number | null;
}

export interface CouncilVote {
  date: string;
  /** The city's meeting type, verbatim: "Council", "Public Hearing", … */
  meeting: string;
  meetingId: number;
  /** Agenda item label as written, such as "RR8" or "4". May be empty. */
  item: string;
  /** What was voted on, when the record names a motion other than the item itself. */
  motion: string;
  /** The city's decision value, verbatim: "Carried", "Carried Unanimously", "Lost". */
  decision: string;
}

export interface CouncilRecord extends RecordBase {
  kind: "council";
  /** "rezoning", "text-amendment" or "other", read from the agenda title. */
  matter: "rezoning" | "text-amendment" | "other";
  stage: CouncilStage;
  /** The date the stage was reached: referral vote, hearing vote, or council vote. */
  stageDate: string;
  votes: CouncilVote[];
  /** True when the first address in the title was matched only to a neighbouring civic number. */
  approximate: boolean;
}

export interface HousingRecord extends RecordBase {
  kind: "housing";
  /** The city's project status, verbatim: "Proposed", "Approved", "Under Construction". */
  status: string;
  units: number | null;
  operator: string | null;
}

export type AnyRecord = PermitRecord | CouncilRecord | HousingRecord;

export function categoryOf(record: AnyRecord): Category {
  if (record.kind === "council") return "council";
  if (record.kind === "housing") return "housing";
  if (record.work === "new" || record.work === "demolition" || record.work === "alteration") return record.work;
  return "other-permit";
}

export interface AreaFile {
  area: string;
  records: AnyRecord[];
}

export interface SourceStatus {
  dataset: string;
  title: string;
  /** The portal's page for the dataset. */
  url: string;
  licence: string;
  /** When the portal last processed the dataset, ISO 8601 UTC, from its metadata. */
  portalUpdated: string | null;
  /** The newest record date the pipeline found in it, YYYY-MM-DD. */
  newestRecord: string | null;
  /** Rows read from the portal. */
  rows: number;
  /** Records published from it. */
  published: number;
}

export interface AreaIndexEntry {
  name: string;
  slug: string;
  /** [west, south, east, north] */
  bbox: [number, number, number, number];
  count: number;
}

export interface DataIndex {
  version: 1;
  /** When the pipeline ran, ISO 8601 UTC. */
  generated: string;
  /** Records issued or voted on from this date are included, YYYY-MM-DD. */
  from: string;
  sources: SourceStatus[];
  areas: AreaIndexEntry[];
  /** Records that could not be given coordinates. They are in areas/unplaced.json. */
  unplaced: number;
  /** Days from a referral vote to the first public hearing vote, over matters that have both. */
  referralToHearing: { matters: number; minDays: number; medianDays: number; maxDays: number } | null;
}

export const CHANGE_TYPES = ["new", "stage", "status", "removed"] as const;
export type ChangeType = (typeof CHANGE_TYPES)[number];

export interface Change {
  /** YYYY-MM-DD, Pacific time. The run that saw the change, or the city's date for seeded entries. */
  date: string;
  type: ChangeType;
  id: string;
  kind: Kind;
  category: Category;
  title: string;
  area: string | null;
  /** For "stage" and "status": the old and new values. */
  from?: string;
  to?: string;
  /** One line, produced by rule. */
  text: string;
}

export interface ChangesFile {
  version: 1;
  /** Changes are kept for this many days. */
  keptDays: number;
  /** The first run of this pipeline. Entries dated before it are seeded from the city's own dates. */
  baseline: string;
  changes: Change[];
}

export const UNPLACED_SLUG = "unplaced";

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}
