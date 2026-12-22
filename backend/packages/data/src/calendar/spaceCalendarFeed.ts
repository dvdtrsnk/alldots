import type { Pool, PoolClient } from "pg";
import { runAsSystem, runInSpace } from "@alldots/shared";
import { hashToken } from "../auth/token.js";
import { getCalendarClock, wallClockToInstant, type CalendarClock } from "../calendarTime.js";
import { withTransaction } from "../db/pool.js";
import { getActiveSpaceMembership } from "../tenancy/membershipsStore.js";
import { findCalendarFeedOwner } from "../tenancy/spaceCalendarFeedsStore.js";
import { getSpaceProfile } from "../tenancy/spaceProfilesStore.js";
import { readEventTimeZone } from "./syncedEventFields.js";
import { readTime } from "./eventTime.js";
import { logger } from "./logger.js";
import { shiftDays } from "./recurrenceExpansion.js";
import { renderCalendarFeed, type FeedEvent, type FeedTime } from "./spaceCalendarFeedIcs.js";
import { readCalendarTimeline } from "./timelineRead.js";
import { createCalendarTimelineLookups } from "./timelineLookups.js";
import type { CalendarEventOccurrence, CalendarTimelineEntry, CalendarTimelineItem } from "./timelineSources.js";

/** Where a link's token lives; the client puts its own server address before it. */
export const CALENDAR_FEED_PATH_PREFIX = "/api/calendar/feeds/";

/** Days of the past and of the future a feed holds, counted from the space's today. */
export const CALENDAR_FEED_DAYS_BACK = 30;
export const CALENDAR_FEED_DAYS_AHEAD = 365;

/**
 * A rule gives at most one date a day, so a series fills the window with 396 entries and the few that began before it
 * or were moved into it; only a stored series that makes no sense reaches this.
 */
const MAX_FEED_ENTRIES_PER_SERIES = 1000;

type EventEntry = CalendarTimelineItem | CalendarEventOccurrence;

function isEventEntry(entry: CalendarTimelineEntry): entry is EventEntry {
  return entry.kind === "event";
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function uidOf(itemId: string, properties: Record<string, unknown>): string {
  return text(properties.icalUid) ?? `${itemId}@alldots`;
}

/** The tenant's wall clock of an entry as the instants or days a feed states. */
function feedTimes(entry: EventEntry, clock: CalendarClock): { start: FeedTime; end: FeedTime } {
  const lastDay = entry.endDate ?? entry.date;
  if (entry.timeFrom === null) {
    return { start: { allDay: true, date: entry.date }, end: { allDay: true, date: shiftDays(lastDay, 1) } };
  }
  return {
    start: { allDay: false, at: clock.wallClockToInstant(entry.date, entry.timeFrom) },
    end: { allDay: false, at: clock.wallClockToInstant(lastDay, entry.effectiveTo ?? entry.timeFrom) },
  };
}

/** The start the series rule gave the occurrence: its day at the series' own time, in the series' own zone. */
function originalStart(
  entry: CalendarEventOccurrence,
  series: Record<string, unknown>,
  clock: CalendarClock,
): FeedTime | null {
  const timeFrom = readTime(series.timeFrom, "timeFrom");
  const zone = readEventTimeZone(series);
  if (timeFrom === undefined || zone === undefined) return null;
  if (timeFrom === null) return { allDay: true, date: entry.occurrenceDate };
  return { allDay: false, at: wallClockToInstant(entry.occurrenceDate, timeFrom, zone ?? clock.zone) };
}

/**
 * The Events of the requesting member's own day (`readCalendarTimeline` in the member's scope) from 30 days before
 * to 365 days after `at`, as one iCalendar object. Tasks, personal values, alarms and participants are never
 * written.
 */
export async function readSpaceCalendarFeed(client: PoolClient, at: Date): Promise<string> {
  const clock = await getCalendarClock(client);
  const today = clock.today(at);
  const timeline = await readCalendarTimeline(client, {
    from: shiftDays(today, -CALENDAR_FEED_DAYS_BACK),
    to: shiftDays(today, CALENDAR_FEED_DAYS_AHEAD),
    shape: "full",
    includeSleep: false,
    maxEntriesPerSeries: MAX_FEED_ENTRIES_PER_SERIES,
  });
  const entries = timeline.items.filter(isEventEntry);
  // A virtual occurrence has no item of its own: it reads its series' values.
  const itemIds = [
    ...new Set(
      entries.flatMap((entry) => {
        if (!("seriesId" in entry)) return [entry.id];
        return entry.overridden ? [entry.id, entry.seriesId] : [entry.seriesId];
      }),
    ),
  ];
  const items = await createCalendarTimelineLookups(client).itemsByIds(itemIds);
  const propertiesById = new Map(items.map((item) => [item.id, item.properties]));

  const events: FeedEvent[] = [];
  for (const entry of entries) {
    const occurrence = "seriesId" in entry ? entry : null;
    const series = occurrence === null ? undefined : propertiesById.get(occurrence.seriesId);
    const own = propertiesById.get(occurrence !== null && !occurrence.overridden ? occurrence.seriesId : entry.id);
    const identity = occurrence === null ? own : series;
    if (own === undefined || identity === undefined) {
      logger.warn({ itemId: entry.id }, "Calendar feed left out an Event whose item could not be read");
      continue;
    }
    let recurrenceId: FeedTime | null = null;
    if (occurrence !== null) {
      recurrenceId = originalStart(occurrence, identity, clock);
      if (recurrenceId === null) {
        logger.warn({ itemId: entry.id }, "Calendar feed left out an occurrence whose series has an invalid start");
        continue;
      }
    }
    events.push({
      uid: uidOf(occurrence?.seriesId ?? entry.id, identity),
      stamp: new Date(entry.updatedAt),
      ...feedTimes(entry, clock),
      recurrenceId,
      summary: entry.title,
      location: entry.place,
      description: text(own.description),
      cancelled: entry.status === "cancelled",
    });
  }
  const profile = await getSpaceProfile(client);
  return renderCalendarFeed({ name: profile?.name ?? null, events });
}

/**
 * The feed of the link with this token, read as the link's member; `null` for a token no link has, for a member whose
 * own account is not `active` and for one who is no longer an `active` member of an `active` space. A membership that
 * ends after the check but before the read is a `NotFoundError` from the read's transaction; a read that passed the
 * check before the account was suspended finishes.
 */
export async function serveSpaceCalendarFeed(pool: Pool, token: string, at: Date): Promise<string | null> {
  const member = await runAsSystem("calendarFeedLink", async () => {
    const owner = await findCalendarFeedOwner(pool, hashToken(token));
    if (owner === null) return null;
    const membership = await getActiveSpaceMembership(pool, owner.tenantId, owner.userId);
    return membership === null ? null : { tenantId: owner.tenantId, userId: owner.userId, role: membership.role };
  });
  if (member === null) return null;
  return runInSpace(member.tenantId, { userId: member.userId, role: member.role }, () =>
    withTransaction(pool, (client) => readSpaceCalendarFeed(client, at)),
  );
}
