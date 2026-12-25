// iCalendar objects of a CalDAV calendar to and from the sync's Event payload, with ical.js. A resource holds one UID:
// the series (or single Event) and the overrides of its occurrences. Writing back edits only the properties whose
// modelled value changed, so everything else in the resource (attendees, other alarms, X- properties, VTIMEZONE)
// stays as the server sent it, but for the extra dates a changed schedule would bring back
// (`removeCancelledExtraDates`). A new override has all of that from the series, but none of its display alarms when the
// series has an alert and the day has none.
import ICAL from "ical.js";
import { DateTime, IANAZone } from "luxon";
import { ruleText } from "../../../icalRecurrenceRuleText.js";
import {
  CalendarSyncWriteUnsupportedError,
  type RemoteEvent,
  type RemoteEventFields,
  type RemoteParticipant,
} from "../../adapter.js";
import { furtherRuleExclusions } from "../furtherRuleExclusions.js";

const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);
const PRODUCT_ID = "-//Alldots//Calendar sync//EN";
/** The sync payload's bounds (`calendarSyncApply.ts`); an Event over them is left out rather than failing the pass. */
const MAX_TEXT_LENGTH = 100_000;
const MAX_ID_LENGTH = 2048;
const MAX_PARTICIPANTS = 500;
const MAX_EXCEPTION_DATES = 1000;
/**
 * The years around the Event's year whose offset changes a generated VTIMEZONE is derived from. A yearly change on a
 * weekday falls on each of the seven days it can take within any twelve years, which is what pins its rule down.
 */
const VTIMEZONE_YEARS_BEFORE = 1;
const VTIMEZONE_YEARS_AFTER = 11;
const RRULE_WEEKDAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;

/** A floating time is wall clock in the tenant's zone (`null`); a zone ical.js can only convert reads as `UTC`. */
type SeriesZone = string | null;

/** One calendar object resource as the sync reads it. */
export interface ParsedResource {
  uid: string;
  href: string;
  /** The series or single Event first, then the overrides; empty when the series, or all there is, is cancelled. */
  events: RemoteEvent[];
  /** A series, or overrides of one: a change to it can drop an override the sync cannot name. */
  recurring: boolean;
}

/** The remote id of an override: the series' UID and the occurrence it replaces, which no plain UID can equal. */
export function overrideRemoteId(uid: string, recurrenceId: string): string {
  return JSON.stringify([uid, recurrenceId]);
}

/** `[uid, recurrenceId]` of an override's remote id, `null` for the remote id of a series or single Event. */
export function parseOverrideRemoteId(remoteId: string): [string, string] | null {
  if (!remoteId.startsWith("[")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(remoteId);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length !== 2) return null;
  const uid: unknown = parsed[0];
  const recurrenceId: unknown = parsed[1];
  return typeof uid === "string" && typeof recurrenceId === "string" ? [uid, recurrenceId] : null;
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

function isoDate(time: ICAL.Time): string {
  return `${pad(time.year, 4)}-${pad(time.month)}-${pad(time.day)}`;
}

function hasText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** `Europe/Prague`, also inside a vendor prefix such as `/mozilla.org/20050126_1/Europe/Prague`; else `null`. */
function ianaZoneOf(tzid: string): string | null {
  if (IANAZone.isValidZone(tzid) && tzid.includes("/")) return tzid;
  if (tzid === "UTC" || tzid === "Etc/UTC") return "UTC";
  const tail = /([A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){1,2})$/.exec(tzid)?.[1];
  return tail !== undefined && IANAZone.isValidZone(tail) ? tail : null;
}

type OwnZone = { kind: "named"; zone: string } | { kind: "converted"; time: ICAL.Time } | { kind: "floating" };

/** How a value of `property` is anchored: a named zone, a VTIMEZONE only ical.js can apply, or none. */
function ownZone(time: ICAL.Time, property: ICAL.Property): OwnZone {
  if (time.zone === ICAL.Timezone.utcTimezone) return { kind: "named", zone: "UTC" };
  const tzid: unknown = property.getParameter("tzid");
  if (hasText(tzid)) {
    const named = ianaZoneOf(tzid);
    if (named !== null) return { kind: "named", zone: named };
    if (time.zone !== ICAL.Timezone.localTimezone) return { kind: "converted", time };
  }
  return { kind: "floating" };
}

function wallOf(time: ICAL.Time, zone: string): DateTime {
  return DateTime.fromObject(
    { year: time.year, month: time.month, day: time.day, hour: time.hour, minute: time.minute },
    { zone },
  );
}

/** The value as luxon time in `target` (`null`: floating, represented in UTC). */
function inZone(time: ICAL.Time, property: ICAL.Property, target: SeriesZone): DateTime {
  const own = ownZone(time, property);
  const representation = target ?? "UTC";
  if (own.kind === "floating") return wallOf(time, representation);
  if (own.kind === "named") return wallOf(time, own.zone).setZone(representation);
  return DateTime.fromSeconds(own.time.toUnixTime(), { zone: "UTC" }).setZone(representation);
}

function seriesZoneOf(start: ICAL.Time, property: ICAL.Property): SeriesZone {
  if (start.isDate) return null;
  const own = ownZone(start, property);
  if (own.kind === "named") return own.zone;
  return own.kind === "converted" ? "UTC" : null;
}

function localStartText(value: DateTime): string {
  return value.toFormat("yyyy-MM-dd'T'HH:mm");
}

/** An `EXDATE` or `RECURRENCE-ID` value as a local start in the series' zone. */
function occurrenceStart(time: ICAL.Time, property: ICAL.Property, zone: SeriesZone): string {
  return time.isDate ? isoDate(time) : localStartText(inZone(time, property, zone));
}

function firstTime(component: ICAL.Component, name: string): { time: ICAL.Time; property: ICAL.Property } | null {
  const property = component.getFirstProperty(name);
  if (property === null) return null;
  // ical.js hydrates on access and throws a plain Error for an unreadable value.
  const value: unknown = property.getFirstValue();
  return value instanceof ICAL.Time ? { time: value, property } : null;
}

function textOf(component: ICAL.Component, name: string): string | null {
  const value: unknown = component.getFirstPropertyValue(name);
  return hasText(value) ? value : null;
}

type Times = Pick<RemoteEventFields, "date" | "endDate" | "timeFrom" | "timeTo" | "timeZone">;

function readTimes(component: ICAL.Component, zone: SeriesZone): Times | null {
  const start = firstTime(component, "dtstart");
  if (start === null) return null;
  const end = firstTime(component, "dtend");
  const durationValue: unknown = component.getFirstPropertyValue("duration");
  const duration = durationValue instanceof ICAL.Duration ? durationValue : null;
  if (start.time.isDate) {
    const first = DateTime.fromISO(isoDate(start.time), { zone: "UTC" });
    let exclusiveEnd = first.plus({ days: 1 });
    if (end !== null) exclusiveEnd = DateTime.fromISO(isoDate(end.time), { zone: "UTC" });
    else if (duration !== null) exclusiveEnd = first.plus({ seconds: duration.toSeconds() }).startOf("day");
    const last = exclusiveEnd.minus({ days: 1 });
    const date = isoDate(start.time);
    const lastDay = last.toISODate() ?? date;
    return { date, endDate: lastDay > date ? lastDay : null, timeFrom: null, timeTo: null, timeZone: null };
  }
  const from = inZone(start.time, start.property, zone);
  let to = from;
  if (end !== null) to = inZone(end.time, end.property, zone);
  else if (duration !== null) to = from.plus({ seconds: duration.toSeconds() });
  const date = from.toISODate();
  if (date === null) return null;
  const times: Times = { date, endDate: null, timeFrom: from.toFormat("HH:mm"), timeTo: null, timeZone: zone };
  if (to <= from) return times;
  const endDay = to.toISODate();
  const endTime = to.toFormat("HH:mm");
  if (endDay === date) return { ...times, timeTo: endTime };
  if (endTime === "00:00" && endDay === from.plus({ days: 1 }).toISODate()) return { ...times, timeTo: "24:00" };
  return { ...times, endDate: endDay, timeTo: endTime };
}

/** The starts the component's `EXDATE`s name, as local starts in `zone`. */
function exdateStarts(component: ICAL.Component, zone: SeriesZone): Set<string> {
  const excluded = new Set<string>();
  for (const property of component.getAllProperties("exdate")) {
    for (const value of property.getValues()) {
      if (value instanceof ICAL.Time) excluded.add(occurrenceStart(value, property, zone));
    }
  }
  return excluded;
}

/** Whether the VEVENT stays in its resource as cancelled, so that the calendar has no such Event. */
function isCancelled(component: ICAL.Component): boolean {
  return textOf(component, "status")?.trim().toUpperCase() === "CANCELLED";
}

/** The start an override replaces, as a local start in `zone`. */
function replacedStart(override: ICAL.Component, zone: SeriesZone): string | null {
  const value = firstTime(override, "recurrence-id");
  return value === null ? null : occurrenceStart(value.time, value.property, zone);
}

/** The starts a series leaves out: its `EXDATE`s and the occurrences whose override is cancelled. */
function readExceptionDates(series: ICAL.Component, parts: ResourceParts): string[] | null {
  const excluded = exdateStarts(series, parts.zone);
  for (const override of parts.cancelledOverrides) {
    const start = replacedStart(override, parts.zone);
    if (start !== null) excluded.add(start);
  }
  return excluded.size === 0 ? null : [...excluded].sort();
}

function isDisplayAlarm(alarm: ICAL.Component): boolean {
  const action: unknown = alarm.getFirstPropertyValue("action");
  return typeof action === "string" && action.toUpperCase() === "DISPLAY";
}

/** Minutes before the start of the first display alarm; `null` for none, an absolute or an end-related trigger. */
function readAlertMinutes(component: ICAL.Component): number | null {
  const alarm = component.getAllSubcomponents("valarm").find(isDisplayAlarm);
  const trigger = alarm?.getFirstProperty("trigger");
  if (trigger === undefined || trigger === null) return null;
  const related: unknown = trigger.getParameter("related");
  const value: unknown = trigger.getFirstValue();
  if (!(value instanceof ICAL.Duration) || (typeof related === "string" && related.toUpperCase() === "END")) {
    return null;
  }
  const seconds = value.toSeconds();
  return seconds <= 0 && seconds % 60 === 0 ? Math.abs(seconds) / 60 : null;
}

function parameterText(property: ICAL.Property, name: string): string | null {
  const value: unknown = property.getParameter(name);
  return hasText(value) ? value : null;
}

const MAILTO = /^mailto:/i;

/**
 * The participant's address: a `mailto:` value without its scheme; for any other value (iCloud writes a principal
 * path such as `/aMTUz…/principal/`) the `EMAIL` parameter (RFC 7986), else `null`.
 */
function participantAddress(property: ICAL.Property): string | null {
  const value: unknown = property.getFirstValue();
  if (hasText(value) && MAILTO.test(value)) return value.replace(MAILTO, "");
  return parameterText(property, "email");
}

function participant(property: ICAL.Property, withRole: boolean): RemoteParticipant {
  return {
    email: participantAddress(property),
    name: parameterText(property, "cn"),
    role: withRole ? parameterText(property, "role") : null,
    status: withRole ? parameterText(property, "partstat") : null,
  };
}

/** A participant is kept in the snapshot only; one with a value over the payload bound is left out of it. */
function storable(participant: RemoteParticipant): boolean {
  const values = [participant.email, participant.name, participant.role, participant.status];
  return values.every((value) => value === null || value.length <= MAX_ID_LENGTH);
}

function withinBounds(fields: RemoteEventFields): boolean {
  const texts = [fields.name, fields.place, fields.description, fields.url, fields.recurrenceRule];
  return (
    texts.every((text) => text === null || text.length <= MAX_TEXT_LENGTH) &&
    (fields.exceptionDates?.length ?? 0) <= MAX_EXCEPTION_DATES
  );
}

function readFields(component: ICAL.Component, parts: ResourceParts): RemoteEventFields | null {
  const times = readTimes(component, parts.zone);
  if (times === null) return null;
  const recurrenceId = replacedStart(component, parts.zone);
  const rule = component.getFirstProperty("rrule");
  const fields: RemoteEventFields = {
    name: textOf(component, "summary"),
    ...times,
    recurrenceRule: recurrenceId === null && rule !== null ? ruleText(rule) : null,
    exceptionDates: recurrenceId === null ? readExceptionDates(component, parts) : null,
    recurrenceId,
    place: textOf(component, "location"),
    description: textOf(component, "description"),
    url: textOf(component, "url"),
    alertMinutes: readAlertMinutes(component),
  };
  return withinBounds(fields) ? fields : null;
}

function parseRoot(text: string): ICAL.Component | null {
  try {
    const jcal: unknown = ICAL.parse(text.startsWith(BYTE_ORDER_MARK) ? text.slice(1) : text);
    if (!Array.isArray(jcal) || jcal[0] !== "vcalendar") return null;
    return new ICAL.Component(jcal);
  } catch {
    // ical.js reports any unreadable text with a plain Error; the caller counts the resource as unreadable.
    return null;
  }
}

interface ResourceParts {
  root: ICAL.Component;
  uid: string;
  master: ICAL.Component | null;
  /** The overrides that are Events; a cancelled one only takes its occurrence out of the series. */
  overrides: ICAL.Component[];
  cancelledOverrides: ICAL.Component[];
  zone: SeriesZone;
}

function resourceParts(root: ICAL.Component): ResourceParts | null {
  const events = root.getAllSubcomponents("vevent");
  const uid = events.map((event) => textOf(event, "uid")).find((value) => value !== null);
  if (uid === undefined || uid.length > MAX_ID_LENGTH) return null;
  const sameUid = events.filter((event) => textOf(event, "uid") === uid);
  const master = sameUid.find((event) => !event.hasProperty("recurrence-id")) ?? null;
  const overrides = sameUid.filter((event) => event.hasProperty("recurrence-id"));
  const anchor = master ?? overrides[0];
  const start = anchor === undefined ? null : firstTime(anchor, "dtstart");
  const zone = start === null ? null : seriesZoneOf(start.time, start.property);
  return {
    root,
    uid,
    master,
    overrides: overrides.filter((override) => !isCancelled(override)),
    cancelledOverrides: overrides.filter(isCancelled),
    zone,
  };
}

/** The VEVENTs that are Events of the calendar, the series or single Event first; none when it is cancelled. */
function liveComponents(parts: ResourceParts): ICAL.Component[] {
  if (parts.master === null) return parts.overrides;
  return isCancelled(parts.master) ? [] : [parts.master, ...parts.overrides];
}

function remoteEvent(
  component: ICAL.Component,
  parts: ResourceParts,
  address: { href: string; etag: string | null },
): RemoteEvent | null {
  const fields = readFields(component, parts);
  if (fields === null) return null;
  const organizerProperty = component.getFirstProperty("organizer");
  const organizer = organizerProperty === null ? null : participant(organizerProperty, false);
  return {
    remoteId: fields.recurrenceId === null ? parts.uid : overrideRemoteId(parts.uid, fields.recurrenceId),
    href: address.href,
    etag: address.etag,
    seriesRemoteId: fields.recurrenceId === null ? null : parts.uid,
    fields,
    organizer: organizer !== null && storable(organizer) ? organizer : null,
    attendees: component
      .getAllProperties("attendee")
      .map((attendee) => participant(attendee, true))
      .filter(storable)
      .slice(0, MAX_PARTICIPANTS),
    icalUid: parts.uid,
    sequence: sequenceOf(component),
  };
}

/** `SEQUENCE`, when it is a non-negative integer. */
function sequenceOf(component: ICAL.Component): number | null {
  const value: unknown = component.getFirstPropertyValue("sequence");
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * The VEVENTs of one resource; `null` when the text is no iCalendar object, has no VEVENT with a UID, or any of them
 * cannot be read (a resource is synced whole or not at all). A resource without a VEVENT (a task) is `null` too. A
 * cancelled series or single Event is none of the calendar's, and neither are its overrides: it reads as no `events`.
 */
export function parseCalendarResource(
  text: string,
  address: { href: string; etag: string | null },
): ParsedResource | null {
  const root = parseRoot(text);
  if (root === null) return null;
  try {
    const parts = resourceParts(root);
    if (parts === null) return null;
    const events: RemoteEvent[] = [];
    for (const component of liveComponents(parts)) {
      const event = remoteEvent(component, parts, address);
      if (event === null) return null;
      events.push(event);
    }
    const recurring =
      parts.overrides.length > 0 ||
      parts.cancelledOverrides.length > 0 ||
      (parts.master?.hasProperty("rrule") ?? false);
    return { uid: parts.uid, href: address.href, events, recurring };
  } catch {
    // ical.js hydrates values on access and throws a plain Error for one it cannot read.
    return null;
  }
}

/** Whether the text is an iCalendar object without any VEVENT (a task, a journal). */
export function holdsNoEvent(text: string): boolean {
  const root = parseRoot(text);
  return root !== null && root.getFirstSubcomponent("vevent") === null;
}

// ---------------------------------------------------------------------------------------------------------------
// Writing

function timeValue(date: string, time: string | null): ICAL.Time {
  const [year, month, day] = date.split("-").map(Number);
  if (time === null) return ICAL.Time.fromData({ year, month, day, isDate: true });
  const [hour, minute] = time.split(":").map(Number);
  return ICAL.Time.fromData({ year, month, day, hour, minute, second: 0, isDate: false });
}

/** `24:00` is the next day's midnight. */
function wallValue(date: string, time: string): ICAL.Time {
  if (time !== "24:00") return timeValue(date, time);
  const next = DateTime.fromISO(date, { zone: "UTC" }).plus({ days: 1 }).toISODate() ?? date;
  return timeValue(next, "00:00");
}

function dayAfter(date: string): string {
  return DateTime.fromISO(date, { zone: "UTC" }).plus({ days: 1 }).toISODate() ?? date;
}

/** A property holding `values`, all dates or all date-times in `zone` (`UTC` as `Z`, `null` floating). */
function timeProperty(name: string, values: ICAL.Time[], zone: SeriesZone): ICAL.Property {
  const property = new ICAL.Property(name);
  const isDate = values.every((value) => value.isDate);
  if (isDate) property.resetType("date");
  for (const value of values) {
    if (zone === "UTC" && !value.isDate) value.zone = ICAL.Timezone.utcTimezone;
  }
  if (values.length === 1 && values[0] !== undefined) property.setValue(values[0]);
  else property.setValues(values);
  if (!isDate && zone !== null && zone !== "UTC") property.setParameter("tzid", zone);
  return property;
}

function localStartValue(start: string): ICAL.Time {
  const [date = start, time = null] = start.split("T");
  return timeValue(date, time);
}

function setText(component: ICAL.Component, name: string, value: string | null): void {
  component.removeAllProperties(name);
  if (value !== null) component.addPropertyWithValue(name, value);
}

function utcOffset(minutes: number): ICAL.UtcOffset {
  return ICAL.UtcOffset.fromSeconds(minutes * 60);
}

/** One change of the zone's offset; `local` is its wall time in the offset before it, held in UTC fields. */
interface OffsetChange {
  kind: "standard" | "daylight";
  from: number;
  to: number;
  local: DateTime;
}

/** The zone's offset changes from 1 January of `firstYear` to the end of `lastYear`, to the minute. */
function offsetChanges(zone: string, firstYear: number, lastYear: number): OffsetChange[] {
  const changes: OffsetChange[] = [];
  let cursor = DateTime.fromObject({ year: firstYear, month: 1, day: 1 }, { zone });
  const end = DateTime.fromObject({ year: lastYear + 1, month: 1, day: 1 }, { zone });
  while (cursor < end) {
    const next = cursor.plus({ days: 7 });
    if (next.offset !== cursor.offset) {
      let low = cursor.toMillis();
      let high = next.toMillis();
      while (high - low > 60_000) {
        const middle = low + Math.floor((high - low) / 120_000) * 60_000;
        if (DateTime.fromMillis(middle, { zone }).offset === cursor.offset) low = middle;
        else high = middle;
      }
      const after = DateTime.fromMillis(high, { zone });
      if (after < end) {
        changes.push({
          kind: after.isInDST ? "daylight" : "standard",
          from: cursor.offset,
          to: next.offset,
          local: DateTime.fromMillis(high + cursor.offset * 60_000, { zone: "UTC" }),
        });
      }
    }
    cursor = next;
  }
  return changes;
}

/** What makes changes of one direction the same yearly rule, but for the day of the month. */
function ruleKey(change: OffsetChange): string {
  const { kind, from, to, local } = change;
  return [kind, from, to, local.month, local.weekday, local.hour, local.minute].join("|");
}

/** Which day of the month a change falls on: the nth or last weekday, or the first weekday on or after `day`. */
type DayRule = { kind: "nth"; nth: number } | { kind: "last" } | { kind: "onOrAfter"; day: number };

/**
 * The rule of changes on one weekday of one month: the first such weekday on or after day N, where N is known only
 * once the changes fell on all seven days from N on. `null` before that.
 */
function dayRuleOf(changes: readonly OffsetChange[]): DayRule | null {
  const days = changes.map((change) => change.local.day);
  const first = Math.min(...days);
  if (Math.max(...days) - first !== 6) return null;
  if (first % 7 === 1 && first <= 22) return { kind: "nth", nth: (first + 6) / 7 };
  const monthLengths = new Set(changes.map((change) => change.local.daysInMonth));
  if (monthLengths.size === 1 && first === (changes[0]?.local.daysInMonth ?? 0) - 6) return { kind: "last" };
  return { kind: "onOrAfter", day: first };
}

function recurrenceOf(change: OffsetChange, rule: DayRule): ICAL.Recur {
  const weekday = RRULE_WEEKDAYS[change.local.weekday - 1] ?? "SU";
  const days =
    rule.kind === "nth"
      ? `BYDAY=${rule.nth}${weekday}`
      : rule.kind === "last"
        ? `BYDAY=-1${weekday}`
        : `BYDAY=${weekday};BYMONTHDAY=${Array.from({ length: 7 }, (_, index) => rule.day + index).join(",")}`;
  return ICAL.Recur.fromString(`FREQ=YEARLY;BYMONTH=${change.local.month};${days}`);
}

/**
 * The yearly rule the zone follows at the end of `changes`: the longest tail in which each direction repeats one
 * rule every year and reaches `lastYear`, with the day of each direction pinned down. `null` without one.
 */
function yearlyRule(
  changes: readonly OffsetChange[],
  lastYear: number,
): { start: number; rules: { first: OffsetChange; day: DayRule }[] } | null {
  let start = changes.length;
  const keys = new Map<OffsetChange["kind"], string>();
  while (start > 0) {
    const change = changes[start - 1];
    const later = changes[start];
    if (change === undefined) break;
    const key = keys.get(change.kind) ?? ruleKey(change);
    const alternates = later === undefined || (later.kind !== change.kind && later.from === change.to);
    const yearly = later === undefined || later.local.year - change.local.year <= 1;
    if (key !== ruleKey(change) || !alternates || !yearly) break;
    keys.set(change.kind, key);
    start -= 1;
  }
  const tail = changes.slice(start);
  if (keys.size !== 2 || tail[tail.length - 1]?.local.year !== lastYear) return null;
  const rules: { first: OffsetChange; day: DayRule }[] = [];
  for (const kind of keys.keys()) {
    const ofKind = tail.filter((change) => change.kind === kind);
    const day = dayRuleOf(ofKind);
    const [first] = ofKind;
    const years = ofKind.map((change) => change.local.year);
    const everyYear = years.every((year, index) => index === 0 || year === (years[index - 1] ?? year) + 1);
    if (first === undefined || day === null || !everyYear) return null;
    rules.push({ first, day });
  }
  rules.sort((a, b) => a.first.local.toMillis() - b.first.local.toMillis());
  return { start, rules };
}

function localTime(value: DateTime): ICAL.Time {
  return ICAL.Time.fromData({
    year: value.year,
    month: value.month,
    day: value.day,
    hour: value.hour,
    minute: value.minute,
    second: 0,
    isDate: false,
  });
}

function observance(kind: OffsetChange["kind"], from: number, to: number, start: DateTime): ICAL.Component {
  const component = new ICAL.Component(kind);
  component.addPropertyWithValue("dtstart", localTime(start));
  component.addPropertyWithValue("tzoffsetfrom", utcOffset(from));
  component.addPropertyWithValue("tzoffsetto", utcOffset(to));
  return component;
}

/**
 * A VTIMEZONE for an IANA zone, from luxon's rules for one year before to eleven years after `year`: the offset on
 * 1 January of the first year, then the zone's changes. The yearly rule the zone follows at the end of that window is
 * one STANDARD and one DAYLIGHT observance with an RRULE, valid as long as the rule is; changes before it (a rule
 * changed in the window) are RDATEs. Without such a rule every change in the window is an RDATE, grouped into one
 * observance per offset pair, and the last offset holds after it.
 */
export function generateVtimezone(zone: string, year: number): ICAL.Component {
  const vtimezone = new ICAL.Component("vtimezone");
  vtimezone.addPropertyWithValue("tzid", zone);
  const firstYear = year - VTIMEZONE_YEARS_BEFORE;
  const lastYear = year + VTIMEZONE_YEARS_AFTER;
  const changes = offsetChanges(zone, firstYear, lastYear);
  // The offset the window starts in: a reader knows no offset before the first onset it is given.
  const start = DateTime.fromObject({ year: firstYear, month: 1, day: 1 }, { zone });
  vtimezone.addSubcomponent(observance(start.isInDST ? "daylight" : "standard", start.offset, start.offset, start));
  const rule = yearlyRule(changes, lastYear);
  const listed = changes.slice(0, rule?.start ?? changes.length);
  const groups = new Map<string, OffsetChange[]>();
  for (const change of listed) {
    const key = `${change.kind}|${change.from}|${change.to}`;
    groups.set(key, [...(groups.get(key) ?? []), change]);
  }
  for (const group of groups.values()) {
    const [first] = group;
    if (first === undefined) continue;
    const component = observance(first.kind, first.from, first.to, first.local);
    // One RDATE per onset, the first one included: ical.js reads only the first value of an RDATE, and with RDATEs
    // present it takes the onsets from them alone.
    for (const change of group) component.addPropertyWithValue("rdate", localTime(change.local));
    vtimezone.addSubcomponent(component);
  }
  for (const { first, day } of rule?.rules ?? []) {
    const component = observance(first.kind, first.from, first.to, first.local);
    component.addPropertyWithValue("rrule", recurrenceOf(first, day));
    vtimezone.addSubcomponent(component);
  }
  return vtimezone;
}

function ensureVtimezone(root: ICAL.Component, zone: SeriesZone, year: number): void {
  if (zone === null || zone === "UTC") return;
  const known = root
    .getAllSubcomponents("vtimezone")
    .some((vtimezone) => vtimezone.getFirstPropertyValue("tzid") === zone);
  if (!known) root.addSubcomponent(generateVtimezone(zone, year));
}

function writeTimes(component: ICAL.Component, fields: RemoteEventFields): void {
  component.removeAllProperties("dtstart");
  component.removeAllProperties("dtend");
  component.removeAllProperties("duration");
  if (fields.timeFrom === null) {
    component.addProperty(timeProperty("dtstart", [timeValue(fields.date, null)], null));
    component.addProperty(timeProperty("dtend", [timeValue(dayAfter(fields.endDate ?? fields.date), null)], null));
    return;
  }
  component.addProperty(timeProperty("dtstart", [timeValue(fields.date, fields.timeFrom)], fields.timeZone));
  if (fields.timeTo !== null) {
    const end = wallValue(fields.endDate ?? fields.date, fields.timeTo);
    component.addProperty(timeProperty("dtend", [end], fields.timeZone));
  }
}

/** The zone of the occurrence starts of an Event with `fields`. */
function startsZone(fields: RemoteEventFields): SeriesZone {
  return fields.timeFrom === null ? null : fields.timeZone;
}

/** Replaces the first rule in its place, as it is the one a pass reads, and keeps any other; `null` removes them all. */
function writeRule(component: ICAL.Component, rule: string | null): void {
  if (rule === null) {
    component.removeAllProperties("rrule");
    return;
  }
  const value = ICAL.Recur.fromString(rule);
  const first = component.getFirstProperty("rrule");
  if (first === null) component.addPropertyWithValue("rrule", value);
  else first.setValue(value);
}

/**
 * What tells one start from another: the day, or the instant whatever zone it is written in. A floating time is wall
 * clock in `zone`; without one it has no instant and is only the same as another floating one.
 */
function startKey(time: ICAL.Time, property: ICAL.Property, zone: SeriesZone): string {
  if (time.isDate) return isoDate(time);
  const own = ownZone(time, property);
  if (own.kind === "converted") return String(own.time.toUnixTime() * 1000);
  const source = own.kind === "named" ? own.zone : zone;
  if (source === null) {
    const start = localStartText(wallOf(time, "UTC"));
    return time.second === 0 ? start : `${start}:${time.second}`;
  }
  return instantKey(wallOf(time, source).plus({ seconds: time.second }));
}

/** A wall clock time that a clock change repeats is the first of the two (RFC 5545). */
function instantKey(start: DateTime): string {
  return String((start.getPossibleOffsets()[0] ?? start).toMillis());
}

/** The starts (`startKey`) that the properties `name` of the components hold. */
function startKeys(components: readonly ICAL.Component[], name: string, zone: SeriesZone): Set<string> {
  const keys = new Set<string>();
  for (const property of components.flatMap((component) => component.getAllProperties(name))) {
    for (const value of property.getValues()) {
      if (value instanceof ICAL.Time) keys.add(startKey(value, property, zone));
    }
  }
  return keys;
}

/**
 * Removes the extra dates (`RDATE`) that the resource excludes and the `fields` about to be written do not, as when the
 * series starts at another time and its exclusions with it: they would be back. One with a live override stays.
 */
function removeCancelledExtraDates(series: ICAL.Component, parts: ResourceParts, fields: RemoteEventFields): void {
  const excluded = new Set([
    ...startKeys([series], "exdate", parts.zone),
    ...startKeys(parts.cancelledOverrides, "recurrence-id", parts.zone),
  ]);
  const overridden = startKeys(parts.overrides, "recurrence-id", parts.zone);
  const zone = startsZone(fields);
  const stillExcluded = new Set(
    (fields.exceptionDates ?? []).map((start) =>
      zone === null || !start.includes("T") ? start : instantKey(DateTime.fromISO(start, { zone })),
    ),
  );
  for (const property of series.getAllProperties("rdate")) {
    const values = property.getValues();
    const kept = values.filter((value) => {
      const start: unknown = value instanceof ICAL.Period ? value.start : value;
      if (!(start instanceof ICAL.Time)) return true;
      const key = startKey(start, property, parts.zone);
      return !excluded.has(key) || overridden.has(key) || stillExcluded.has(startKey(start, property, zone));
    });
    if (kept.length === 0) series.removeProperty(property);
    else if (kept.length < values.length) property.setValues(kept);
  }
}

function rdateStarts(series: ICAL.Component, zone: SeriesZone): Set<string> {
  const starts = new Set<string>();
  for (const property of series.getAllProperties("rdate")) {
    for (const value of property.getValues()) {
      const start: unknown = value instanceof ICAL.Period ? value.start : value;
      if (start instanceof ICAL.Time) starts.add(occurrenceStart(start, property, zone));
    }
  }
  return starts;
}

/** The starts that `fields` do not name and the series keeps excluded for a further rule (`furtherRuleExclusions`). */
function keptExclusions(
  parts: ResourceParts,
  series: ICAL.Component,
  current: RemoteEventFields | null,
  fields: RemoteEventFields,
): string[] {
  if (current === null) return [];
  const zone = startsZone(current);
  const cancelled = parts.cancelledOverrides.flatMap((override) => replacedStart(override, zone) ?? []);
  return furtherRuleExclusions(
    { rule: fields.recurrenceRule, date: fields.date, timeFrom: fields.timeFrom, zone: startsZone(fields) },
    {
      timeFrom: current.timeFrom,
      excluded: [...exdateStarts(series, zone), ...cancelled],
      extraDates: rdateStarts(series, zone),
      hasFurtherRule: series.getAllProperties("rrule").length > 1,
    },
    fields.exceptionDates ?? [],
  );
}

/**
 * `cancelledByOverride`: the exception dates that need no `EXDATE`, as a cancelled override stands for them. `kept`:
 * the starts that stay excluded besides the exception dates.
 */
function writeRecurrence(
  component: ICAL.Component,
  fields: RemoteEventFields,
  cancelledByOverride: ReadonlySet<string> = new Set(),
  kept: readonly string[] = [],
): void {
  component.removeAllProperties("exdate");
  component.removeAllProperties("recurrence-id");
  const zone = startsZone(fields);
  writeRule(component, fields.recurrenceRule);
  const excluded = [...(fields.exceptionDates ?? []).filter((start) => !cancelledByOverride.has(start)), ...kept];
  if (excluded.length > 0) {
    component.addProperty(timeProperty("exdate", excluded.map(localStartValue), zone));
  }
  if (fields.recurrenceId !== null) {
    component.addProperty(timeProperty("recurrence-id", [localStartValue(fields.recurrenceId)], zone));
  }
}

function writeAlert(component: ICAL.Component, minutes: number | null): void {
  const alarm = component.getAllSubcomponents("valarm").find(isDisplayAlarm);
  if (minutes === null) {
    if (alarm !== undefined) component.removeSubcomponent(alarm);
    return;
  }
  const trigger = ICAL.Duration.fromSeconds(-minutes * 60);
  if (alarm !== undefined) {
    alarm.removeAllProperties("trigger");
    alarm.addPropertyWithValue("trigger", trigger);
    return;
  }
  const created = new ICAL.Component("valarm");
  created.addPropertyWithValue("action", "DISPLAY");
  // RFC 5545 requires a DESCRIPTION on a display alarm; the Event's own name is the only text it has.
  created.addPropertyWithValue("description", textOf(component, "summary") ?? "");
  created.addPropertyWithValue("trigger", trigger);
  component.addSubcomponent(created);
}

const TIME_KEYS = ["date", "endDate", "timeFrom", "timeTo", "timeZone"] as const;
const RECURRENCE_KEYS = ["recurrenceRule", "exceptionDates", "recurrenceId"] as const;

function differs(
  current: RemoteEventFields | null,
  fields: RemoteEventFields,
  keys: readonly (keyof RemoteEventFields)[],
): boolean {
  return current === null || keys.some((key) => JSON.stringify(current[key]) !== JSON.stringify(fields[key]));
}

/**
 * Settles the series' cancelled overrides with the `fields` about to be written onto it. One whose start the exception
 * dates name stays as it is, and its start is returned unless the series has an `EXDATE` for it as well. Any other is
 * removed: its occurrence is back, or the series starts at another time, where an `EXDATE` takes its place.
 */
function settleCancelledOverrides(
  parts: ResourceParts,
  series: ICAL.Component,
  fields: RemoteEventFields,
): ReadonlySet<string> {
  const zone = startsZone(fields);
  const excluded = new Set(fields.exceptionDates ?? []);
  const exdates = exdateStarts(series, zone);
  const cancelledByOverride = new Set<string>();
  for (const override of parts.cancelledOverrides) {
    const start = replacedStart(override, zone);
    if (start === null || !excluded.has(start)) parts.root.removeSubcomponent(override);
    else if (!exdates.has(start)) cancelledByOverride.add(start);
  }
  return cancelledByOverride;
}

/** Rewrites the properties of the fields that differ from what `component` holds now. */
function writeFields(root: ICAL.Component, component: ICAL.Component, fields: RemoteEventFields): void {
  const parts = resourceParts(root);
  const current = parts === null ? null : readFields(component, parts);
  const changed = (keys: readonly (keyof RemoteEventFields)[]): boolean => differs(current, fields, keys);
  const timesChanged = changed(TIME_KEYS);
  if (changed(["name"])) setText(component, "summary", fields.name);
  if (changed(["place"])) setText(component, "location", fields.place);
  if (changed(["description"])) setText(component, "description", fields.description);
  if (changed(["url"])) setText(component, "url", fields.url);
  if (timesChanged) writeTimes(component, fields);
  // The zone of the occurrence starts follows the Event's times.
  if (timesChanged || changed(RECURRENCE_KEYS)) {
    const isSeries = parts !== null && parts.master === component;
    if (isSeries) {
      const kept = keptExclusions(parts, component, current, fields);
      removeCancelledExtraDates(component, parts, fields);
      writeRecurrence(component, fields, settleCancelledOverrides(parts, component, fields), kept);
    } else writeRecurrence(component, fields);
  }
  if (changed(["alertMinutes"])) writeAlert(component, fields.alertMinutes);
  if (fields.timeFrom !== null) ensureVtimezone(root, fields.timeZone, Number(fields.date.slice(0, 4)));
  component.updatePropertyWithValue("dtstamp", ICAL.Time.now().convertToZone(ICAL.Timezone.utcTimezone));
}

/** A new resource holding one Event. */
export function serializeNewResource(uid: string, fields: RemoteEventFields): string {
  const root = new ICAL.Component("vcalendar");
  root.addPropertyWithValue("version", "2.0");
  root.addPropertyWithValue("prodid", PRODUCT_ID);
  const event = new ICAL.Component("vevent");
  event.addPropertyWithValue("uid", uid);
  root.addSubcomponent(event);
  writeFields(root, event, fields);
  return root.toString();
}

/** The resource could not be read as one Event series; the caller treats it as changed under it. */
export class CalendarResourceUnreadableError extends Error {
  constructor(options?: { cause: unknown }) {
    super("The calendar resource is not a readable iCalendar Event", options);
    this.name = "CalendarResourceUnreadableError";
  }
}

/** Reads every value of `component` and its subcomponents once, which is when ical.js parses each. */
function readWhole(component: ICAL.Component): void {
  for (const property of component.getAllProperties()) property.getValues();
  for (const subcomponent of component.getAllSubcomponents()) readWhole(subcomponent);
}

/**
 * The resource as the server has it, read whole before anything is changed: a value ical.js cannot read (it throws a
 * plain Error on first access) makes the resource unreadable here, so the edit after this meets only values already
 * read. A failure while writing the new fields is the edit's own and stays as it is.
 */
function editableParts(text: string): ResourceParts {
  const root = parseRoot(text);
  if (root === null) throw new CalendarResourceUnreadableError();
  let parts: ResourceParts | null;
  try {
    readWhole(root);
    parts = resourceParts(root);
  } catch (error) {
    if (error instanceof Error) throw new CalendarResourceUnreadableError({ cause: error });
    throw error;
  }
  if (parts === null) throw new CalendarResourceUnreadableError();
  return parts;
}

function overrideFor(parts: ResourceParts, recurrenceId: string): ICAL.Component | undefined {
  return parts.overrides.find((override) => replacedStart(override, parts.zone) === recurrenceId);
}

/** The text of the override of the occurrence `recurrenceId`, `null` when the resource has none. */
export function overrideText(text: string, recurrenceId: string): string | null {
  return overrideFor(editableParts(text), recurrenceId)?.toString() ?? null;
}

/**
 * The resource with the series (`fields.recurrenceId` null) or the override of that occurrence set to `fields`; an
 * override the resource does not have yet is `kept`, the text `overrideText` once gave of it, or without that a copy of
 * the master (`addOverride`), also of an occurrence the series excludes, and what is written is no longer cancelled.
 * Returns the text and the remote id of the Event written.
 */
export function updateResource(
  text: string,
  fields: RemoteEventFields,
  kept: string | null = null,
): { text: string; remoteId: string } {
  const parts = editableParts(text);
  let component: ICAL.Component | undefined;
  if (fields.recurrenceId === null) {
    component = parts.master ?? undefined;
    if (component === undefined) throw new CalendarResourceUnreadableError();
  } else {
    const cancelled = parts.cancelledOverrides.find(
      (override) => replacedStart(override, parts.zone) === fields.recurrenceId,
    );
    component = overrideFor(parts, fields.recurrenceId);
    if (component === undefined && kept !== null) {
      if (cancelled !== undefined) parts.root.removeSubcomponent(cancelled);
      component = addKeptOverride(parts, kept, fields);
    }
    component ??= cancelled;
    if (component === undefined && parts.master !== null) {
      const series = readSeries(parts.master, parts);
      component = addOverride(parts, parts.master, series, fields.recurrenceId);
      // When the alert of the series goes, its other display alarms go too: the next one would be read as the day's.
      if (fields.alertMinutes === null && series.alertMinutes !== null) {
        for (const alarm of component.getAllSubcomponents("valarm").filter(isDisplayAlarm)) {
          component.removeSubcomponent(alarm);
        }
      }
    }
    if (component === undefined) {
      component = new ICAL.Component("vevent");
      component.addPropertyWithValue("uid", parts.uid);
      parts.root.addSubcomponent(component);
    }
  }
  if (isCancelled(component)) component.removeAllProperties("status");
  writeFields(parts.root, component, fields);
  return {
    text: parts.root.toString(),
    remoteId: fields.recurrenceId === null ? parts.uid : overrideRemoteId(parts.uid, fields.recurrenceId),
  };
}

function readSeries(master: ICAL.Component, parts: ResourceParts): RemoteEventFields {
  const series = readFields(master, parts);
  if (series === null) throw new CalendarResourceUnreadableError();
  return series;
}

/**
 * Adds an override of the occurrence `recurrenceId`: a copy of `master` without its rule, extra dates and exclusions,
 * starting at the occurrence and keeping the master's duration. An override replaces the series on its day, so what it
 * does not repeat (guests, alarms, properties the sync does not model) the day would lose. `series` are the master's
 * fields.
 */
function addOverride(
  parts: ResourceParts,
  master: ICAL.Component,
  series: RemoteEventFields,
  recurrenceId: string,
): ICAL.Component {
  const date = recurrenceId.slice(0, 10);
  const days = DateTime.fromISO(date, { zone: "UTC" }).diff(
    DateTime.fromISO(series.date, { zone: "UTC" }),
    "days",
  ).days;
  const endDate =
    series.endDate === null
      ? null
      : (DateTime.fromISO(series.endDate, { zone: "UTC" }).plus({ days }).toISODate() ?? series.endDate);
  const jcal: unknown = master.toJSON();
  if (!Array.isArray(jcal)) throw new CalendarResourceUnreadableError();
  const override = new ICAL.Component(structuredClone(jcal));
  override.removeAllProperties("rdate");
  const fields: RemoteEventFields = {
    ...series,
    date,
    endDate,
    timeFrom: series.timeFrom === null ? null : recurrenceId.slice(11),
    recurrenceRule: null,
    exceptionDates: null,
    recurrenceId,
  };
  writeTimes(override, fields);
  writeRecurrence(override, fields);
  parts.root.addSubcomponent(override);
  return override;
}

/**
 * Puts `kept`, the override of the occurrence as a resource once held it, back into the resource, with its UID, start,
 * end and recurrence id written anew from `fields`: it keeps everything else it had, also what the sync does not model.
 */
function addKeptOverride(parts: ResourceParts, kept: string, fields: RemoteEventFields): ICAL.Component {
  const jcal: unknown = ICAL.parse(kept);
  if (!Array.isArray(jcal) || jcal[0] !== "vevent") throw new CalendarResourceUnreadableError();
  const override = new ICAL.Component(jcal);
  override.updatePropertyWithValue("uid", parts.uid);
  override.removeAllProperties("status");
  writeTimes(override, fields);
  writeRecurrence(override, fields);
  parts.root.addSubcomponent(override);
  return override;
}

/**
 * The override of the occurrence `recurrenceId`, added when the resource has none (`addOverride`). An occurrence the
 * series leaves out (`readExceptionDates`) throws `CalendarSyncWriteUnsupportedError`.
 */
function occurrenceComponent(parts: ResourceParts, recurrenceId: string): ICAL.Component {
  const existing = overrideFor(parts, recurrenceId);
  if (existing !== undefined) return existing;
  const { master } = parts;
  if (master === null) throw new CalendarResourceUnreadableError();
  const series = readSeries(master, parts);
  if ((series.exceptionDates ?? []).includes(recurrenceId)) {
    throw new CalendarSyncWriteUnsupportedError("The CalDAV series excludes the occurrence");
  }
  return addOverride(parts, master, series, recurrenceId);
}

/**
 * The resource with the `PARTSTAT` of every `ATTENDEE` with one of `addresses` (lower-case) set to `partstat` and
 * their `RSVP` request dropped: in the series and each override not cancelled, or with `recurrenceId` only in that
 * occurrence's override (added from the master when missing, see `occurrenceComponent`); everything else stays as it
 * was. `null` when no attendee there has one of the addresses.
 */
export function setAttendeeParticipation(
  text: string,
  addresses: ReadonlySet<string>,
  partstat: "ACCEPTED" | "TENTATIVE" | "DECLINED",
  recurrenceId: string | null = null,
): string | null {
  const parts = editableParts(text);
  const components = recurrenceId !== null ? [occurrenceComponent(parts, recurrenceId)] : liveComponents(parts);
  let found = false;
  for (const component of components) {
    for (const attendee of component.getAllProperties("attendee")) {
      const email = participantAddress(attendee);
      if (email === null || !addresses.has(email.toLowerCase())) continue;
      attendee.setParameter("partstat", partstat);
      attendee.removeParameter("rsvp");
      found = true;
    }
  }
  return found ? parts.root.toString() : null;
}

/**
 * The resource with `add` invited and `remove` removed, in the occurrence `recurrenceId`'s override (added when
 * missing) or else in the master and every override not cancelled. An address already invited is not added again; a
 * component without `ORGANIZER` gets `organizer` before its first attendee. `null` when nothing changed.
 */
export function changeAttendeeList(
  text: string,
  change: {
    add: readonly { email: string; name: string | null }[];
    remove: readonly string[];
    organizer: string;
    recurrenceId: string | null;
  },
): string | null {
  const parts = editableParts(text);
  const components =
    change.recurrenceId !== null ? [occurrenceComponent(parts, change.recurrenceId)] : liveComponents(parts);
  const removed = new Set(change.remove.map((email) => email.toLowerCase()));
  let changed = false;
  for (const component of components) {
    for (const attendee of component.getAllProperties("attendee")) {
      const email = participantAddress(attendee);
      if (email === null || !removed.has(email.toLowerCase())) continue;
      component.removeProperty(attendee);
      changed = true;
    }
    const present = new Set(
      component
        .getAllProperties("attendee")
        .map((attendee) => participantAddress(attendee)?.toLowerCase())
        .filter((email) => email !== undefined),
    );
    for (const invited of change.add) {
      if (present.has(invited.email.toLowerCase())) continue;
      if (!component.hasProperty("organizer")) {
        component.addPropertyWithValue("organizer", `mailto:${change.organizer}`);
      }
      const attendee = new ICAL.Property("attendee");
      if (invited.name !== null) attendee.setParameter("cn", invited.name);
      attendee.setParameter("role", "REQ-PARTICIPANT");
      attendee.setParameter("partstat", "NEEDS-ACTION");
      attendee.setParameter("rsvp", "TRUE");
      attendee.setValue(`mailto:${invited.email}`);
      component.addProperty(attendee);
      present.add(invited.email.toLowerCase());
      changed = true;
    }
  }
  return changed ? parts.root.toString() : null;
}

/** The resource without the occurrence `recurrenceId`: its override is removed and the series excludes it. */
export function removeOccurrence(text: string, recurrenceId: string): string {
  const parts = editableParts(text);
  const override = overrideFor(parts, recurrenceId);
  if (override !== undefined) parts.root.removeSubcomponent(override);
  if (parts.master !== null) {
    const current = readFields(parts.master, parts);
    if (current === null) throw new CalendarResourceUnreadableError();
    const excluded = new Set(current.exceptionDates ?? []);
    excluded.add(recurrenceId);
    writeFields(parts.root, parts.master, { ...current, exceptionDates: [...excluded].sort() });
  }
  return parts.root.toString();
}
