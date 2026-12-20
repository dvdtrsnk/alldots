import { DateTime } from "luxon";
import { escapeText, formatUtc, toCalendarText } from "./icalendarWriter.js";

/** An all-day value is a calendar day `YYYY-MM-DD`; a timed one an instant. */
export type FeedTime = { allDay: true; date: string } | { allDay: false; at: DateTime };

/** `end` of an all-day event is the day after its last day, as `DTEND` of a `DATE` value is exclusive. */
export interface FeedEvent {
  uid: string;
  stamp: Date;
  start: FeedTime;
  end: FeedTime;
  /** The original start of an occurrence of a series. */
  recurrenceId: FeedTime | null;
  summary: string;
  location: string | null;
  description: string | null;
  cancelled: boolean;
}

function property(name: string, time: FeedTime): string {
  return time.allDay
    ? `${name};VALUE=DATE:${DateTime.fromISO(time.date, { zone: "utc" }).toFormat("yyyyMMdd")}`
    : `${name}:${formatUtc(time.at)}`;
}

function textProperty(name: string, value: string | null): string[] {
  return value === null || value === "" ? [] : [`${name}:${escapeText(value)}`];
}

/** One `VCALENDAR` with a `VEVENT` per entry, no method, alarm, attendee or organizer. */
export function renderCalendarFeed(input: { name: string | null; events: readonly FeedEvent[] }): string {
  return toCalendarText([
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Alldots//Calendar Feed//EN",
    ...textProperty("X-WR-CALNAME", input.name),
    ...input.events.flatMap((event) => [
      "BEGIN:VEVENT",
      `UID:${escapeText(event.uid)}`,
      `DTSTAMP:${formatUtc(DateTime.fromJSDate(event.stamp))}`,
      ...(event.recurrenceId === null ? [] : [property("RECURRENCE-ID", event.recurrenceId)]),
      property("DTSTART", event.start),
      property("DTEND", event.end),
      `SUMMARY:${escapeText(event.summary)}`,
      ...textProperty("LOCATION", event.location),
      ...textProperty("DESCRIPTION", event.description),
      ...(event.cancelled ? ["STATUS:CANCELLED"] : []),
      "END:VEVENT",
    ]),
    "END:VCALENDAR",
  ]);
}
