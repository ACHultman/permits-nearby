/**
 * What changed between the last published data and this run. The published
 * files are the only state the pipeline keeps: the previous records say when
 * each id was first seen and what stage it was at.
 */
import { addDays } from "../src/core/dates.js";
import { describe, headline } from "../src/core/summary.js";
import { categoryOf, type AnyRecord, type Change, type ChangesFile } from "../src/core/types.js";

export const KEEP_CHANGES_DAYS = 120;
/** On the first run there is nothing to compare with, so the city's own dates seed this many days. */
export const SEED_DAYS = 30;

function change(record: AnyRecord, date: string, type: Change["type"], today: string, extra: Partial<Change> = {}): Change {
  return {
    date,
    type,
    id: record.id,
    kind: record.kind,
    category: categoryOf(record),
    title: record.title,
    area: record.area,
    text: describe(record, today),
    ...extra,
  };
}

const stateOf = (record: AnyRecord): string | null =>
  record.kind === "council" ? record.stage : record.kind === "housing" ? record.status : null;

export interface DiffResult {
  records: AnyRecord[];
  changes: ChangesFile;
  added: number;
  moved: number;
}

/**
 * `current` is this run's records, `previous` the last published ones (null
 * on the first run), `today` the Pacific date of this run.
 */
export function diff(
  current: AnyRecord[],
  previous: { records: AnyRecord[]; changes: ChangesFile } | null,
  today: string,
): DiffResult {
  if (previous === null) {
    const seedFrom = addDays(today, -SEED_DAYS);
    const seeded = current
      .filter((record) => record.kind !== "housing" && record.seen >= seedFrom)
      .map((record) => change(record, record.seen, "new", today));
    return {
      records: current,
      changes: { version: 1, keptDays: KEEP_CHANGES_DAYS, baseline: today, changes: sortChanges(seeded) },
      added: 0,
      moved: 0,
    };
  }

  const before = new Map(previous.records.map((record) => [record.id, record]));
  const fresh: Change[] = [];
  let added = 0;
  let moved = 0;
  const records = current.map((record): AnyRecord => {
    const old = before.get(record.id);
    if (!old) {
      added++;
      const seen = today;
      const next = record.kind === "housing" ? { ...record, seen, date: seen } : { ...record, seen };
      fresh.push(change(next, today, "new", today));
      return next;
    }
    // Keep the first sighting. A housing project has no date of its own, so that is its date too.
    const next = record.kind === "housing" ? { ...record, seen: old.seen, date: old.seen } : { ...record, seen: old.seen };
    const was = stateOf(old);
    const now = stateOf(next);
    if (was !== null && now !== null && was !== now) {
      moved++;
      fresh.push(
        change(next, today, next.kind === "council" ? "stage" : "status", today, {
          from: was,
          to: now,
          text: `${headline(next)}. Before this run it was recorded as: ${was}.`,
        }),
      );
    }
    return next;
  });

  // A housing project that leaves the list was completed or withdrawn; the dataset does not say which here.
  const ids = new Set(current.map((record) => record.id));
  for (const old of previous.records) {
    if (old.kind === "housing" && !ids.has(old.id)) {
      fresh.push(
        change(old, today, "removed", today, {
          from: old.status,
          text: `No longer listed as an unfinished non-market housing project. It was last recorded as: ${old.status}.`,
        }),
      );
    }
  }

  const cutoff = addDays(today, -KEEP_CHANGES_DAYS);
  const kept = previous.changes.changes.filter((entry) => entry.date >= cutoff);
  return {
    records,
    changes: {
      version: 1,
      keptDays: KEEP_CHANGES_DAYS,
      baseline: previous.changes.baseline,
      changes: sortChanges([...fresh, ...kept]),
    },
    added,
    moved,
  };
}

function sortChanges(changes: Change[]): Change[] {
  return changes.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id) || a.type.localeCompare(b.type));
}
