// Google Calendar v3 resources as the calendar sync's payload, and Event fields as a Google event body. Google times
// are instants with the zone they were entered in (or days for an all-day Event); Events store wall clock in a zone.
import { isDeepStrictEqual } from "node:util";
import { DateTime } from "luxon";
import { z } from "zod";
import { isIanaZoneName } from "../../../../timezone.js";
import { dayOfStart, formatLocalStart } from "../../../syncedEventFields.js";
import { shiftDays } from "../../../recurrenceExpansion.js";
import type { RemoteEvent, RemoteEventFields, RemoteParticipant } from "../../adapter.js";
import { changedEventFields, SCHEDULE_FIELD_KEYS } from "../../eventMerge.js";

const MAX_PARTICIPANTS = 500;
/** The sync's apply bound on an id; a longer `iCalUID` is not reported. */
const MAX_ID_LENGTH = 2048;

const eventTimeSchema = z.object({
  date: z.string().optional(),
  dateTime: z.string().optional(),
  timeZone: z.string().optional(),
});
type GoogleEventTime = z.infer<typeof eventTimeSchema>;

const personSchema = z.object({ email: z.string().optional(), displayName: z.string().optional() });
const attendeeSchema = personSchema.extend({
  self: z.boolean().optional(),
  optional: z.boolean().optional(),
  resource: z.boolean().optional(),
  responseStatus: z.string().optional(),
});
export const googleReminderSchema = z.object({ method: z.string(), minutes: z.number().int() });

export const googleEventSchema = z.object({
  id: z.string().min(1),
  etag: z.string().optional(),
  iCalUID: z.string().optional(),
  sequence: z.number().int().nonnegative().optional(),
  status: z.string().optional(),
  visibility: z.string().optional(),
  summary: z.string().optional(),
  description: z.string().optional(),
  location: z.string().optional(),
  start: eventTimeSchema.optional(),
  end: eventTimeSchema.optional(),
  recurrence: z.array(z.string()).optional(),
  recurringEventId: z.string().optional(),
  originalStartTime: eventTimeSchema.optional(),
  reminders: z
    .object({ useDefault: z.boolean().optional(), overrides: z.array(googleReminderSchema).optional() })
    .optional(),
  organizer: personSchema.optional(),
  attendees: z.array(attendeeSchema).optional(),
  guestsCanInviteOthers: z.boolean().optional(),
  source: z.object({ url: z.string().optional() }).optional(),
  extendedProperties: z.object({ private: z.record(z.string(), z.string()).optional() }).optional(),
});
export type GoogleEvent = z.infer<typeof googleEventSchema> & {
  /** The account's role on the calendar when Google sent the event; absent when Google did not name it. */
  accessRole?: string | undefined;
};
type GoogleReminder = z.infer<typeof googleReminderSchema>;

/** What Google says about a calendar: its zone, and the default reminders and the role of the signed-in user. */
export interface GoogleCalendarContext {
  zone: string | null;
  defaultReminders: GoogleReminder[];
  accessRole?: string | undefined;
}

/** Whether Google left the event's details out because the account's role does not show them. */
function hidesDetails({ visibility, accessRole }: GoogleEvent): boolean {
  if (accessRole === undefined || accessRole === "writer" || accessRole === "owner") return false;
  if (accessRole === "freeBusyReader") return visibility !== "public";
  return visibility === "private" || visibility === "confidential";
}

/** The zone and kind of a series, which its exceptions and overrides are expressed in. */
export interface GoogleSeries {
  zone: string | null;
  allDay: boolean;
}

export function validZone(zone: string | undefined | null): string | null {
  return typeof zone === "string" && isIanaZoneName(zone) ? zone : null;
}

export function isCancelled(event: GoogleEvent): boolean {
  return event.status === "cancelled";
}

function firstPopupMinutes(reminders: GoogleReminder[] | undefined): number | null {
  return reminders?.find((reminder) => reminder.method === "popup")?.minutes ?? null;
}

/** The zone a timed Event's times are read in: its own, else its calendar's. */
function eventZone(time: GoogleEventTime, context: GoogleCalendarContext): string | null {
  return validZone(time.timeZone) ?? context.zone;
}

function instantIn(value: string, zone: string): DateTime | null {
  const instant = DateTime.fromISO(value, { zone });
  return instant.isValid ? instant : null;
}

function isDay(value: string | undefined): value is string {
  return value !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(value) && DateTime.fromISO(value).isValid;
}

type Schedule = Pick<RemoteEventFields, "date" | "endDate" | "timeFrom" | "timeTo" | "timeZone">;

/**
 * An all-day Event's exclusive end day becomes its last day (`endDate` only when that is after `date`). A timed
 * Event is read in its start's zone; an end on the next midnight is `24:00`, and an end not after the start leaves
 * `timeTo` empty. `null` when the times are missing or unreadable.
 */
export function googleSchedule(event: GoogleEvent, context: GoogleCalendarContext): Schedule | null {
  const { start, end } = event;
  if (start === undefined) return null;
  if (start.dateTime === undefined) {
    if (!isDay(start.date)) return null;
    const lastDay = isDay(end?.date) ? shiftDays(end.date, -1) : start.date;
    return {
      date: start.date,
      endDate: lastDay > start.date ? lastDay : null,
      timeFrom: null,
      timeTo: null,
      timeZone: null,
    };
  }
  const zone = eventZone(start, context);
  if (zone === null) return null;
  const from = instantIn(start.dateTime, zone);
  if (from === null) return null;
  const date = from.toFormat("yyyy-MM-dd");
  const timeFrom = from.toFormat("HH:mm");
  const to = end?.dateTime === undefined ? null : instantIn(end.dateTime, zone);
  if (to === null || to <= from) return { date, endDate: null, timeFrom, timeTo: null, timeZone: zone };
  const closesDay = to.toFormat("HH:mm") === "00:00";
  const lastDay = closesDay ? to.minus({ days: 1 }).toFormat("yyyy-MM-dd") : to.toFormat("yyyy-MM-dd");
  return {
    date,
    endDate: lastDay > date ? lastDay : null,
    timeFrom,
    timeTo: closesDay ? "24:00" : to.toFormat("HH:mm"),
    timeZone: zone,
  };
}

export function seriesOf(schedule: Schedule): GoogleSeries {
  return { zone: schedule.timeZone, allDay: schedule.timeFrom === null };
}

/** An original start (an override's or a cancelled instance's) as a local start of the series. */
export function googleLocalStart(time: GoogleEventTime, series: GoogleSeries): string | null {
  if (time.dateTime === undefined) return isDay(time.date) ? time.date : null;
  const zone = series.zone ?? validZone(time.timeZone);
  if (zone === null) return null;
  const instant = instantIn(time.dateTime, zone);
  if (instant === null) return null;
  const date = instant.toFormat("yyyy-MM-dd");
  return series.allDay ? date : formatLocalStart({ date, time: instant.toFormat("HH:mm") });
}

/** `20261202`, `20261202T090000` (in `zone`) or `20261202T080000Z`. */
function icalValueLocalStart(value: string, zone: string | null, series: GoogleSeries): string | null {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(value.trim());
  if (match === null) return null;
  const [, year, month, day, hour, minute, second, utc] = match;
  const date = `${year}-${month}-${day}`;
  if (hour === undefined) return isDay(date) ? date : null;
  const sourceZone = utc === "Z" ? "UTC" : (zone ?? series.zone);
  if (sourceZone === null) return null;
  const instant = instantIn(`${date}T${hour}:${minute}:${second}`, sourceZone);
  if (instant === null) return null;
  return googleLocalStart({ dateTime: instant.toJSDate().toISOString(), timeZone: sourceZone }, series);
}

/**
 * A line of `recurrence`: `head` is its name with the parameters, `zone` the one its `TZID` names. Without one, a value
 * without a `Z` is in the series' zone.
 */
interface RecurrenceLine {
  text: string;
  head: string;
  name: string;
  value: string;
  zone: string | null;
}

function recurrenceLine(text: string): RecurrenceLine {
  const colon = text.indexOf(":");
  const head = colon < 0 ? text : text.slice(0, colon);
  const [rawName = "", ...params] = head.split(";");
  const tzid = params.find((param) => param.toUpperCase().startsWith("TZID="))?.slice("TZID=".length);
  return {
    text,
    head,
    name: rawName.trim().toUpperCase(),
    value: colon < 0 ? "" : text.slice(colon + 1),
    zone: validZone(tzid),
  };
}

/** The line whose rule the Events model holds. */
function firstRuleOf(lines: readonly RecurrenceLine[]): RecurrenceLine | undefined {
  return lines.find(({ name, value }) => name === "RRULE" && value.trim() !== "");
}

/** `series` for reading values in the kind they have: a day as one, a start with its time also in an all-day series. */
export function asWritten(series: GoogleSeries): GoogleSeries {
  return { zone: series.zone ?? "UTC", allDay: false };
}

/** The starts that the values of the lines `name` name; an `RDATE` value can be a period, `<start>/<end or duration>`. */
function startsOf(lines: readonly RecurrenceLine[], name: string, series: GoogleSeries): Set<string> {
  return new Set(
    lines
      .filter((line) => line.name === name)
      .flatMap((line) =>
        line.value.split(",").map((value) => icalValueLocalStart(value.split("/", 1)[0] ?? value, line.zone, series)),
      )
      .filter((start) => start !== null),
  );
}

interface GoogleRecurrence {
  rule: string | null;
  exceptionDates: string[];
  /**
   * The extra dates (`RDATE`, read `asWritten`) at another start than the series has on that day. An exclusion that names
   * one is that date's alone, and left out here like the date.
   */
  extraDatesApart: ReadonlySet<string>;
  /**
   * Property names of the lines the Events model cannot hold (`RDATE`, `EXRULE`, a second `RRULE`). Their days are not
   * shown; `keptRecurrenceLines` says which of the lines a write of the schedule keeps.
   */
  unsupported: string[];
  /** `EXDATE` values that could not be read; left out. A write of the schedule keeps them while the series has a rule. */
  unreadable: number;
}

/** The `RRULE` (without its prefix) and `EXDATE` values of a master's `recurrence` lines. */
export function googleRecurrence(lines: string[], schedule: Schedule): GoogleRecurrence {
  const series = seriesOf(schedule);
  const parsed = lines.map(recurrenceLine);
  const firstRule = firstRuleOf(parsed);
  const result: GoogleRecurrence = {
    rule: firstRule?.value.trim() ?? null,
    exceptionDates: [],
    extraDatesApart: new Set(
      [...startsOf(parsed, "RDATE", asWritten(series))].filter(
        (start) => start !== formatLocalStart({ date: dayOfStart(start), time: schedule.timeFrom }),
      ),
    ),
    unsupported: [],
    unreadable: 0,
  };
  for (const line of parsed) {
    if (line === firstRule) continue;
    if (line.name === "EXDATE") {
      for (const part of line.value.split(",")) {
        const start = icalValueLocalStart(part, line.zone, series);
        const written = icalValueLocalStart(part, line.zone, asWritten(series));
        if (start === null || written === null) result.unreadable += 1;
        else if (!result.extraDatesApart.has(written)) result.exceptionDates.push(start);
      }
    } else {
      result.unsupported.push(line.name === "" ? "unnamed" : line.name.slice(0, 32));
    }
  }
  return result;
}

/**
 * The lines of `event` that a write of the schedule with the lines `written` has to repeat, as Google has them, since
 * Google replaces the whole list and the Events model does not hold them:
 *
 * - While `written` has a rule, all but the first `RRULE` and the readable `EXDATE` values.
 * - Without one, the extra dates (`RDATE`) alone. The other lines, an `EXDATE` value that cannot be read among them,
 *   belong to the series that is over.
 * - In both cases the exclusion of an extra date, unless `written` excludes that start too: `written` names the excluded
 *   days at the start time the series has here, an extra date keeps its own. It stays also when a new rule cleared the
 *   Event's excluded days, so that no cancelled extra date comes back.
 * - Every `EXDATE` line of an event whose times cannot be read, as no value can be told from another there.
 */
export function keptRecurrenceLines(
  event: GoogleEvent,
  context: GoogleCalendarContext,
  written: readonly string[],
): string[] {
  const lines = (event.recurrence ?? []).map(recurrenceLine);
  const firstRule = firstRuleOf(lines);
  const hasRule = written.length > 0;
  const schedule = googleSchedule(event, context);
  const series = schedule === null ? null : seriesOf(schedule);
  const extraDates = series === null ? new Set() : startsOf(lines, "RDATE", asWritten(series));
  const excludedHere = series === null ? new Set() : startsOf(written.map(recurrenceLine), "EXDATE", asWritten(series));
  return lines.flatMap((line) => {
    if (line === firstRule) return [];
    if (line.name === "RDATE") return [line.text];
    if (line.name !== "EXDATE") return hasRule ? [line.text] : [];
    if (series === null) return [line.text];
    const kept = line.value.split(",").filter((value) => {
      const start = icalValueLocalStart(value, line.zone, asWritten(series));
      if (extraDates.has(start)) return !excludedHere.has(start);
      return hasRule && icalValueLocalStart(value, line.zone, series) === null;
    });
    return kept.length === 0 ? [] : [`${line.head}:${kept.join(",")}`];
  });
}

function participant(
  person: z.infer<typeof personSchema>,
  role: string | null,
  status: string | null,
): RemoteParticipant {
  return { email: person.email ?? null, name: person.displayName ?? null, role, status };
}

function attendeeRole(attendee: z.infer<typeof attendeeSchema>): string {
  if (attendee.resource === true) return "resource";
  return attendee.optional === true ? "optional" : "required";
}

/**
 * A live Google event as a `RemoteEvent`. A master passes its exception dates; an override passes its series (so
 * `recurrenceId` is in the series' zone). `null` when its times cannot be read.
 */
export function googleRemoteEvent(
  event: GoogleEvent,
  context: GoogleCalendarContext,
  options: { series: GoogleSeries | null; recurrence: GoogleRecurrence | null; exceptionDates: string[] },
): RemoteEvent | null {
  const schedule = googleSchedule(event, context);
  if (schedule === null) return null;
  let recurrenceId: string | null = null;
  if (event.recurringEventId !== undefined) {
    if (event.originalStartTime === undefined || options.series === null) return null;
    recurrenceId = googleLocalStart(event.originalStartTime, options.series);
    if (recurrenceId === null) return null;
  }
  const isHidden = hidesDetails(event);
  const recurrenceRule = recurrenceId === null ? (options.recurrence?.rule ?? null) : null;
  // Google may name the excluded days of a series whose rule it hides in one answer and leave them out of the next.
  const exceptionDates = isHidden && recurrenceRule === null ? [] : [...new Set(options.exceptionDates)].sort();
  const alertMinutes =
    event.reminders?.useDefault === false
      ? firstPopupMinutes(event.reminders.overrides)
      : firstPopupMinutes(context.defaultReminders);
  return {
    remoteId: event.id,
    href: null,
    etag: event.etag ?? null,
    seriesRemoteId: event.recurringEventId ?? null,
    fields: {
      name: event.summary ?? null,
      ...schedule,
      recurrenceRule,
      exceptionDates: recurrenceId === null && exceptionDates.length > 0 ? exceptionDates : null,
      recurrenceId,
      place: event.location ?? null,
      description: event.description ?? null,
      url: event.source?.url ?? null,
      alertMinutes,
    },
    organizer: event.organizer === undefined ? null : participant(event.organizer, null, null),
    attendees: (event.attendees ?? [])
      .slice(0, MAX_PARTICIPANTS)
      .map((attendee) => participant(attendee, attendeeRole(attendee), attendee.responseStatus ?? null)),
    icalUid: event.iCalUID !== undefined && event.iCalUID.length <= MAX_ID_LENGTH ? event.iCalUID : null,
    sequence: event.sequence ?? null,
    selfStatus: (event.attendees ?? []).find((attendee) => attendee.self === true)?.responseStatus ?? null,
    guestsCanInviteOthers: event.guestsCanInviteOthers ?? null,
    ...(isHidden ? { detailsHidden: true as const } : {}),
  };
}

/** How long a timed event takes, whatever the clocks do meanwhile; `null` for any other. */
function elapsedMs({ start, end }: GoogleEvent, zone: string | null): number | null {
  if (zone === null || start?.dateTime === undefined || end?.dateTime === undefined) return null;
  const [from, to] = [instantIn(start.dateTime, zone), instantIn(end.dateTime, zone)];
  return from === null || to === null ? null : to.toMillis() - from.toMillis();
}

/** Whether an instance of `master` still has the series' content on its own day, in everything a write of it sends. */
export function hasSeriesContent(instance: GoogleEvent, master: GoogleEvent): boolean {
  const { originalStartTime } = instance;
  const context = { zone: validZone(master.start?.timeZone), defaultReminders: [] };
  const schedule = googleSchedule(master, context);
  if (originalStartTime === undefined || instance.start === undefined || schedule === null) return false;
  const series = seriesOf(schedule);
  if (googleLocalStart(instance.start, series) !== googleLocalStart(originalStartTime, series)) return false;
  // Read in the series' zone, whichever Google gives the instance in.
  const start = context.zone === null ? instance.start : { ...instance.start, timeZone: context.zone };
  const own = googleSchedule({ ...instance, start }, context);
  if (own === null || (own.timeFrom === null) !== (schedule.timeFrom === null)) return false;
  // Across a clock change either the end's wall clock or the length can differ, though nobody changed the instance.
  const length = elapsedMs(instance, context.zone);
  const isSameLength = length !== null && length === elapsedMs(master, context.zone);
  const contentOf = (event: GoogleEvent, { date, endDate, timeTo }: Schedule) => ({
    name: event.summary ?? null,
    place: event.location ?? null,
    description: event.description ?? null,
    url: event.source?.url ?? null,
    usesDefaultAlert: event.reminders?.useDefault !== false,
    alertMinutes: firstPopupMinutes(event.reminders?.overrides),
    end: isSameLength
      ? null
      : { timeTo, days: DateTime.fromISO(endDate ?? date).diff(DateTime.fromISO(date), "days").days },
  });
  return isDeepStrictEqual(contentOf(instance, own), contentOf(master, schedule));
}

function icalDay(date: string): string {
  return date.replaceAll("-", "");
}

/** The properties a write sends. Google replaces its whole list with `recurrence`, and keeps it when that is absent. */
export type GoogleEventBody = Record<string, unknown> & { recurrence?: string[] };

/**
 * An Event's fields as the body of `events.insert` or `events.patch`. `zone` is the Event's zone, or its calendar's
 * when the Event has none. An empty field is sent as `null` or an empty list, so a patch clears what was removed; an
 * override carries no `recurrence`, since an instance has none of its own. With `base`, the event's fields as Google
 * has them, a property whose fields are as there is left out; the start, end and recurrence go together, but the
 * recurrence stays out while the event has no rule on either side: what it may have at Google are lines the Events model
 * does not hold. `recurrence` has only the lines the fields give (`keptRecurrenceLines`).
 */
export function googleEventBody(fields: RemoteEventFields, zone: string, base?: RemoteEventFields): GoogleEventBody {
  const allDay = fields.timeFrom === null;
  let start: GoogleEventTime;
  let end: GoogleEventTime;
  if (fields.timeFrom === null) {
    start = { date: fields.date };
    end = { date: shiftDays(fields.endDate ?? fields.date, 1) };
  } else {
    const timeTo = fields.timeTo ?? fields.timeFrom;
    const endDay = fields.endDate ?? fields.date;
    start = { dateTime: `${fields.date}T${fields.timeFrom}:00`, timeZone: zone };
    end =
      timeTo === "24:00"
        ? { dateTime: `${shiftDays(endDay, 1)}T00:00:00`, timeZone: zone }
        : { dateTime: `${endDay}T${timeTo}:00`, timeZone: zone };
  }
  const body: GoogleEventBody = {
    summary: fields.name,
    location: fields.place,
    description: fields.description,
    start,
    end,
    reminders: {
      useDefault: false,
      overrides: fields.alertMinutes === null ? [] : [{ method: "popup", minutes: fields.alertMinutes }],
    },
    source: fields.url === null ? null : { title: fields.name ?? fields.url, url: fields.url },
  };
  const hasNoRule = fields.recurrenceRule === null && base?.recurrenceRule === null;
  if (fields.recurrenceId === null && !hasNoRule) {
    const lines = fields.recurrenceRule === null ? [] : [`RRULE:${fields.recurrenceRule}`];
    if (fields.recurrenceRule !== null && fields.exceptionDates !== null && fields.exceptionDates.length > 0) {
      lines.push(
        allDay
          ? `EXDATE;VALUE=DATE:${fields.exceptionDates.map((entry) => icalDay(entry.slice(0, 10))).join(",")}`
          : `EXDATE;TZID=${zone}:${fields.exceptionDates
              .map((entry) => {
                const [date = entry, time = fields.timeFrom ?? "00:00"] = entry.split("T");
                return `${icalDay(date)}T${time.replace(":", "")}00`;
              })
              .join(",")}`,
      );
    }
    body.recurrence = lines;
  }
  if (base === undefined) return body;
  const changed = new Set(changedEventFields(base, fields));
  const { summary, location, description, reminders, source, ...schedule } = body;
  return {
    ...(changed.has("name") ? { summary } : {}),
    ...(changed.has("place") ? { location } : {}),
    ...(changed.has("description") ? { description } : {}),
    ...(SCHEDULE_FIELD_KEYS.some((key) => changed.has(key)) ? schedule : {}),
    ...(changed.has("alertMinutes") ? { reminders } : {}),
    ...(changed.has("url") ? { source } : {}),
  };
}
