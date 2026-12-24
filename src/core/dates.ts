/**
 * Dates. The city's records carry plain calendar dates, and the city is in
 * the Pacific time zone, so "today" and "seven days ago" are computed there,
 * not in UTC and not in the reader's zone.
 */

export const CITY_ZONE = "America/Vancouver";

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

const partsFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: CITY_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function parts(instant: Date): Record<"year" | "month" | "day" | "hour" | "minute", string> {
  const out = { year: "", month: "", day: "", hour: "", minute: "" };
  for (const part of partsFormat.formatToParts(instant)) {
    if (part.type in out) out[part.type as keyof typeof out] = part.value;
  }
  return out;
}

/** The calendar date in Vancouver at this instant, YYYY-MM-DD. */
export function pacificDate(instant: Date): string {
  const p = parts(instant);
  return `${p.year}-${p.month}-${p.day}`;
}

export function isYmd(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = YMD.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

/** Midnight UTC of a calendar date, as a day number. Only for arithmetic between calendar dates. */
function dayNumber(ymd: string): number {
  const m = YMD.exec(ymd);
  if (!m || !isYmd(ymd)) throw new RangeError(`Not a calendar date: ${JSON.stringify(ymd)}`);
  return Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
}

/** Whole calendar days from `from` to `to`. Negative when `to` is earlier. Unaffected by clock changes. */
export function daysBetween(from: string, to: string): number {
  return dayNumber(to) - dayNumber(from);
}

export function addDays(ymd: string, days: number): string {
  return new Date((dayNumber(ymd) + days) * 86_400_000).toISOString().slice(0, 10);
}

/** Takes "2026-12-22" or "2026-12-22T00:00:00+00:00" and returns the calendar date the city wrote. */
export function cityDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const head = value.slice(0, 10);
  return isYmd(head) ? head : null;
}

/** "Dec 22, 2026". Written out, so it reads the same in every locale and every test. */
export function formatDate(ymd: string): string {
  const m = YMD.exec(ymd);
  if (!m || !isYmd(ymd)) return ymd;
  return `${MONTHS[Number(m[2]) - 1] ?? ""} ${Number(m[3])}, ${m[1]}`;
}

/** "Dec 24, 2026, 6:51 a.m. Pacific" for an instant. */
export function formatPacificDateTime(instant: Date): string {
  const p = parts(instant);
  const hour = Number(p.hour);
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${formatDate(`${p.year}-${p.month}-${p.day}`)}, ${twelve}:${p.minute} ${hour < 12 ? "a.m." : "p.m."} Pacific`;
}

/** "today", "yesterday", "5 days ago", "in 3 days". */
export function relativeDays(ymd: string, today: string): string {
  const n = daysBetween(ymd, today);
  if (n === 0) return "today";
  if (n === 1) return "yesterday";
  if (n === -1) return "tomorrow";
  return n > 0 ? `${n} days ago` : `in ${-n} days`;
}

/** True when `ymd` is today or within the `days` before it. A date in the future is not recent. */
export function isRecent(ymd: string, today: string, days = 7): boolean {
  const age = daysBetween(ymd, today);
  return age >= 0 && age <= days;
}
