import { parseRecurrenceRule, recurrenceDatesInZone, type RecurrenceRule } from "../../recurrenceExpansion.js";
import { dayOfStart, formatLocalStart, type LocalStart } from "../../syncedEventFields.js";

/** A series as a write is about to give it to the calendar. */
export interface WrittenSeries {
  rule: string | null;
  date: string;
  timeFrom: string | null;
  zone: string | null;
}

/** What the calendar's series holds before the write. */
export interface HeldSeries {
  timeFrom: string | null;
  /** The starts it excludes. */
  excluded: readonly LocalStart[];
  extraDates: ReadonlySet<LocalStart>;
  hasFurtherRule: boolean;
}

function hasOccurrenceAt(rule: RecurrenceRule, series: WrittenSeries, start: LocalStart): boolean {
  const day = dayOfStart(start);
  if (start.includes("T") && start.slice(11) !== series.timeFrom) return false;
  const from = { date: series.date, time: series.timeFrom ?? "00:00" };
  return recurrenceDatesInZone(rule, from, series.timeFrom === null, series.zone ?? "UTC", {
    from: day,
    to: day,
  }).includes(day);
}

/** The starts a held exclusion has in the series as written; a further rule moves with the series' start. */
function writtenStarts(start: LocalStart, held: HeldSeries, series: WrittenSeries): LocalStart[] {
  const date = dayOfStart(start);
  if (series.timeFrom === null) return [date];
  const moved = formatLocalStart({ date, time: series.timeFrom });
  if (!start.includes("T")) return [moved];
  return start.slice(11) === held.timeFrom ? [start, moved] : [start];
}

/**
 * The starts that stay excluded although the written list does not name them: what a further rule of the series leaves
 * out and neither the first rule as written nor an extra date has at that start. None for a first rule that cannot be
 * expanded.
 */
export function furtherRuleExclusions(
  series: WrittenSeries,
  held: HeldSeries,
  written: readonly LocalStart[],
): LocalStart[] {
  if (!held.hasFurtherRule || series.rule === null) return [];
  const rule = parseRecurrenceRule(series.rule);
  if (rule === null) return [];
  const listed = new Set(written);
  const kept = held.excluded
    .filter((start) => !held.extraDates.has(start))
    .flatMap((start) => writtenStarts(start, held, series))
    .filter((start) => !listed.has(start) && !hasOccurrenceAt(rule, series, start));
  return [...new Set(kept)];
}
