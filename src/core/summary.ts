/**
 * Plain-language text for a record. Every sentence here is assembled from
 * the record's fields by a fixed rule. No model writes any of it, and no
 * rule says more than the field it reads.
 */
import { daysBetween, formatDate } from "./dates.js";
import type { AnyRecord, CouncilRecord, CouncilVote, HousingRecord, PermitRecord } from "./types.js";

/** A referral older than this with no hearing vote on record is flagged as possibly stale. */
export const STALE_REFERRAL_DAYS = 120;

const PERMIT_HEADLINE: Record<PermitRecord["work"], string> = {
  new: "Permit issued for a new building",
  demolition: "Permit issued to demolish or deconstruct a building",
  alteration: "Permit issued for an addition or alteration",
  salvage: "Permit issued for salvage and abatement",
  temporary: "Permit issued for a temporary building or structure",
  outdoor: "Permit issued for an outdoor use",
  other: "Permit issued",
};

const MATTER_LABEL: Record<CouncilRecord["matter"], string> = {
  rezoning: "Rezoning",
  "text-amendment": "Zoning text amendment",
  other: "Zoning item",
};

const STAGE_HEADLINE: Record<CouncilRecord["stage"], string> = {
  referred: "referred to a public hearing",
  "hearing-voted": "voted on at a public hearing",
  "council-voted": "voted on by Council",
};

export function money(value: number): string {
  return `$${Math.round(value).toLocaleString("en-CA")}`;
}

export function headline(record: AnyRecord): string {
  switch (record.kind) {
    case "permit":
      return record.work === "other" ? `Permit issued: ${record.workLabel}` : PERMIT_HEADLINE[record.work];
    case "council":
      return `${MATTER_LABEL[record.matter]}, ${STAGE_HEADLINE[record.stage]}`;
    case "housing":
      return `Non-market housing project, city status: ${record.status}`;
  }
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function permitFacts(record: PermitRecord): string[] {
  const facts = [`Issued ${formatDate(record.issued)}.`];
  if (record.applied !== null) facts.push(`Application numbered ${formatDate(record.applied)}.`);
  if (record.uses.length > 0) {
    const specific = record.specificUses.length > 0 ? ` (${record.specificUses.join(", ")})` : "";
    facts.push(`Use on record: ${record.uses.join(", ")}${specific}.`);
  }
  if (record.storeys !== null) facts.push(`The city's description says ${plural(record.storeys, "storey", "storeys")}.`);
  if (record.units !== null) facts.push(`The city's description says ${plural(record.units, "dwelling unit", "dwelling units")}.`);
  if (record.value !== null && record.value > 0) facts.push(`Declared construction value: ${money(record.value)}.`);
  return facts;
}

export function voteLine(vote: CouncilVote): string {
  const item = vote.item === "" ? "" : `, item ${vote.item}`;
  const motion = vote.motion === "" ? "" : ` (${vote.motion})`;
  return `${formatDate(vote.date)}, ${vote.meeting}${item}${motion}: ${vote.decision}.`;
}

function councilFacts(record: CouncilRecord, today: string): string[] {
  const facts: string[] = [];
  if (record.stage === "referred") {
    facts.push(`Council voted on a referral report for this item on ${formatDate(record.stageDate)}.`);
    facts.push("No vote at a public hearing is on record for it yet.");
    const age = daysBetween(record.stageDate, today);
    if (age > STALE_REFERRAL_DAYS) {
      facts.push(
        `That was ${age} days ago. The hearing may have been held under a different title, postponed or withdrawn.`,
      );
    }
  } else if (record.stage === "hearing-voted") {
    facts.push(`A vote at a public hearing is on record for ${formatDate(record.stageDate)}.`);
  } else {
    facts.push(`A Council vote is on record for ${formatDate(record.stageDate)}.`);
  }
  facts.push(plural(record.votes.length, "recorded vote", "recorded votes") + " in the last two years.");
  if (record.approximate) facts.push("Placed at the nearest civic number the city lists on that street.");
  return facts;
}

function housingFacts(record: HousingRecord): string[] {
  const facts: string[] = [];
  if (record.units !== null && record.units > 0) facts.push(`${plural(record.units, "unit", "units")} on record.`);
  if (record.operator !== null) facts.push(`Operator on record: ${record.operator}.`);
  return facts;
}

/** The sentences under a record's headline. `today` is a Pacific calendar date. */
export function facts(record: AnyRecord, today: string): string[] {
  switch (record.kind) {
    case "permit":
      return permitFacts(record);
    case "council":
      return councilFacts(record, today);
    case "housing":
      return housingFacts(record);
  }
}

/**
 * The city's own pages. Linked, never copied. vancouver.ca asks that links
 * to it be few, sit beside a plain link to the site itself, and carry no
 * logo, so these appear once, in one place, and not on every record.
 */
export const CITY_LINKS = {
  home: "https://vancouver.ca/",
  councilMeetings: "https://vancouver.ca/your-government/city-council-meetings-and-decisions.aspx",
  hearingComments: "https://vancouver.ca/your-government/contact-council-public-hearing.aspx",
  speakToCouncil: "https://vancouver.ca/your-government/speak-at-city-council-meetings.aspx",
  rezoningApplications: "https://www.shapeyourcity.ca/rezoning",
  developmentApplications: "https://www.shapeyourcity.ca/development",
  openData: "https://opendata.vancouver.ca/",
  licence: "https://opendata.vancouver.ca/pages/licence/",
} as const;

/** The day the guidance below was last read against the city's pages. */
export const GUIDANCE_CHECKED = "2026-12-24";

export interface GuidanceStep {
  heading: string;
  text: string;
  links: { label: string; url: string }[];
}

/**
 * Where a person can still have a say. None of this is in the open data, so
 * it is a description of where to look, checked by hand on GUIDANCE_CHECKED.
 */
export const GUIDANCE: GuidanceStep[] = [
  {
    heading: "Applications still under review",
    text: "The city lists rezoning and development permit applications on its Shape Your City site, each with its own page and comment form. Development permit pages give the dates of the comment period. These applications are not published as open data, so they are not in this tool.",
    links: [
      { label: "Rezoning applications on Shape Your City", url: CITY_LINKS.rezoningApplications },
      { label: "Development applications on Shape Your City", url: CITY_LINKS.developmentApplications },
    ],
  },
  {
    heading: "Items going to a public hearing",
    text: "Council holds a public hearing for some rezonings. The city takes written comments until shortly after the speakers list closes at the hearing, and people can register to speak. The hearing dates are on the city's council meetings page, not in the open data.",
    links: [
      { label: "Council meetings and decisions", url: CITY_LINKS.councilMeetings },
      { label: "Send comments on a public hearing item", url: CITY_LINKS.hearingComments },
      { label: "Speak at a Council meeting or public hearing", url: CITY_LINKS.speakToCouncil },
    ],
  },
  {
    heading: "Items decided without a hearing",
    text: "The city says provincial law now prohibits a public hearing for a mostly residential project that fits the Official Development Plan. Council decides those at a regular meeting, and comments are in writing only. The open data shows such an item only after Council has voted.",
    links: [{ label: "Council meetings and decisions", url: CITY_LINKS.councilMeetings }],
  },
];

export interface Say {
  /** True only when the open data suggests a hearing has not been held yet. */
  open: boolean;
  text: string;
}

/** What a person can still do about a record, as far as the open data can say. */
export function say(record: AnyRecord, today: string): Say {
  if (record.kind === "council" && record.stage === "referred") {
    const stale = daysBetween(record.stageDate, today) > STALE_REFERRAL_DAYS;
    return {
      open: !stale,
      text: stale
        ? "This item was referred to a public hearing long enough ago that the hearing has probably been held. The city's council meetings page says where it stands."
        : "This item has been referred to a public hearing and no hearing vote is on record. The hearing date is not in the open data. The city's council meetings page lists the dates and says how to send comments or ask to speak.",
    };
  }
  if (record.kind === "council") {
    return { open: false, text: "Council has voted on this item. The open data records the vote and nothing after it." };
  }
  if (record.kind === "permit") {
    return {
      open: false,
      text: "A building permit is issued after the decisions are made. There is no comment period on an issued permit.",
    };
  }
  return { open: false, text: "The open data gives this project's status and nothing about comment periods." };
}

/** One paragraph for a feed entry or a tool result. */
export function describe(record: AnyRecord, today: string): string {
  return [`${headline(record)}.`, ...facts(record, today)].join(" ");
}
