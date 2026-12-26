// Google Calendar v3 resources as the calendar sync's payload, and Event fields as a Google event body. Google times
// are instants with the zone they were entered in (or days for an all-day Event); Events store wall clock in a zone.
import { isDeepStrictEqual } from "node:util";
import { DateTime } from "luxon";
import { z } from "zod";
import { isIanaZoneName } from "../../../../timezone.js";
import { formatLocalStart } from "../../../syncedEventFields.js";
import { shiftDays } from "../../../recurrenceExpansion.js";
import type { RemoteEvent, RemoteEventFields, RemoteParticipant } from "../../adapter.js";
import { furtherRuleExclusions } from "../furtherRuleExclusions.js";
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

/**
 * `20261202` as its day; `20261202T090000` (in `zone`) and `20261202T080000Z` as the instant. A time that a clock change
 * repeats is the first of the two (RFC 5545), while luxon would pick one by the offset of the server's own day.
 */
function icalValueStart(value: string, zone: string | null): string | DateTime | null {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(value.trim());
  if (match === null) return null;
  const [, year, month, day, hour, minute, second, utc] = match;
  const date = `${year}-${month}-${day}`;
  if (hour === undefined) return isDay(date) ? date : null;
  const sourceZone = utc === "Z" ? "UTC" : zone;
  if (sourceZone === null) return null;
  return instantIn(`${date}T${hour}:${minute}:${second}`, sourceZone)?.getPossibleOffsets()[0] ?? null;
}

/** An `EXDATE` value as a local start of the series, whatever zone it is written in. */
function icalValueLocalStart(value: string, zone: string | null, series: GoogleSeries): string | null {
  const start = icalValueStart(value, zone ?? series.zone);
  if (start === null || typeof start === "string") return start;
  return googleLocalStart({ dateTime: start.toJSDate().toISOString(), timeZone: start.zoneName ?? undefined }, series);
}

/** A line of `recurrence`: `head` is its name with the parameters, `zone` the one its `TZID` names. */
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
  const value = colon < 0 ? "" : text.slice(colon + 1);
  return { text, head, name: rawName.trim().toUpperCase(), value, zone: validZone(tzid) };
}

/** The line whose rule the Events model holds. */
function firstRuleOf(lines: readonly RecurrenceLine[]): RecurrenceLine | undefined {
  return lines.find(({ name, value }) => name === "RRULE" && value.trim() !== "");
}

interface GoogleRecurrence {
  rule: string | null;
  exceptionDates: string[];
  /**
   * Property names of the lines the Events model cannot hold (`RDATE`, `EXRULE`, a second `RRULE`). The app does
   * not show what they say; `keptRecurrenceLines` has those a write of the schedule keeps.
   */
  unsupported: string[];
  /** `EXDATE` values that could not be read; left out, and kept by a write of the schedule. */
  unreadable: number;
}

/** The `RRULE` (without its prefix) and `EXDATE` values of a master's `recurrence` lines. */
export function googleRecurrence(lines: string[], series: GoogleSeries): GoogleRecurrence {
  const parsed = lines.map(recurrenceLine);
  const firstRule = firstRuleOf(parsed);
  const result: GoogleRecurrence = {
    rule: firstRule?.value.trim() ?? null,
    exceptionDates: [],
    unsupported: [],
    unreadable: 0,
  };
  for (const line of parsed) {
    if (line === firstRule) continue;
    if (line.name === "EXDATE") {
      for (const part of line.value.split(",")) {
        const start = icalValueLocalStart(part, line.zone, series);
        if (start === null) result.unreadable += 1;
        else result.exceptionDates.push(start);
      }
    } else {
      result.unsupported.push(line.name === "" ? "unnamed" : line.name.slice(0, 32));
    }
  }
  return result;
}

/**
 * The lines of `event` that a write of its schedule with the lines `written` has to repeat, since Google replaces the
 * whole list and the Events model does not hold them: every line but the first `RRULE` and the `EXDATE` values that can
 * be read, and the values a further `RRULE` keeps excluded (`furtherRuleExclusions`), for which `start` is the start
 * being written. A further `RRULE` stays only while `written` has a rule. An extra date (`RDATE`) that the event excludes goes
 * once `written` does not exclude its start any more, as when the series starts at another time: it would be back.
 */
export function keptRecurrenceLines(
  event: GoogleEvent,
  written: readonly string[],
  start: GoogleEventTime | undefined,
): string[] {
  const seriesZone = validZone(event.start?.timeZone);
  // The same day, or the same instant whatever zone it is written in, has the same key; `null` cannot be read.
  const keyOf = (value: string, line: RecurrenceLine): string | null => {
    const start = icalValueStart(value, line.zone ?? seriesZone);
    return start instanceof DateTime ? String(start.toMillis()) : start;
  };
  const excludedBy = (given: readonly RecurrenceLine[]) =>
    given.filter(({ name }) => name === "EXDATE").flatMap((line) => line.value.split(",").map((v) => keyOf(v, line)));
  const lines = (event.recurrence ?? []).map(recurrenceLine);
  const ownLines = written.map(recurrenceLine);
  const firstRule = firstRuleOf(lines);
  const hasRule = firstRuleOf(ownLines) !== undefined;
  const stillExcluded = new Set(excludedBy(ownLines));
  const wouldBeBack = new Set(excludedBy(lines).filter((key) => key !== null && !stillExcluded.has(key)));
  const kept = lines.flatMap((line) => {
    if (line === firstRule || (line.name === "RRULE" && !hasRule)) return [];
    if (line.name !== "EXDATE" && line.name !== "RDATE") return [line.text];
    const values = line.value.split(",");
    const left = values.filter((value) =>
      line.name === "EXDATE" ? keyOf(value, line) === null : !wouldBeBack.has(keyOf(startOfPeriod(value), line)),
    );
    if (left.length === values.length) return [line.text];
    return left.length === 0 ? [] : [`${line.head}:${left.join(",")}`];
  });
  const rule = firstRuleOf(ownLines)?.value.trim() ?? null;
  const further = keptFurtherExclusions(event, ownLines, rule, start);
  return [...kept, ...further];
}

function heldTime(start: GoogleEventTime, series: GoogleSeries): string | null {
  return series.allDay ? null : (googleLocalStart(start, series)?.slice(11) ?? null);
}

function keptFurtherExclusions(
  event: GoogleEvent,
  written: readonly RecurrenceLine[],
  rule: string | null,
  start: GoogleEventTime | undefined,
): string[] {
  if (event.start === undefined || start === undefined) return [];
  const zone = validZone(event.start.timeZone);
  const held = { zone, allDay: event.start.dateTime === undefined };
  const zoneWritten = validZone(start.timeZone) ?? zone;
  const series = { zone: zoneWritten, allDay: start.dateTime === undefined };
  // The written start has no offset: it is wall clock in its zone.
  const [date = "", time = null] = (start.dateTime ?? start.date ?? "").split("T");
  const lines = (event.recurrence ?? []).map(recurrenceLine);
  const exclusions = lines
    .filter((line) => line.name === "EXDATE")
    .flatMap((line) => line.value.split(",").flatMap((value) => icalValueLocalStart(value, line.zone, held) ?? []));
  const extraDates = lines
    .filter((line) => line.name === "RDATE")
    .flatMap((line) =>
      line.value.split(",").flatMap((value) => icalValueLocalStart(startOfPeriod(value), line.zone, held) ?? []),
    );
  const listed = written
    .filter((line) => line.name === "EXDATE")
    .flatMap((line) => line.value.split(",").flatMap((value) => icalValueLocalStart(value, line.zone, series) ?? []));
  const kept = furtherRuleExclusions(
    { rule, date, timeFrom: time === null ? null : time.slice(0, 5), zone: zoneWritten },
    {
      timeFrom: heldTime(event.start, held),
      excluded: exclusions,
      extraDates: new Set(extraDates),
      hasFurtherRule: lines.filter(({ name }) => name === "RRULE").length > 1,
    },
    listed,
  );
  return excludedLines(kept, zoneWritten);
}

/** An `RDATE` value can be a period, `<start>/<end or duration>`. */
function startOfPeriod(value: string): string {
  return value.split("/", 1)[0] ?? value;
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

/** The `EXDATE` line of `starts`, all days or all timed in `zone`; no line for none. */
function excludedLines(starts: readonly string[], zone: string | null): string[] {
  if (starts.length === 0) return [];
  if (starts.every((entry) => !entry.includes("T"))) return [`EXDATE;VALUE=DATE:${starts.map(icalDay).join(",")}`];
  const values = starts.map((entry) => {
    const [date = entry, time = "00:00"] = entry.split("T");
    return `${icalDay(date)}T${time.replace(":", "")}00`;
  });
  return [`EXDATE;TZID=${zone ?? "UTC"}:${values.join(",")}`];
}

/** The properties a write sends. `recurrence` is the whole list; absent, Google leaves the event's own as it is. */
export type GoogleEventBody = Record<string, unknown> & { start?: GoogleEventTime; recurrence?: string[] };

/**
 * An Event's fields as the body of `events.insert` or `events.patch`. `zone` is the Event's zone, or its calendar's
 * when the Event has none. An empty field is sent as `null` or an empty list, so a patch clears what was removed; an
 * override carries no `recurrence`, since an instance has none of its own. With `base`, the event's fields as Google
 * has them, a property whose fields are as there is left out; the start, end and recurrence go together, but the
 * recurrence stays out while the event has no rule on either side, as any line it has at Google is then one the Events
 * model does not hold. `recurrence` has only the lines the fields give; `keptRecurrenceLines` has the others.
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
      const starts = fields.exceptionDates.map((entry) => {
        const [date = entry, time = fields.timeFrom ?? "00:00"] = entry.split("T");
        return allDay ? date : `${date}T${time}`;
      });
      lines.push(...excludedLines(starts, zone));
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
