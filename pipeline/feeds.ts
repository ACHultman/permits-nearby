/**
 * Atom feeds, one per local area and one for the whole city, written from the
 * change log. There are no accounts, so a feed reader is the subscription.
 */
import { UNPLACED_SLUG, slugify, type AreaIndexEntry, type Change } from "../src/core/types.js";

const MAX_ENTRIES = 80;

const escapeXml = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const TYPE_LABEL: Record<Change["type"], string> = {
  new: "New",
  stage: "Stage changed",
  status: "Status changed",
  removed: "No longer listed",
};

/** A record's page in the app. */
export function recordLink(site: string, id: string, area: string | null): string {
  return `${site}#a=${area === null ? UNPLACED_SLUG : slugify(area)}&r=${encodeURIComponent(id)}`;
}

/**
 * A change is dated by calendar day. Noon Pacific standard time is 20:00 UTC,
 * and stays on the same Pacific day in summer.
 */
const stamp = (date: string): string => `${date}T20:00:00Z`;

export function atomFeed(options: {
  site: string;
  /** Null for the city-wide feed. */
  area: string | null;
  generated: string;
  changes: Change[];
}): string {
  const { site, area, generated } = options;
  const entries = options.changes.filter((entry) => area === null || entry.area === area).slice(0, MAX_ENTRIES);
  const slug = area === null ? "all" : slugify(area);
  const self = `${site}data/feeds/${slug}.xml`;
  const title = `Permits Nearby: ${area ?? "all of Vancouver"}`;
  const host = new URL(site).host;
  const lines = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <title>${escapeXml(title)}</title>`,
    `  <subtitle>${escapeXml(
      "Building permits issued and council zoning votes recorded, from City of Vancouver open data. Not a City of Vancouver service.",
    )}</subtitle>`,
    `  <id>${escapeXml(self)}</id>`,
    `  <link rel="self" type="application/atom+xml" href="${escapeXml(self)}"/>`,
    `  <link rel="alternate" type="text/html" href="${escapeXml(site)}"/>`,
    `  <updated>${escapeXml(generated)}</updated>`,
    "  <author><name>permits-nearby</name></author>",
    `  <rights>${escapeXml(
      "Contains information licensed under the Open Government Licence – Vancouver.",
    )}</rights>`,
  ];
  for (const entry of entries) {
    const link = recordLink(site, entry.id, entry.area);
    lines.push(
      "  <entry>",
      `    <id>tag:${host},2026:${escapeXml(entry.id)}/${entry.date}/${entry.type}</id>`,
      `    <title>${escapeXml(`${TYPE_LABEL[entry.type]}: ${entry.title}`)}</title>`,
      `    <updated>${stamp(entry.date)}</updated>`,
      `    <link rel="alternate" type="text/html" href="${escapeXml(link)}"/>`,
      `    <category term="${escapeXml(entry.category)}"/>`,
      `    <summary>${escapeXml(entry.text)}</summary>`,
      "  </entry>",
    );
  }
  lines.push("</feed>", "");
  return lines.join("\n");
}

export function allFeeds(site: string, generated: string, areas: AreaIndexEntry[], changes: Change[]): Map<string, string> {
  const feeds = new Map<string, string>();
  feeds.set("all.xml", atomFeed({ site, area: null, generated, changes }));
  for (const area of areas) feeds.set(`${area.slug}.xml`, atomFeed({ site, area: area.name, generated, changes }));
  return feeds;
}
