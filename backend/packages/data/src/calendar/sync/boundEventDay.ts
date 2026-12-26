// Who changed what on a day of a bound series. The state of each exception that no pass has settled keeps the day's base:
// what the member's own series gave the day, and what a sync of the copy brought into the space since. What the exception
// has beside that is the member's change. `takenFields` decides from it which fields the item of the space takes, and
// `givenBackFields` which ones go when the member's exception does; both decide per field, with the date, the times and
// the zone as one.
import { isDeepStrictEqual } from "node:util";
import { DateTime } from "luxon";
import { z } from "zod";
import { copiedEndDate } from "../duplicateCalendarItem.js";
import { occurrenceDayOf } from "../cancelledOccurrences.js";
import { dayOfStart, EVENT_CANCELLED_PROPERTY_KEY, type LocalStart } from "../syncedEventFields.js";
import type { RemoteEvent, RemoteEventFields } from "./adapter.js";
import { DAY_FIELDS, keysOf, type DayField } from "./boundEventDayFields.js";
import { seriesFieldsOnDay } from "./boundEventOverwritten.js";
import { remoteEventFieldsSchema } from "./calendarSyncSchemas.js";
import { mergeBoundEventFields } from "./eventMerge.js";
import {
  baseFieldsOf,
  boundProviderChanges,
  comparedFields,
  DETAIL_FIELD_KEYS,
  hasUnseenDetails,
  inSeriesZone,
  isSameSchedule,
  providedVersion,
  SCHEDULE_GROUP_KEYS,
  scheduleOf,
  seriesFieldsOn,
  snapshotFields,
  textOf,
} from "./remoteEventPatch.js";

/** An Event's properties or a provider's fields. */
type EventContent = Readonly<Partial<Record<keyof RemoteEventFields, unknown>>>;

/** Whether two versions have the same value of the field. */
export function isSame(field: DayField, one: EventContent, other: EventContent): boolean {
  return field === "schedule" ? isSameSchedule(one, other) : textOf(one[field]) === textOf(other[field]);
}

/** What the member's own series, with the fields `series`, gives the day of an exception that starts at `recurrenceId`. */
export function ownSeriesFieldsOn(series: RemoteEventFields, recurrenceId: LocalStart): RemoteEventFields {
  return { ...seriesFieldsOnDay(series, dayOfStart(recurrenceId)), recurrenceId };
}

const dayBaseSchema = z.strictObject({
  /**
   * What the member's own series gave the day: when the exception was first stored and, when that is another content, when
   * it was last stored. A provider sends the same exception for a day that its series left behind and for one that was
   * put there, so neither is a change.
   */
  given: z.array(remoteEventFieldsSchema).min(1).max(2),
  /** The values of the exception that a sync of the copy brought into the space. */
  brought: remoteEventFieldsSchema.partial(),
  /**
   * What the item had when a state of the day came to name one last: only its series' content, or content of its own.
   * `null` while none has.
   */
  namedBeside: z.enum(["series", "content"]).nullable(),
});
export type DayBase = z.infer<typeof dayBaseSchema>;

/** The base of an exception whose own series gives the day `given`, the first and the last of these. */
export function newDayBase(given: readonly RemoteEventFields[], namedBeside: DayBase["namedBeside"] = null): DayBase {
  const [first, ...later] = given;
  if (first === undefined) throw new Error("The base of a day needs what the series gives it");
  const last = later.at(-1);
  const isMoved = last !== undefined && !isDeepStrictEqual(last, first);
  return { given: isMoved ? [first, last] : [first], brought: {}, namedBeside };
}

/** `base` with what the member's series gives the day by now, `null` when that is not known. */
export function withGiven(base: DayBase, current: RemoteEventFields | null): DayBase {
  return current === null ? base : { ...base, given: newDayBase([...base.given, current]).given };
}

/**
 * The snapshot of an exception that no pass has settled yet, with the base of its day. The first pass that finds the copy
 * to be the source of truth settles it. The mark is no part of the provider's version.
 */
export function withDayBase(snapshot: Record<string, unknown>, base: DayBase): Record<string, unknown> {
  return { ...snapshot, dayBase: base };
}

/** The base of a day whose state has the mark of `withDayBase`, `null` for any other state. */
export function dayBaseOf({ baseSnapshot }: { baseSnapshot: Record<string, unknown> }): DayBase | null {
  return baseSnapshot.dayBase === undefined ? null : dayBaseSchema.parse(baseSnapshot.dayBase);
}

/** One version of the day in the place of its base: the series' last one, with what a sync brought. */
export function fieldsOfDayBase({ given, brought }: DayBase): RemoteEventFields {
  return baseFieldsOf({ ...given.at(-1), ...brought });
}

/**
 * `base` with the fields in which `event`, the next version of the exception, differs from `former`: a sync has written
 * them into the space. The description and the link never are, for a copy that follows keeps its own.
 */
export function withBrought(base: DayBase, former: EventContent, event: RemoteEventFields): DayBase {
  const brought = { ...base.brought };
  for (const field of ["name", "place", "schedule"] as const) {
    if (isSame(field, former, event)) continue;
    Object.assign(brought, Object.fromEntries(keysOf(field).map((key) => [key, event[key]])));
  }
  return { ...base, brought };
}

/** `base` with what a sync of the member's other copy brought of the day, by the base `other` of that. */
export function withBroughtOf(base: DayBase, other: DayBase | null): DayBase {
  return other === null ? base : { ...base, brought: { ...base.brought, ...other.brought } };
}

/** `base` with its details completed by `complete`, once somebody has seen those of the member's series. */
export function withCompletedDetails(
  base: DayBase,
  complete: (fields: RemoteEventFields) => RemoteEventFields,
): DayBase {
  return { ...base, given: base.given.map(complete) };
}

function hasBrought({ brought }: DayBase, field: DayField): boolean {
  return Object.hasOwn(brought, field === "schedule" ? "date" : field);
}

/** Whether the member changed the field: the exception has another value than a sync brought, or than the series gave. */
function isChanged(base: DayBase, field: DayField, event: EventContent): boolean {
  return hasBrought(base, field)
    ? !isSame(field, event, base.brought)
    : base.given.every((given) => !isSame(field, event, given));
}

/** The provider's version of an exception. */
export type DayVersion = Pick<RemoteEvent, "fields" | "detailsHidden">;

/**
 * The details that are no change of the member's: those `event` hides, and those it is the first to show, where the item
 * (`held`) has another value than the stored version `row` or the base has none.
 */
function unseenDetails(
  event: DayVersion,
  row: { baseSnapshot: Record<string, unknown> } | null,
  base: DayBase,
  held: EventContent | null,
): Set<DayField> {
  if (event.detailsHidden === true) return new Set(DETAIL_FIELD_KEYS);
  if (row === null || !hasUnseenDetails(row)) return new Set();
  const known = fieldsOfDayBase(base);
  const compared = held === null ? {} : comparedFields(row.baseSnapshot, event, { ...held }, false);
  return new Set(
    DETAIL_FIELD_KEYS.filter(
      (key) => known[key] === null || (held !== null && textOf(compared[key]) === textOf(event.fields[key])),
    ),
  );
}

/**
 * The fields of the item whose value a person wrote last (`listPersonFields`). They say nothing of a day a pass has
 * settled: there the space and the source agreed, and the source wins what it changes.
 */
export type ChosenFields = ReadonlySet<DayField>;

export const NOTHING_CHOSEN: ChosenFields = new Set();

/** What the exception of a day is compared with to tell what the member changed. */
export type DayComparison =
  /** A new one, first read while the copy is the source. */
  | { kind: "new"; base: DayBase }
  /** One no pass has settled: `row` is its state, with the version stored last. */
  | { kind: "unsettled"; base: DayBase; row: { baseSnapshot: Record<string, unknown> }; chosen: ChosenFields }
  /** One the space and the source agreed on in the version that `stored` are the fields of. */
  | { kind: "settled"; stored: Record<string, unknown> };

/** The item of the space for the day, and its series. */
export interface DayInSpace {
  item: Readonly<Record<string, unknown>>;
  series: Readonly<Record<string, unknown>>;
  /** Whether the binding keeps the member's description and link out of the space. */
  privateDetails: boolean;
}

/** What the space's series gives the day of the item. */
function givenInSpace({ item, series }: Pick<DayInSpace, "item" | "series">): EventContent {
  const date = occurrenceDayOf(item) ?? textOf(item.date);
  return { ...series, date, endDate: date === null ? null : copiedEndDate(series, date, undefined) };
}

/**
 * Whether every shared field of the live item has what the series of the space gives the day, also when the item is
 * marked as the provider's exception. Any other item has content of its own, and so has a cancelled one.
 */
export function isPlainDay(day: DayInSpace): boolean {
  if (day.item[EVENT_CANCELLED_PROPERTY_KEY] === true) return false;
  return plainFieldsOf(day).length === sharedFields(day.privateDetails).length;
}

/** The shared fields in which the item has what the series of the space gives the day. */
export function plainFieldsOf(day: DayInSpace): DayField[] {
  const given = givenInSpace(day);
  return sharedFields(day.privateDetails).filter((field) => isSame(field, day.item, given));
}

function sharedFields(privateDetails: boolean): readonly DayField[] {
  return privateDetails ? ["name", "place", "schedule"] : DAY_FIELDS;
}

/**
 * The fields that the item of the space takes from the version `event` of the day's exception, when no change of the item
 * waits for its push:
 *
 * - of a new exception, what the member changed;
 * - of one no pass has settled, what the member changed and nobody changed in the space: the item has what its series
 *   gives the day, a value of the base or that of the stored version, and no person wrote it there last. Where the item
 *   has the last one, the member's next value follows it. None when the item had content of its own as the state came to
 *   name it and has it now, but for the fields in which the provider's version differs from the stored one;
 * - of a settled one, those that differ from the stored version.
 */
export function takenFields(event: DayVersion, comparison: DayComparison, day: DayInSpace): Set<DayField> {
  const { item, privateDetails } = day;
  const { fields } = event;
  const given = givenInSpace(day);
  const shared = sharedFields(privateDetails);
  if (comparison.kind === "settled") {
    const changes = boundProviderChanges(fields, comparison.stored, true);
    return new Set(shared.filter((field) => keysOf(field).some((key) => Object.hasOwn(changes, key))));
  }
  const { base } = comparison;
  const unseen = unseenDetails(event, comparison.kind === "new" ? null : comparison.row, base, item);
  const seen = shared.filter((field) => !unseen.has(field));
  if (comparison.kind === "new") return new Set(seen.filter((field) => isChanged(base, field, fields)));
  const stored = providedVersion(comparison.row)?.fields ?? snapshotFields(comparison.row.baseSnapshot);
  const isNewer = (field: DayField): boolean => !isSame(field, fields, stored);
  if (base.namedBeside !== "series" && !isPlainDay(day)) return new Set(seen.filter(isNewer));
  return new Set(
    seen.filter((field) => {
      if (comparison.chosen.has(field)) return false;
      if (isSame(field, item, stored)) return isNewer(field) || isChanged(base, field, fields);
      const isFree =
        isSame(field, item, given) ||
        base.given.some((each) => isSame(field, item, each)) ||
        (hasBrought(base, field) && isSame(field, item, base.brought));
      return isFree && isChanged(base, field, fields);
    }),
  );
}

/** A value the space had that a member's change replaced, as their notice tells it. */
export const replacedValueSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("text"), value: z.string() }),
  z.strictObject({ kind: z.literal("rule"), value: z.string() }),
  z.strictObject({ kind: z.literal("schedule"), date: z.string(), time: z.string().nullable() }),
]);
export type ReplacedValue = z.infer<typeof replacedValueSchema>;

/** What a write of a member's version into the item of the space is made of, each as a push reads it. */
export interface ItemWrite {
  before: RemoteEventFields;
  after: RemoteEventFields;
  /** The version the member's change was made on: the stored one, or the base the sync compares with. */
  madeOn: RemoteEventFields;
  /** Of an exception, what its series gives the day. */
  given?: RemoteEventFields | null;
  /** The values a sync of this copy brought into the item. */
  brought?: Partial<RemoteEventFields> | null;
}

/** The values `fields` has of the fields `keys`, its schedule as one and no empty one. */
export function valuesOf(fields: RemoteEventFields, keys: readonly string[]): ReplacedValue[] {
  const isScheduled = keys.some((key) => key === "schedule" || key === "timeZone" || SCHEDULE_KEYS.has(key));
  const values: ReplacedValue[] = [];
  if (isScheduled) values.push({ kind: "schedule", date: fields.date, time: fields.timeFrom?.slice(0, 5) ?? null });
  for (const key of ["name", "place", "description", "url", "recurrenceRule"] as const) {
    const value = keys.includes(key) ? textOf(fields[key]) : null;
    if (value !== null) values.push({ kind: key === "recurrenceRule" ? "rule" : "text", value });
  }
  return values;
}

const SCHEDULE_KEYS: ReadonlySet<string> = new Set(SCHEDULE_GROUP_KEYS);

/** Whether two schedules start and end at the same instants, whatever their zones are called. */
function isSameTime(one: RemoteEventFields, other: RemoteEventFields): boolean {
  if (isSameSchedule(one, other)) return true;
  const [a, b] = [scheduleOf(one), scheduleOf(other)];
  if (a.timeFrom === null || b.timeFrom === null || a.timeZone === null || b.timeZone === null) return false;
  const instants = ({ date, endDate, timeFrom, end, timeZone }: typeof a): number[] =>
    [
      [date, timeFrom],
      [endDate ?? date, end],
    ].map(([day, time]) => DateTime.fromISO(`${day}T${time}`, { zone: timeZone ?? undefined }).toMillis());
  const [from, to] = [instants(a), instants(b)];
  return from[0] === to[0] && from[1] === to[1];
}

/**
 * The values the write takes from the item that the member did not have in front of them when they changed theirs: a
 * field of which the item has another value than the version the change was made on, and gets the member's. Not one that
 * the item has from its series or from a sync of the copy, and no empty one. Answered as the item has them.
 */
export function replacedValues({ before, after, madeOn, given, brought }: ItemWrite): ReplacedValue[] {
  const replaced: ReplacedValue[] = [];
  for (const group of CHOSEN_GROUPS) {
    const isSchedule = group.includes("date");
    const same = (one: RemoteEventFields, other: RemoteEventFields): boolean =>
      isSchedule ? isSameTime(one, other) : !differsIn(group, one, other);
    if (same(before, after) || same(before, madeOn) || same(madeOn, after)) continue;
    if (given != null && same(before, given)) continue;
    if (brought != null && group.every((key) => Object.hasOwn(brought, key))) {
      if (same(before, { ...before, ...brought })) continue;
    }
    replaced.push(...valuesOf(before, group));
  }
  return replaced;
}

/**
 * The fields of the item that go with the member's exception, whose stored version has the fields `stored`: those that
 * have its value, and of one no pass has settled, with its base in `unsettled`, also those with a value a sync brought,
 * but for what a person wrote last. The rest is the space's own.
 */
export function givenBackFields(
  stored: RemoteEventFields,
  unsettled: { base: DayBase; chosen: ChosenFields } | null,
  day: DayInSpace,
): Set<DayField> {
  const isBrought = (field: DayField): boolean =>
    unsettled !== null && hasBrought(unsettled.base, field) && isSame(field, day.item, unsettled.base.brought);
  return new Set(
    sharedFields(day.privateDetails).filter(
      (field) => unsettled?.chosen.has(field) !== true && (isSame(field, day.item, stored) || isBrought(field)),
    ),
  );
}

/** What a restore of a day makes of what its trash kept and of the item of the space. */
export interface RestoredDay {
  /** What the provider is to have: the shared fields merged, and what the member alone has as it was kept. */
  fields: RemoteEventFields;
  /** The shared fields that the item takes from the kept version. */
  taken: DayField[];
  /** The fields the member had changed to another value than the space chose after the trash, which stays. */
  notTaken: DayField[];
  /** Of `taken`, the fields of which the item had another value than the member's change was made on. */
  replaced: DayField[];
  /**
   * What the kept day holds once the item has `taken`: the item's shared values are the member's version and what that
   * is compared with, so a repeat or a later restore of the day takes nothing for a change of the member's again.
   */
  stored: Record<"kept" | "base" | "trashed", RemoteEventFields>;
}

/**
 * Merges the version `kept` of a trashed exception, which the member changed against `base`, with the item of the space:
 * `held` as a push reads it, and `sent` as the provider would have it. A field the member changed takes theirs, but one
 * the item has another value of than it had in the trash (`trashed`) was chosen in the space after the member's version
 * was gone, and stays.
 */
export function mergeKeptDay(
  { kept, base, trashed }: Record<"kept" | "base" | "trashed", RemoteEventFields>,
  { held, sent }: { held: RemoteEventFields; sent: RemoteEventFields },
  privateDetails: boolean,
  chosenSince: ReadonlySet<DayField> = new Set(),
): RestoredDay {
  const { fields: merged } = mergeBoundEventFields({ ...base }, sent, kept);
  const fields: RemoteEventFields = { ...merged, recurrenceId: sent.recurrenceId, alertMinutes: kept.alertMinutes };
  if (privateDetails) Object.assign(fields, { description: kept.description, url: kept.url });
  const restored: Omit<RestoredDay, "stored"> = { fields, taken: [], notTaken: [], replaced: [] };
  const shared = sharedFields(privateDetails);
  for (const field of shared) {
    const isMembers = !isSame(field, kept, base);
    const isChosen = chosenSince.has(field) || !isSame(field, held, trashed);
    if (isChosen || !isMembers) {
      Object.assign(fields, pickKeys(sent, [field]));
      if (isChosen && isMembers && !isSame(field, kept, sent)) restored.notTaken.push(field);
      continue;
    }
    Object.assign(fields, pickKeys(kept, [field]));
    if (isSame(field, sent, kept)) continue;
    restored.taken.push(field);
    if (!isSame(field, sent, base)) restored.replaced.push(field);
  }
  const trashedNow = { ...held, ...pickKeys(fields, restored.taken) };
  const version = { ...kept, ...pickKeys(trashedNow, shared) };
  return { ...restored, stored: { kept: version, base: version, trashed: trashedNow } };
}

/**
 * The shared fields that the space has had as `merged`, which `brought` tells of a run that stopped, and holds otherwise
 * by now: the space chose them since.
 */
export function replacedSinceBrought(
  brought: EventContent,
  { merged, held }: { merged: RemoteEventFields; held: RemoteEventFields },
  privateDetails: boolean,
): ReadonlySet<DayField> {
  const isReplaced = (field: DayField) => isSame(field, brought, merged) && !isSame(field, held, merged);
  return new Set(sharedFields(privateDetails).filter(isReplaced));
}

function pickKeys(from: RemoteEventFields, fields: readonly DayField[]): Partial<RemoteEventFields> {
  return Object.fromEntries(fields.flatMap(keysOf).map((key) => [key, from[key]]));
}

/** The fields a left version is compared in one by one, the times and the zone as one. */
const CHOSEN_GROUPS: readonly (readonly (keyof RemoteEventFields)[])[] = [
  ["name"],
  ["place"],
  ["recurrenceRule"],
  [...SCHEDULE_GROUP_KEYS, "timeZone"],
  ["description"],
  ["url"],
];

/** Whether two versions have other values of one of `CHOSEN_GROUPS`, a schedule compared as one. */
function differsIn(
  group: readonly (keyof RemoteEventFields)[],
  one: RemoteEventFields,
  other: RemoteEventFields,
): boolean {
  return group.includes("date")
    ? !isSameSchedule(one, other)
    : group.some((key) => textOf(one[key]) !== textOf(other[key]));
}

/**
 * The version `fields` that was left, without what the space chose for the item since: a field the item holds `now`
 * another value of than `itemWhenLeft` keeps the value of `base`, so that nothing of it is written. `isKept`: one of
 * those has another value than the member's, whose change of it is lost.
 */
export function withoutChosenSince(
  fields: RemoteEventFields,
  {
    base,
    itemWhenLeft,
    now,
    waited = null,
  }: { base: RemoteEventFields; itemWhenLeft: RemoteEventFields; now: RemoteEventFields; waited?: Waited | null },
): { fields: RemoteEventFields; isKept: boolean } {
  const taken = { ...fields };
  let isKept = false;
  for (const group of CHOSEN_GROUPS) {
    const differs = (one: RemoteEventFields, other: RemoteEventFields): boolean => differsIn(group, one, other);
    if (!differs(base, fields)) continue;
    const isWaited = waited?.groups.includes(group[0] ?? "") === true;
    if (!isWaited && !differs(itemWhenLeft, now)) continue;
    Object.assign(taken, Object.fromEntries(group.map((key) => [key, base[key]])));
    // A value the space has or had while the change waited is nothing the member of the copy changed. The source's
    // version has the waited fields alone.
    const isHeldBefore =
      !differs(fields, itemWhenLeft) || !differs(fields, { ...itemWhenLeft, ...(waited?.source ?? {}) });
    if (differs(fields, now) && !isHeldBefore) isKept = true;
  }
  return { fields: taken, isKept };
}

/**
 * What a change that waited for its push had changed when a version of a copy that follows was first left: its fields,
 * by the first key of their group, and what the stored version of the source's copy had in them then, `null` when it
 * cannot be told.
 */
export interface Waited {
  groups: readonly string[];
  source: Partial<RemoteEventFields> | null;
}

/**
 * The fields that wait for the source's push: those in which the item differs from the source's stored version, or all
 * when that is not known. A field in which the item has the value of `base`, the copy's, waits for nothing: the change
 * of its member was made on the space's value.
 */
export function waitedFields({
  item,
  source,
  base,
  privateDetails,
}: {
  item: RemoteEventFields;
  source: RemoteEventFields | null;
  base: RemoteEventFields;
  privateDetails: boolean;
}): Waited {
  const groups = CHOSEN_GROUPS.filter(
    (group) =>
      !(privateDetails && group.some((key) => key === "description" || key === "url")) &&
      (source === null || differsIn(group, source, item)) &&
      differsIn(group, item, base),
  );
  // It is stored in the state of another member, so it has nothing but the fields that waited.
  const kept = source === null ? null : Object.fromEntries(groups.flat().map((key) => [key, source[key]]));
  return { groups: groups.map((group) => group[0] ?? ""), source: kept };
}

/**
 * The fields a push merges the exception `event` with a waiting change of the item against: the base where the member
 * changed them, else the exception's own. A value a person wrote last that is the base's own is a change too, so its
 * base is one that neither side has.
 */
export function mergeBaseOfDay(
  event: DayVersion,
  base: DayBase,
  row: { baseSnapshot: Record<string, unknown> } | null,
  day: (DayInSpace & { chosen: ChosenFields }) | null,
): RemoteEventFields {
  const { fields } = event;
  const unseen = unseenDetails(event, row, base, day?.item ?? null);
  const known = fieldsOfDayBase(base);
  const merged: Record<string, unknown> = { ...fields };
  for (const field of DAY_FIELDS) {
    if (unseen.has(field) || !isChanged(base, field, fields)) continue;
    let from: EventContent = known;
    if (day?.chosen.has(field) === true) {
      if (isSame(field, day.item, known)) from = neitherOf(field, [day.item, fields]);
    } else if (day !== null && isSame(field, day.item, givenInSpace(day))) {
      // The item's own series gave it such a value, which is no change of the space's either.
      from = spaceDayFields(fields, day);
    }
    for (const key of keysOf(field)) merged[key] = from[key];
  }
  return asMergeBase(baseFieldsOf(merged), fields);
}

/** A value of the field that none of `versions` has. It is only compared with. */
export function neitherOf(field: DayField, versions: readonly EventContent[]): EventContent {
  const values = [null, "-", "--"].map((text) => ({ [field]: text }));
  const days = ["1970-01-01", "1970-01-02", "1970-01-03"].map((date) => allDayOn(date));
  const value = (field === "schedule" ? days : values).find((each: EventContent) =>
    versions.every((version) => !isSame(field, each, version)),
  );
  if (value === undefined) throw new Error("Two versions have three values of a field");
  return value;
}

function allDayOn(date: string): EventContent {
  return { date, endDate: null, timeFrom: null, timeTo: null, timeZone: null };
}

/** What the space's series gives the day of the exception with `fields`, as a provider would have it. */
function spaceDayFields(fields: RemoteEventFields, { series, privateDetails }: DayInSpace): RemoteEventFields {
  const floating = fields.timeFrom !== null && fields.timeZone === null;
  const day = dayOfStart(fields.recurrenceId ?? fields.date);
  return seriesFieldsOn(day, { ...series }, fields, { privateDetails, floating });
}

/** `base` for the merge of an exception with `fields`, which is at another time only where `isSameSchedule` says so. */
export function asMergeBase(base: RemoteEventFields, fields: RemoteEventFields): RemoteEventFields {
  const { date, endDate, timeFrom, timeTo, timeZone, recurrenceId } = fields;
  if (isSameSchedule(fields, base)) return { ...base, recurrenceId, date, endDate, timeFrom, timeTo, timeZone };
  return { ...base, recurrenceId, ...(timeFrom !== null && timeZone === null ? { timeZone } : {}) };
}

/**
 * The fields of an exception in the zone they are wall clock in when they name none: that of the member's own series, by
 * `base`, else that of the space's `series`.
 */
export function inOwnZone(
  fields: RemoteEventFields,
  base: DayBase,
  series: Readonly<Record<string, unknown>>,
): RemoteEventFields {
  if (fields.timeFrom === null || fields.timeZone !== null) return fields;
  return inSeriesZone({ ...fields, timeZone: base.given.at(-1)?.timeZone ?? null }, { ...series });
}
