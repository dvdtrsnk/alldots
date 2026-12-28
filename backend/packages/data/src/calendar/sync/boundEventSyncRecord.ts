// What the space records of a version that a sync or a push of a member's copy brought into it (`bound_event_sync_records`):
// the member's state of the event is stored in a transaction of its own after that, and a run that stops in between leaves
// the space with a version the state does not name. The next run reads the provider again and tells by the record what the
// space has of the copy already. It holds HMACs alone, keyed by the nonce of the member's state, so it says something only
// while the state still has that nonce, and never to another member. Nothing here reads or writes the database.
import { asCalendarHasDaysElsewhere } from "../eventDaysElsewhere.js";
import { createHmac } from "node:crypto";
import type { ItemRow } from "../../types.js";
import type { RemoteEventFields } from "./adapter.js";
import {
  dayBaseOf,
  fieldsOfDayBase,
  inOwnZone,
  isSame,
  neitherOf,
  newDayBase,
  withBrought,
  withDayBase,
  withGiven,
  type DayBase,
  type DayVersion,
  type ReplacedValue,
} from "./boundEventDay.js";
import { DAY_FIELDS, keysOf, type DayField } from "./boundEventDayFields.js";
import { followingSnapshot, pairedCopyOf, withPairedCopy } from "./boundEventCopy.js";
import { lastFieldsOf } from "./boundEventPatch.js";
import { seriesRemoteIdOf } from "./boundEventSync.js";
import type { StoredRead } from "./boundEventOverwritten.js";
import type { Fingerprint } from "./boundEventSyncRecordStore.js";
import type { BoundRemoteEvent } from "./calendarSyncStore.js";
import {
  baseFieldsOf,
  snapshotFields,
  DETAIL_FIELD_KEYS,
  inSeriesZone,
  localEventFields,
  participantsOf,
  scheduleOf,
  textOf,
} from "./remoteEventPatch.js";

/** A field a record can have, but for the days that a series leaves out, which have one HMAC each. */
type RecordedField = DayField | "recurrenceRule";

/** What a run last wrote into the space from the copy with the binding. */
export interface SyncRecord {
  eventItemId: string;
  bindingId: string;
  /** `syncTagOf` the state the version was not stored with yet, in base64. */
  tag: string;
  fingerprint: Fingerprint;
  /** The version was the deletion of an exception. */
  isGone: boolean;
  /** The copy was the Event's source of truth. */
  wasSource: boolean;
  /** The member is still to be told that the change took a value that waited for its push, or gave up one of theirs. */
  isNoticeDue: boolean;
  /** What the version replaced in the space and the member is still to be told, `null` for nothing. */
  replaced: ReplacedValue[] | null;
}

function hmacOf(nonce: string, value: unknown): string {
  return createHmac("sha256", Buffer.from(nonce, "base64")).update(JSON.stringify(value)).digest("base64");
}

/** By what the records of a version that `state` does not name yet are known. */
export function syncTagOf({ nonce }: Pick<BoundRemoteEvent, "nonce">): string {
  return hmacOf(nonce, ["tag"]);
}

/** The HMAC of a field, of a schedule in the shape in which `isSameSchedule` compares two. */
function hmacOfField(nonce: string, field: RecordedField, fields: RemoteEventFields): string {
  if (field !== "schedule") return hmacOf(nonce, [field, textOf(fields[field])]);
  const { date, endDate, timeFrom, end, timeZone } = scheduleOf(fields);
  return hmacOf(nonce, [field, date, endDate, timeFrom, end, timeFrom === null ? null : timeZone]);
}

const hmacOfDate = (nonce: string, date: string): string => hmacOf(nonce, ["exceptionDates", date]);

/** Where the values of the space and the provider are compared: `series` is the space's, for a master its own item. */
export interface RecordScope {
  series: Readonly<Record<string, unknown>>;
  spaceZone: string;
  /** Whether the binding keeps the member's description and link out of the space. */
  privateDetails: boolean;
  /** Of a series: its days that are in another project, which no calendar is told. */
  daysElsewhere: ReadonlySet<string>;
}

/** `fields` in the zone they are wall clock in when they name none. */
function zoned(fields: RemoteEventFields, base: DayBase | null, { series, spaceZone }: RecordScope): RemoteEventFields {
  const own = base === null ? inSeriesZone(fields, { ...series }) : inOwnZone(fields, base, series);
  return own.timeFrom === null ? own : { ...own, timeZone: own.timeZone ?? spaceZone };
}

const DETAILS: ReadonlySet<string> = new Set(DETAIL_FIELD_KEYS);
const PRIVATE_FIELDS: ReadonlySet<string> = new Set(["description", "url"]);

function sharedFields(state: BoundRemoteEvent, privateDetails: boolean): RecordedField[] {
  const fields: RecordedField[] = DAY_FIELDS.filter((field) => !privateDetails || !PRIVATE_FIELDS.has(field));
  return seriesRemoteIdOf(state) === null ? [...fields, "recurrenceRule"] : fields;
}

/** The fields of a version by which it differs from `former`, as a sync of a copy that follows brings them. */
function changedFields(former: RemoteEventFields, version: RemoteEventFields): Set<string> {
  const changed = new Set<string>(DAY_FIELDS.filter((field) => !isSame(field, former, version)));
  if (textOf(former.recurrenceRule) !== textOf(version.recurrenceRule)) changed.add("recurrenceRule");
  const dates = [former, version].map(({ exceptionDates }) => JSON.stringify([...(exceptionDates ?? [])].sort()));
  if (dates[0] !== dates[1]) changed.add("exceptionDates");
  return changed;
}

/**
 * The HMACs of `version` for the space: of each field the binding shares, but for the details that the provider hides.
 * With `former`, of a copy that follows the Event, only of what the version changed in it, next to what `earlier` has: the
 * rest of the version may be what the space has not taken.
 */
export function fingerprintOf(
  state: BoundRemoteEvent,
  { fields, detailsHidden }: DayVersion,
  scope: RecordScope,
  brought: { former: RemoteEventFields; earlier: Fingerprint } | null = null,
): Fingerprint {
  const { nonce } = state;
  const version = zoned(fields, dayBaseOf(state), scope);
  const changed = brought === null ? null : changedFields(brought.former, fields);
  const isRecorded = (field: string) =>
    changed?.has(field) !== false && !(detailsHidden === true && DETAILS.has(field));
  const fingerprint: Fingerprint = { ...brought?.earlier };
  for (const field of sharedFields(state, scope.privateDetails)) {
    if (isRecorded(field)) fingerprint[field] = hmacOfField(nonce, field, version);
  }
  if (seriesRemoteIdOf(state) === null && isRecorded("exceptionDates")) {
    fingerprint.exceptionDates = (fields.exceptionDates ?? []).map((date) => hmacOfDate(nonce, date));
  }
  return fingerprint;
}

/** What a run that finds an open record compares it with. */
interface ResumeInput {
  /** The provider's version read now, `null` when the exception is gone. */
  version: DayVersion | null;
  /** The item of the record, `null` when it is purged. */
  item: ItemRow | null;
  scope: RecordScope;
  spaceId: string;
  /** What the member's own series gives the day of an exception by now, `null` when that is not known. */
  ownDay: RemoteEventFields | null;
  /** The state of the member's series, of an exception. */
  series: BoundRemoteEvent | null;
}

/** `neitherOf` for a rule, one that every calendar can read. */
function otherRule(versions: readonly RemoteEventFields[]): string | null {
  const rules = [null, "FREQ=YEARLY;COUNT=1", "FREQ=YEARLY;COUNT=2"];
  const rule = rules.find((each) => versions.every(({ recurrenceRule }) => textOf(recurrenceRule) !== each));
  if (rule === undefined) throw new Error("Two versions have three rules");
  return rule;
}

/**
 * The fields of the version that `record` was made of, as far as they can be told: each value of the version read now
 * that fits, else that of the item or of the stored version, else one that neither the version nor the item has. A field
 * without an HMAC has that of the stored version.
 * `isSame`: the version read now is that version, in all that the binding shares.
 */
function recordedFields(
  { fingerprint }: SyncRecord,
  state: BoundRemoteEvent,
  { version, item, scope }: ResumeInput,
): { fields: RemoteEventFields; isSame: boolean } {
  const { nonce } = state;
  const base = dayBaseOf(state);
  const stored = lastFieldsOf(state);
  const isOverride = seriesRemoteIdOf(state) !== null;
  const held =
    item === null
      ? null
      : localEventFields(
          { ...item.properties, timeZone: item.properties.timeZone ?? scope.series.timeZone },
          scope.spaceZone,
          isOverride,
        );
  if (held !== null && !isOverride) {
    const calendarDates = baseFieldsOf(snapshotFields(state.baseSnapshot)).exceptionDates;
    held.exceptionDates = asCalendarHasDaysElsewhere(held.exceptionDates, calendarDates, scope.daysElsewhere);
  }
  const versions = [version?.fields, held].flatMap((fields) => fields ?? []);
  const candidates = [...versions, stored].map((fields) => ({ fields, compared: zoned(fields, base, scope) }));
  const merged: Record<string, unknown> = { ...stored };
  let isWhole = version !== null;
  for (const field of sharedFields(state, scope.privateDetails)) {
    if (version?.detailsHidden === true && DETAILS.has(field)) continue;
    const recorded = fingerprint[field];
    const keys = field === "recurrenceRule" ? [field] : keysOf(field);
    if (recorded === undefined) {
      if (version !== null && !hasSameField(field, stored, version.fields)) isWhole = false;
      continue;
    }
    const fitting = candidates.find(({ compared }) => hmacOfField(nonce, field, compared) === recorded);
    if (fitting === undefined || fitting.fields !== version?.fields) isWhole = false;
    const from: Readonly<Partial<Record<string, unknown>>> =
      fitting?.fields ??
      (field === "recurrenceRule" ? { recurrenceRule: otherRule(versions) } : neitherOf(field, versions));
    for (const key of keys) merged[key] = from[key];
  }
  if (fingerprint.exceptionDates !== undefined) {
    const recorded = new Set(fingerprint.exceptionDates);
    const known = new Set([...versions, stored].flatMap(({ exceptionDates }) => exceptionDates ?? []));
    const dates = [...known].filter((date) => recorded.has(hmacOfDate(nonce, date)));
    merged.exceptionDates = dates.length === 0 ? null : dates;
    const read = version?.fields.exceptionDates ?? [];
    if (read.length !== recorded.size || !read.every((date) => recorded.has(hmacOfDate(nonce, date)))) isWhole = false;
  } else if (!isOverride && version !== null && changedFields(stored, version.fields).has("exceptionDates")) {
    isWhole = false;
  }
  return { fields: baseFieldsOf(merged), isSame: isWhole };
}

/**
 * `base` with the value of `to` in each field in which it has that of `from`: `from` is what was known of a version when
 * `base` was made of it, and `to` what is known now. What `base` got since stays.
 */
export function withFieldsOf(
  base: RemoteEventFields,
  { from, to }: { from: RemoteEventFields; to: RemoteEventFields },
): RemoteEventFields {
  const since = changedFields(from, base);
  const known: Record<string, unknown> = { ...base };
  for (const field of [...DAY_FIELDS, "recurrenceRule", "exceptionDates"] as const) {
    if (since.has(field)) continue;
    const keys = field === "recurrenceRule" || field === "exceptionDates" ? ([field] as const) : keysOf(field);
    for (const key of keys) known[key] = to[key];
  }
  return baseFieldsOf(known);
}

/** Whether two versions have the same value of the field. */
function hasSameField(field: RecordedField, one: RemoteEventFields, other: RemoteEventFields): boolean {
  return field === "recurrenceRule"
    ? textOf(one.recurrenceRule) === textOf(other.recurrenceRule)
    : isSame(field, one, other);
}

/**
 * The state as the run that wrote the open `record` would have stored it, but for what only the provider's version has.
 * That of the source has no base, for the source and the space agreed on the day; that of a copy that follows has what
 * the record names as brought by it.
 */
export function resumedState(
  record: SyncRecord,
  state: BoundRemoteEvent,
  input: ResumeInput,
): { state: BoundRemoteEvent; isSame: boolean } {
  const { fields, isSame: isWhole } = recordedFields(record, state, input);
  const { spaceId, ownDay, series, version } = input;
  const {
    dayBase: _base,
    awaitsMerge: _merge,
    provided: _provided,
    heldBack: _held,
    unoffered: _unoffered,
    sentRestore: _restored,
    ...snapshot
  } = state.baseSnapshot;
  // Somebody has seen the details of the version, unless the one read now hides them again.
  if (record.fingerprint.name !== undefined && version?.detailsHidden !== true) delete snapshot.detailsHidden;
  const named = { ...state, spaceTenantId: spaceId, spaceEventId: record.eventItemId };
  const stored = (baseSnapshot: Record<string, unknown>) => ({ state: { ...named, baseSnapshot }, isSame: isWhole });
  if (record.wasSource) return stored({ ...snapshot, fields });
  if (state.spaceTenantId === spaceId) {
    const { remoteId, href, etag } = state;
    const event = {
      remoteId,
      href,
      etag,
      seriesRemoteId: seriesRemoteIdOf(state),
      ...participantsOf(snapshot),
      fields,
    };
    return stored(followingSnapshot(state, event, { isBrought: true, isSameVersion: false, current: ownDay, series }));
  }
  const base = dayBaseOf(state) ?? newDayBase([ownDay ?? lastFieldsOf(state)]);
  const known: DayBase = { ...withGiven(base, ownDay), namedBeside: "series" };
  const day = withDayBase({ ...snapshot, fields }, withBrought(known, fieldsOfDayBase(known), fields));
  const isPaired = series !== null && pairedCopyOf(series)?.source != null;
  return stored(isPaired ? withPairedCopy(day, { base: fields, source: null }) : day);
}

/** `StoredRead` by the open records of the states, by nonce. */
export function storedReadOf(openRecords: ReadonlyMap<string, SyncRecord>): StoredRead {
  return (state, { item, series, spaceZone, privateDetails, daysElsewhere }) => {
    const record = openRecords.get(state.nonce);
    if (record === undefined) return state;
    if (record.isGone) return null;
    const scope = { series: (series ?? item).properties, spaceZone, privateDetails, daysElsewhere };
    const input = { version: null, item, scope, spaceId: state.spaceTenantId, ownDay: null, series: null };
    return resumedState(record, state, input).state;
  };
}
