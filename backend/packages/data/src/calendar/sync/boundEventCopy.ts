// What a member's second copy of a bound space Event remembers of the first. The sync pairs the copy beside the one that
// is the Event's source of truth, and the member may be moving the event from that calendar to this one: when the source's
// copy is deleted, this one becomes the source (`boundEventMove.ts`), and what the member changed on the way is what the
// copy differs in from the source's as it was at the pairing. The record is kept in the copy's `base_snapshot`, next to
// the provider's fields, by every version stored while the copy only follows the Event.
import { createHash } from "node:crypto";
import { z } from "zod";
import { dayOfStart } from "../syncedEventFields.js";
import type { CalendarSyncWindow, RemoteEvent, RemoteEventFields } from "./adapter.js";
import {
  dayBaseOf,
  fieldsOfDayBase,
  newDayBase,
  ownSeriesFieldsOn,
  withBrought,
  withCompletedDetails,
  withDayBase,
  withGiven,
  type DayBase,
} from "./boundEventDay.js";
import { isLeftBehind, seriesRemoteIdOf, type BoundChange, type LiveBoundEvent } from "./boundEventSync.js";
import type { PreparedPass } from "./calendarSyncPass.js";
import { baseSnapshotSchema, remoteEventFieldsSchema } from "./calendarSyncSchemas.js";
import type { BoundRemoteEvent } from "./calendarSyncStore.js";
import { mergeBoundEventFields } from "./eventMerge.js";
import {
  baseFieldsOf,
  comparedFields,
  hasUnseenDetails,
  providedVersion,
  validProvidedVersion,
  REMOTE_EVENT_FIELD_KEYS,
  snapshotFields,
  snapshotOf,
} from "./remoteEventPatch.js";

const pairedCopySchema = z.strictObject({
  /**
   * What the copy's fields are compared with: those of the source's copy at the pairing, with each value a sync of this
   * copy has brought into the space since.
   */
  base: remoteEventFieldsSchema,
  /** The source's copy this one was paired beside, on the state of a series master or single Event. */
  source: z
    .strictObject({
      calendarItemId: z.uuid(),
      /** Of the source's copy with all its exceptions (`versionOfCopy`). */
      version: z.string(),
      /** The days the pass that paired the copy had read; the copy may have an exception of any other day. */
      window: z.strictObject({ start: z.string(), end: z.string() }),
    })
    .nullable(),
});
export type PairedCopy = z.infer<typeof pairedCopySchema>;

/** A member's copy of a space Event in one calendar: the state of its master or single event and of its exceptions. */
export interface EventCopy {
  master: BoundRemoteEvent;
  exceptions: BoundRemoteEvent[];
}

/** The copy of the space Event in the calendar among `states`; `null` when there is none. */
export function copyIn(
  states: readonly BoundRemoteEvent[],
  { calendarItemId, spaceId, eventId }: { calendarItemId: string; spaceId: string; eventId: string },
): EventCopy | null {
  const inCalendar = states.filter((state) => state.calendarItemId === calendarItemId);
  const master = inCalendar.find(
    (state) => state.spaceTenantId === spaceId && state.spaceEventId === eventId && seriesRemoteIdOf(state) === null,
  );
  if (master === undefined) return null;
  return { master, exceptions: inCalendar.filter((state) => seriesRemoteIdOf(state) === master.remoteId) };
}

/** The day of the series an exception stands for; `null` for one whose snapshot names no start. */
function exceptionDayOf(state: Pick<BoundRemoteEvent, "baseSnapshot">): string | null {
  const { recurrenceId } = snapshotFields(state.baseSnapshot);
  return typeof recurrenceId === "string" ? dayOfStart(recurrenceId) : null;
}

/** The exceptions by the day each stands for. */
export function exceptionsByDay(exceptions: readonly BoundRemoteEvent[]): Map<string, BoundRemoteEvent> {
  const days = new Map<string, BoundRemoteEvent>();
  for (const state of exceptions) {
    const day = exceptionDayOf(state);
    if (day !== null) days.set(day, state);
  }
  return days;
}

/**
 * Names the version of the copy: what the provider holds of it, which exceptions it has included. `openNonces` are those of
 * its states whose version in the space is another one, which a run that stopped had not stored.
 */
export function versionOfCopy({ master, exceptions }: EventCopy, openNonces: readonly string[]): string {
  const versions = [master, ...exceptions].map(({ remoteId, etag, baseSnapshot }) => {
    const fields = snapshotFields(baseSnapshot);
    return JSON.stringify([remoteId, etag, ...REMOTE_EVENT_FIELD_KEYS.map((key) => fields[key] ?? null)]);
  });
  const named = [...versions.sort(), ...[...openNonces].sort()];
  return createHash("sha256").update(named.join("\n")).digest("hex");
}

export function fieldsOf(state: Pick<BoundRemoteEvent, "baseSnapshot">): RemoteEventFields {
  return baseFieldsOf(snapshotFields(state.baseSnapshot));
}

/** The record of a copy that is paired while `source` is the copy the Event follows; `openNonces` as in `versionOfCopy`. */
export function pairedBeside(source: EventCopy, openNonces: readonly string[], window: CalendarSyncWindow): PairedCopy {
  return {
    base: fieldsOf(source.master),
    source: { calendarItemId: source.master.calendarItemId, version: versionOfCopy(source, openNonces), window },
  };
}

/** The days of the series `master` that its calendar has an exception of among `states`, whether settled or not. */
export function exceptionDaysOf(master: BoundRemoteEvent, states: readonly BoundRemoteEvent[]): Set<string> {
  const exceptions = states.filter((state) => seriesRemoteIdOf(state) === master.remoteId && !isLeftBehind(state));
  return new Set(exceptionsByDay(exceptions).keys());
}

/**
 * What the space knows of an exception of the source's copy: its fields, or the base of a day no pass has settled yet,
 * but for one beside content of the space's own, where only the next version is a change.
 */
export function settledFieldsOf(exception: Pick<BoundRemoteEvent, "baseSnapshot">): RemoteEventFields {
  const base = dayBaseOf(exception);
  return base === null || base.namedBeside === "content" ? fieldsOf(exception) : fieldsOfDayBase(base);
}

/** The record of an exception of such a copy whose day the source's copy has as `exception`. */
export function pairedWithException(exception: BoundRemoteEvent): PairedCopy {
  return { base: settledFieldsOf(exception), source: null };
}

/**
 * The record of an exception that `former` is a version of, for a day the source's copy had none of: what its series
 * `master` had there, with what a sync of this copy has brought into the space since. `null` without a record of that.
 */
export function pairedWithSeriesDay(master: BoundRemoteEvent, former: BoundRemoteEvent): PairedCopy | null {
  const series = pairedCopyOf(master);
  const { recurrenceId } = fieldsOf(former);
  if (series === null || recurrenceId === null) return null;
  return { base: ownSeriesFieldsOn(series.base, recurrenceId), source: null };
}

export function pairedCopyOf({ baseSnapshot }: Pick<BoundRemoteEvent, "baseSnapshot">): PairedCopy | null {
  return baseSnapshot.pairedCopy === undefined ? null : pairedCopySchema.parse(baseSnapshot.pairedCopy);
}

export function withPairedCopy(snapshot: Record<string, unknown>, pairedCopy: PairedCopy): Record<string, unknown> {
  return { ...snapshot, pairedCopy };
}

/**
 * The snapshot as the provider's version alone, which is what another version is compared with: without the record of the
 * other copy and without the marks of an unsettled day (`withDayBase`), of a restored one (`withSentRestore`), of one
 * that is not offered yet (`unofferedSnapshot`) and of the version a rule of the space refused (`noteRefusedVersion`).
 */
export function withoutPairedCopy(marked: Record<string, unknown>): Record<string, unknown> {
  const {
    pairedCopy: _record,
    dayBase: _named,
    sentRestore: _restored,
    unoffered: _new,
    itemWhenLeft: _left,
    waited: _waited,
    refused: _refused,
    ...snapshot
  } = marked;
  return snapshot;
}

/**
 * The version a state holds, without what the sync marked it with: a bound remote event whose binding ended comes back
 * from it, and an exception that is held back is offered again, when the provider sent nothing newer. One that waits
 * for its merge comes back as the provider sent it, not with the fields it is to be merged against.
 */
export function restoredEvent(row: BoundRemoteEvent): RemoteEvent[] {
  return storedEvent(row).map((event) => ({ ...event, ...validProvidedVersion(row) }));
}

/** `restoredEvent` with the fields the state stores, which are the merge base of one that waits for its merge. */
export function storedEvent(row: BoundRemoteEvent): RemoteEvent[] {
  if (isLeftBehind(row)) return [];
  const { awaitsMerge: _merge, heldBack: _held, provided: _sent, ...stored } = withoutPairedCopy(row.baseSnapshot);
  const snapshot = baseSnapshotSchema.safeParse(stored);
  const { remoteId, href, etag } = row;
  return snapshot.success ? [{ ...snapshot.data, remoteId, href, etag }] : [];
}

/**
 * The base of the day whose exception `former`, of a copy that follows the Event, has `event` as its next version and
 * whose own series gives it `current` by now. A state without a base was settled while the copy was the source, so its
 * version is what this copy brought; one that is left to a merge holds what it is compared with instead.
 */
function nextDayBase(
  former: BoundRemoteEvent,
  event: RemoteEvent,
  { current, isBrought }: { current: RemoteEventFields | null; isBrought: boolean },
): DayBase {
  const known = dayBaseOf(former);
  const stored = fieldsOf(former);
  let base =
    known ??
    (providedVersion(former) === null
      ? { ...newDayBase([current ?? stored], "series"), brought: { ...stored } }
      : newDayBase([stored], "series"));
  if (hasUnseenDetails(former)) base = withCompletedDetails(base, (fields) => withFirstSeen(fields, event));
  if (isBrought) {
    const compared = comparedFields(former.baseSnapshot, event, { ...fieldsOfDayBase(base) }, true);
    base = withBrought(base, compared, event.fields);
  }
  return withGiven(base, current);
}

/** `base` with the details of `event` that it has none of, since nobody had seen them: they are no change. */
export function withFirstSeen(base: RemoteEventFields, { fields }: Pick<RemoteEvent, "fields">): RemoteEventFields {
  const { name, place, description, url } = fields;
  return {
    ...base,
    name: base.name ?? name,
    place: base.place ?? place,
    description: base.description ?? description,
    url: base.url ?? url,
  };
}

/**
 * The snapshot of `event`, the provider's next version of the copy `former` that follows the Event and has the record
 * `pairedCopy`. `isBrought`: the sync wrote into the space what the provider changed, without the description and the
 * link, so that these fields are no change of the member's that the space has not got.
 */
export function snapshotOfFollowing(
  former: BoundRemoteEvent,
  event: RemoteEvent,
  { pairedCopy, isBrought }: { pairedCopy: PairedCopy | null; isBrought: boolean },
): Record<string, unknown> {
  if (pairedCopy === null) return snapshotOf(event);
  const { base } = pairedCopy;
  if (!isBrought) return withPairedCopy(snapshotOf(event), pairedCopy);
  const { fields } = mergeBoundEventFields(snapshotFields(former.baseSnapshot), base, event.fields);
  return withPairedCopy(snapshotOf(event), {
    ...pairedCopy,
    base: { ...fields, description: base.description, url: base.url },
  });
}

interface FollowingVersion {
  isBrought: boolean;
  isSameVersion: boolean;
  current: RemoteEventFields | null;
  /** The state of the copy's series, for an exception. */
  series: BoundRemoteEvent | null;
}

/**
 * The snapshot of `event`, the next version of the state `row` of a copy that follows the Event. `current` is what the
 * copy's own series gives the day of an exception by now. With `isSameVersion` only the address or the ETag is another,
 * and the state keeps the marks it has.
 */
export function followingSnapshot(
  row: BoundRemoteEvent,
  event: RemoteEvent,
  { isBrought, isSameVersion, current, series }: FollowingVersion,
): Record<string, unknown> {
  const isException = seriesRemoteIdOf(row) !== null;
  let pairedCopy = pairedCopyOf(row);
  if (pairedCopy === null && isBrought && isException && series !== null) pairedCopy = pairedWithSeriesDay(series, row);
  if (pairedCopy !== null && hasUnseenDetails(row)) {
    pairedCopy = { ...pairedCopy, base: withFirstSeen(pairedCopy.base, event) };
  }
  const compared = comparedFields(row.baseSnapshot, event, { ...pairedCopy?.base }, true);
  const former = { ...row, baseSnapshot: { ...row.baseSnapshot, fields: compared } };
  const snapshot = snapshotOfFollowing(former, event, { pairedCopy, isBrought });
  if (!isException) return snapshot;
  const base = isSameVersion ? dayBaseOf(row) : nextDayBase(row, event, { current, isBrought });
  return base === null ? snapshot : withDayBase(snapshot, base);
}

/** The changes of bound space Events that a pass applies. */
type PassChanges = Pick<PreparedPass, "boundOperations">;

/** The remote id of the series the change belongs to, the event itself for a single one. */
export const seriesOf = ({ live: { row } }: BoundChange): string => seriesRemoteIdOf(row) ?? row.remoteId;

/** Whether a day that the space does not have as the member does is to be settled, for the copy is the source. */
export function isToSettle({ row, binding }: LiveBoundEvent): boolean {
  return binding.role === "sourceOfTruth" && dayBaseOf(row) !== null;
}

/** The days of a series, or single Event, that the pass brings a new exception for. */
export function newExceptionDays({ boundOperations }: PassChanges, series: BoundRemoteEvent): Set<string> {
  const days = new Set<string>();
  for (const { target, change } of boundOperations) {
    if (change.kind !== "create" || target.calendarItemId !== series.calendarItemId) continue;
    const { recurrenceId } = change.event.fields;
    if (seriesOf(change) === series.remoteId && recurrenceId !== null) days.add(dayOfStart(recurrenceId));
  }
  return days;
}

/**
 * What the copy's own series gives the day of `event`, an exception of it that this pass reads: the series as the pass
 * leaves it, whichever of the two it applies first. `null` for an exception that names no start.
 */
export function ownSeriesDay({ boundOperations }: PassChanges, series: BoundRemoteEvent, { fields }: RemoteEvent) {
  if (fields.recurrenceId === null) return null;
  let given = fieldsOf(series);
  for (const { change } of boundOperations) {
    const { calendarItemId, remoteId } = change.live.row;
    if (change.kind !== "update" || calendarItemId !== series.calendarItemId || remoteId !== series.remoteId) continue;
    given = change.event.fields;
  }
  return ownSeriesFieldsOn(given, fields.recurrenceId);
}

/**
 * The state `event` takes over from `row`: what was applied last stays the base, so its differences are applied, and a
 * day no pass has settled keeps its base and is still held back, or not offered yet, when it was.
 */
export function takenOver({ goneSince: _former, ...row }: BoundRemoteEvent, event: RemoteEvent): BoundRemoteEvent {
  const { fields, detailsHidden, awaitsMerge, pairedCopy, dayBase, heldBack, unoffered, itemWhenLeft, waited } =
    row.baseSnapshot;
  return {
    ...row,
    remoteId: event.remoteId,
    href: event.href,
    // A push that comes before the pass applied the event reads it first and merges.
    etag: null,
    baseSnapshot: {
      ...snapshotOf(event),
      fields,
      ...(detailsHidden === true ? { detailsHidden } : {}),
      ...(awaitsMerge === true ? { awaitsMerge, provided: { fields: event.fields, etag: event.etag } } : {}),
      ...(pairedCopy === undefined ? {} : { pairedCopy }),
      ...(dayBase === undefined ? {} : { dayBase }),
      ...(heldBack === true ? { heldBack } : {}),
      ...(unoffered === true ? { unoffered } : {}),
      ...(itemWhenLeft === undefined ? {} : { itemWhenLeft }),
      ...(waited === undefined ? {} : { waited }),
    },
  };
}
