import { describe, expect, it } from "vitest";

import {
  addDays,
  cityDate,
  daysBetween,
  formatDate,
  formatPacificDateTime,
  isRecent,
  isYmd,
  pacificDate,
  relativeDays,
} from "../src/core/dates.js";
import { STALE_REFERRAL_DAYS, facts, say } from "../src/core/summary.js";
import type { CouncilRecord } from "../src/core/types.js";

const at = (iso: string): Date => new Date(iso);

describe("the calendar date in Vancouver", () => {
  it("is the day before UTC's for the evening hours", () => {
    expect(pacificDate(at("2026-12-25T03:00:00Z"))).toBe("2026-12-24");
    expect(pacificDate(at("2026-12-25T08:00:00Z"))).toBe("2026-12-25");
  });

  it("changes at local midnight on the day the clocks go forward (2026-03-08)", () => {
    // Standard time, UTC-8, until 02:00 that morning.
    expect(pacificDate(at("2026-03-08T07:59:59Z"))).toBe("2026-03-07");
    expect(pacificDate(at("2026-03-08T08:00:00Z"))).toBe("2026-03-08");
    // After the change the offset is UTC-7, so the next midnight is 07:00 UTC.
    expect(pacificDate(at("2026-03-09T06:59:59Z"))).toBe("2026-03-08");
    expect(pacificDate(at("2026-03-09T07:00:00Z"))).toBe("2026-03-09");
  });

  it("changes at local midnight on the day the clocks went back (2025-11-02)", () => {
    // Daylight time, UTC-7, until 02:00 that morning.
    expect(pacificDate(at("2025-11-02T06:59:59Z"))).toBe("2025-11-01");
    expect(pacificDate(at("2025-11-02T07:00:00Z"))).toBe("2025-11-02");
    // The 25-hour day ends at 08:00 UTC, not 07:00.
    expect(pacificDate(at("2025-11-03T07:59:59Z"))).toBe("2025-11-02");
    expect(pacificDate(at("2025-11-03T08:00:00Z"))).toBe("2025-11-03");
  });

  it("gives the same date whether or not the runtime knows B.C. stopped changing its clocks in 2026", () => {
    // From November 2026 the offset is UTC-7 all year. A runtime with older
    // time zone data says UTC-8 in winter. Away from the hour around
    // midnight the calendar date is the same either way.
    expect(pacificDate(at("2026-11-01T12:00:00Z"))).toBe("2026-11-01");
    expect(pacificDate(at("2026-12-24T20:00:00Z"))).toBe("2026-12-24");
    expect(pacificDate(at("2027-01-23T05:30:00Z"))).toBe("2027-01-22");
  });

  it("writes a time in Pacific time, in both halves of the year", () => {
    expect(formatPacificDateTime(at("2025-12-24T14:51:01Z"))).toBe("Dec 24, 2025, 6:51 a.m. Pacific");
    expect(formatPacificDateTime(at("2026-07-01T19:05:00Z"))).toBe("Jul 1, 2026, 12:05 p.m. Pacific");
    expect(formatPacificDateTime(at("2026-07-01T07:30:00Z"))).toBe("Jul 1, 2026, 12:30 a.m. Pacific");
    expect(formatPacificDateTime(at("2026-03-08T10:30:00Z"))).toBe("Mar 8, 2026, 3:30 a.m. Pacific");
  });
});

describe("arithmetic on calendar dates", () => {
  it("counts days, not hours, across both clock changes", () => {
    expect(daysBetween("2026-03-07", "2026-03-09")).toBe(2);
    expect(daysBetween("2025-11-01", "2025-11-03")).toBe(2);
    expect(daysBetween("2026-03-01", "2026-03-31")).toBe(30);
    expect(daysBetween("2025-11-03", "2025-11-01")).toBe(-2);
  });

  it("handles year ends and leap days", () => {
    expect(daysBetween("2026-12-24", "2027-01-07")).toBe(14);
    expect(daysBetween("2028-02-28", "2028-03-01")).toBe(2);
    expect(addDays("2028-02-28", 2)).toBe("2028-03-01");
    expect(addDays("2026-12-24", -730)).toBe("2024-12-24");
    expect(addDays("2026-03-08", 1)).toBe("2026-03-09");
  });

  it("refuses things that are not dates", () => {
    expect(isYmd("2026-02-30")).toBe(false);
    expect(isYmd("2026-2-3")).toBe(false);
    expect(isYmd(20261224)).toBe(false);
    expect(() => daysBetween("yesterday", "2026-01-01")).toThrow(RangeError);
  });

  it("takes the date the city wrote, whether or not the export added a time", () => {
    expect(cityDate("2026-12-22")).toBe("2026-12-22");
    expect(cityDate("2026-12-22T00:00:00+00:00")).toBe("2026-12-22");
    expect(cityDate(null)).toBeNull();
    expect(cityDate("22/12/2026")).toBeNull();
  });

  it("says how long ago in days", () => {
    expect(relativeDays("2026-12-24", "2026-12-24")).toBe("today");
    expect(relativeDays("2026-12-23", "2026-12-24")).toBe("yesterday");
    expect(relativeDays("2026-11-01", "2026-11-08")).toBe("7 days ago");
    expect(relativeDays("2026-12-27", "2026-12-24")).toBe("in 3 days");
    expect(formatDate("2026-03-08")).toBe("Mar 8, 2026");
  });
});

describe("'new this week'", () => {
  it("is seven calendar days, in a week with 167 hours and in one with 169", () => {
    // Clocks go forward on Mar 8: Mar 2 to Mar 9 is still seven days.
    expect(isRecent("2026-03-02", "2026-03-09")).toBe(true);
    expect(isRecent("2026-03-01", "2026-03-09")).toBe(false);
    // Clocks went back on Nov 2, 2025.
    expect(isRecent("2025-10-27", "2025-11-03")).toBe(true);
    expect(isRecent("2025-10-26", "2025-11-03")).toBe(false);
  });

  it("is not true of the future", () => {
    expect(isRecent("2026-12-25", "2026-12-24")).toBe(false);
  });

  it("uses the Pacific date of the moment, so an evening visit does not skip a day", () => {
    // 21:30 on Dec 24 in Vancouver is already Dec 25 in UTC.
    const today = pacificDate(at("2026-12-25T05:30:00Z"));
    expect(today).toBe("2026-12-24");
    expect(isRecent("2026-12-17", today)).toBe(true);
  });
});

describe("a referral that may still be open", () => {
  const referred = (stageDate: string): CouncilRecord => ({
    id: "CV-1-TEST-ST",
    kind: "council",
    title: "CD-1 Rezoning: 1 Test Street",
    area: "Kitsilano",
    lat: 49.26,
    lon: -123.15,
    date: stageDate,
    seen: stageDate,
    url: "https://opendata.vancouver.ca/",
    matter: "rezoning",
    stage: "referred",
    stageDate,
    votes: [{ date: stageDate, meeting: "Council", meetingId: 1, item: "RR1", motion: "", decision: "Carried Unanimously" }],
    approximate: false,
  });

  it("is open up to the limit and stale after it, counted in calendar days across a clock change", () => {
    // 120 days from 2025-10-20 crosses the Nov 2 change and ends on 2026-02-17.
    expect(addDays("2025-10-20", STALE_REFERRAL_DAYS)).toBe("2026-02-17");
    expect(say(referred("2025-10-20"), "2026-02-17").open).toBe(true);
    expect(say(referred("2025-10-20"), "2026-02-18").open).toBe(false);
    expect(facts(referred("2025-10-20"), "2026-02-18").join(" ")).toContain("121 days ago");
  });

  it("never claims a hearing date, because the data has none", () => {
    const text = say(referred("2026-12-15"), "2026-12-24").text;
    expect(text).toContain("The hearing date is not in the open data");
    expect(text).not.toMatch(/\d{4}/);
  });
});
