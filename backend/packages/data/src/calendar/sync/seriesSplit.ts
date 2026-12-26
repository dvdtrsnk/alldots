// A series that somebody split at the provider ("this and following"): the former series ends earlier than it did, and a
// new one of the same calendar goes on after it.
import type { PoolClient } from "pg";
import { getSystemTimezone } from "../../systemSettings.js";
import { readSyncedEventSeries } from "../eventSeries.js";
import { changesDays } from "../occurrenceReset.js";
import { recurrenceDatesInZone, shiftDays } from "../recurrenceExpansion.js";
import { namesLocalStart, readEventTimeZone } from "../syncedEventFields.js";
import type { RemoteEvent, RemoteEventFields } from "./adapter.js";
import { notifySeriesSplit } from "./calendarChangeNotifications.js";
import type { PreparedPass } from "./calendarSyncPass.js";
import type { CalendarSyncIds } from "./calendarSyncStore.js";
import { textOf } from "./remoteEventPatch.js";

/** A provider's version of a series that a pass applied to a space, and the version before it. */
export interface AppliedSeriesVersion {
  calendarItemId: string;
  before: Partial<RemoteEventFields>;
  event: RemoteEvent;
}

/** A new series starts at most this many days after the first day the former one lost. */
const MAX_DAYS_AFTER_FIRST_LOST = 7;
/** How far past the start of the new series the days of the former one are looked for: no rule in use skips more. */
const LOOKAHEAD_DAYS = 5 * 366;

/** The provider's series' days in `window`; `null` for a rule or zone that cannot be read, or no rule. */
async function daysIn(
  client: PoolClient,
  fields: Partial<RemoteEventFields>,
  window: { from: string; to: string },
): Promise<string[] | null> {
  const series = readSyncedEventSeries(fields);
  const zone = readEventTimeZone(fields);
  if (series === null || series.rule === null || zone === undefined) return null;
  const time = textOf(fields.timeFrom);
  const start = { date: series.startDate, time: time ?? "00:00" };
  const allDay = time === null;
  return recurrenceDatesInZone(series.rule, start, allDay, zone ?? (await getSystemTimezone(client)), window).filter(
    (date) => !series.exceptions.some((entry) => namesLocalStart(entry, { ...start, date }, allDay)),
  );
}

/**
 * Whether `version` ends earlier than the one before it and a series that starts on `start` goes on after it: after the
 * last day that is left, and at most a week after the first day that is lost.
 */
async function continuesEndedSeries(
  client: PoolClient,
  { before, event }: AppliedSeriesVersion,
  start: string,
): Promise<boolean> {
  const to = shiftDays(start, LOOKAHEAD_DAYS);
  const last = (await daysIn(client, event.fields, { from: event.fields.date, to }))?.at(-1);
  if (last === undefined || start <= last) return false;
  const firstLost = (await daysIn(client, before, { from: shiftDays(last, 1), to }))?.[0];
  return firstLost !== undefined && start <= shiftDays(firstLost, MAX_DAYS_AFTER_FIRST_LOST);
}

/**
 * Tells the member of each series a pass ended earlier in a space that a new personal series of the pass goes on after
 * it: the space keeps the days up to the last one only.
 */
export async function tellSplitSeries(
  client: PoolClient,
  account: { ids: CalendarSyncIds; accountItemId: string },
  { appliedSeries, operations }: Pick<PreparedPass, "appliedSeries" | "operations">,
  added: readonly { calendarItemId: string; remoteId: string; eventItemId: string }[],
): Promise<void> {
  const told = new Set<string>();
  for (const version of appliedSeries) {
    if (!changesDays(version.event.fields, version.before)) continue;
    for (const operation of operations) {
      if (operation.kind !== "upsert" || operation.target.calendarItemId !== version.calendarItemId) continue;
      const { event } = operation;
      if (event.seriesRemoteId !== null || event.fields.recurrenceRule === null) continue;
      const created = added.find(
        ({ calendarItemId, remoteId }) => calendarItemId === version.calendarItemId && remoteId === event.remoteId,
      );
      if (created === undefined || told.has(created.eventItemId)) continue;
      if (!(await continuesEndedSeries(client, version, event.fields.date))) continue;
      told.add(created.eventItemId);
      const calendar = { ...account, calendarItemId: version.calendarItemId };
      await notifySeriesSplit(client, calendar, created.eventItemId, version.event);
      break;
    }
  }
}
