// What a member's second copy of a bound space Event remembers of the first. The sync pairs the copy beside the one that
// is the Event's source of truth, and the member may be moving the event from that calendar to this one: when the source's
// copy is deleted, this one becomes the source (`boundEventMove.ts`), and what the member changed on the way is what the
// copy differs in from the source's as it was at the pairing. The record is kept in the copy's `base_snapshot`, next to
// the provider's fields, by every version stored while the copy only follows the Event.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { z } from "zod";
import { dayOfStart, type LocalStart } from "../syncedEventFields.js";
import type { CalendarSyncWindow, RemoteEvent, RemoteEventFields } from "./adapter.js";
import { seriesFieldsOnDay } from "./boundEventOverwritten.js";
import { isLeftBehind, seriesRemoteIdOf, type BoundChange, type LiveBoundEvent } from "./boundEventSync.js";
import type { PreparedPass } from "./calendarSyncPass.js";
import { baseSnapshotSchema, remoteEventFieldsSchema } from "./calendarSyncSchemas.js";
import { listBoundEventRemoteStates, type BoundRemoteEvent } from "./calendarSyncStore.js";
import { mergeBoundEventFields } from "./eventMerge.js";
import {
  baseFieldsOf,
  comparedFields,
  dayBaseOf,
  hasUnseenDetails,
  isHeldBack,
  providedVersion,
  REMOTE_EVENT_FIELD_KEYS,
  snapshotFields,
  snapshotOf,
  withDayBase,
  withSeriesDetails,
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

/** Names the version of the copy: what the provider holds of it, which exceptions it has included. */
export function versionOfCopy({ master, exceptions }: EventCopy): string {
  const versions = [master, ...exceptions].map(({ remoteId, etag, baseSnapshot }) => {
    const fields = snapshotFields(baseSnapshot);
    return JSON.stringify([remoteId, etag, ...REMOTE_EVENT_FIELD_KEYS.map((key) => fields[key] ?? null)]);
  });
  return createHash("sha256").update(versions.sort().join("\n")).digest("hex");
}

export function fieldsOf(state: Pick<BoundRemoteEvent, "baseSnapshot">): RemoteEventFields {
  return baseFieldsOf(snapshotFields(state.baseSnapshot));
}

/** The record of a copy that is paired while `source` is the copy the Event follows. */
export function pairedBeside(source: EventCopy, window: CalendarSyncWindow): PairedCopy {
  return {
    base: fieldsOf(source.master),
    source: { calendarItemId: source.master.calendarItemId, version: versionOfCopy(source), window },
  };
}

/** The days of the series `master` among its calendar's `states` that no pass has settled yet (`withDayBase`). */
export function unsettledDaysOf(master: BoundRemoteEvent, states: readonly BoundRemoteEvent[]): Set<string> {
  const days = new Set<string>();
  for (const state of states) {
    const { recurrenceId } = fieldsOf(state);
    const isOfSeries = seriesRemoteIdOf(state) === master.remoteId;
    if (isOfSeries && dayBaseOf(state) !== null && recurrenceId !== null) days.add(dayOfStart(recurrenceId));
  }
  return days;
}

/** What the space has of an exception of the source's copy: its fields, or the base of a day no pass has settled yet. */
export function settledFieldsOf(exception: Pick<BoundRemoteEvent, "baseSnapshot">): RemoteEventFields {
  return dayBaseOf(exception) ?? fieldsOf(exception);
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
  return { base: baseOfNamedDay(series.base, recurrenceId), source: null };
}

export function pairedCopyOf({ baseSnapshot }: Pick<BoundRemoteEvent, "baseSnapshot">): PairedCopy | null {
  return baseSnapshot.pairedCopy === undefined ? null : pairedCopySchema.parse(baseSnapshot.pairedCopy);
}

export function withPairedCopy(snapshot: Record<string, unknown>, pairedCopy: PairedCopy): Record<string, unknown> {
  return { ...snapshot, pairedCopy };
}

/**
 * The snapshot as the provider's version alone, which is what another version is compared with: without the record of the
 * other copy and without the marks of a named day (`withDayBase`) and of a restored one (`withSentRestore`).
 */
export function withoutPairedCopy(marked: Record<string, unknown>): Record<string, unknown> {
  const { pairedCopy: _record, dayBase: _named, sentRestore: _restored, ...snapshot } = marked;
  return snapshot;
}

/**
 * The version a state holds, without what the sync marked it with: a bound remote event whose binding ended comes back
 * from it, and an exception that is held back is offered again, when the provider sent nothing newer. One that waits
 * for its merge comes back as the provider sent it, not with the fields it is to be merged against.
 */
export function restoredEvent(row: BoundRemoteEvent): RemoteEvent[] {
  return storedEvent(row).map((event) => ({ ...event, ...providedVersion(row) }));
}

/** `restoredEvent` with the fields the state stores, which are the merge base of one that waits for its merge. */
export function storedEvent(row: BoundRemoteEvent): RemoteEvent[] {
  if (isLeftBehind(row)) return [];
  const { awaitsMerge: _merge, heldBack: _held, provided: _sent, ...stored } = withoutPairedCopy(row.baseSnapshot);
  const snapshot = baseSnapshotSchema.safeParse(stored);
  const { remoteId, href, etag } = row;
  return snapshot.success ? [{ ...snapshot.data, remoteId, href, etag }] : [];
}

/** What the series with the fields `series` gives the day of an exception that starts there at `recurrenceId`. */
export function baseOfNamedDay(series: RemoteEventFields, recurrenceId: LocalStart): RemoteEventFields {
  return { ...seriesFieldsOnDay(series, dayOfStart(recurrenceId)), recurrenceId };
}

/**
 * `snapshot`, that of `event`, the next version of the exception `former` of a copy that follows the Event, with the mark
 * of `former` when that has one. What the sync brought into the space (`isBrought`) is from then on in the base too; the
 * description and the link never are, for a copy that follows keeps its own.
 */
export function withKeptDayBase(
  snapshot: Record<string, unknown>,
  former: BoundRemoteEvent,
  event: RemoteEvent,
  isBrought: boolean,
): Record<string, unknown> {
  const marked = dayBaseOf(former);
  if (marked === null) return snapshot;
  const base = hasUnseenDetails(former) ? withFirstSeen(marked, event) : marked;
  if (!isBrought) return withDayBase(snapshot, base);
  const compared = comparedFields(former.baseSnapshot, event, { ...base }, true);
  const { fields } = mergeBoundEventFields(compared, base, event.fields);
  return withDayBase(snapshot, { ...fields, description: base.description, url: base.url });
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

/** The snapshot of `event`, the next version of the state `row` of a copy that follows the Event. */
export async function followingSnapshot(
  client: PoolClient,
  row: BoundRemoteEvent,
  event: RemoteEvent,
  isBrought: boolean,
): Promise<Record<string, unknown>> {
  let pairedCopy = pairedCopyOf(row);
  const seriesRemoteId = seriesRemoteIdOf(row);
  if (pairedCopy === null && isBrought && seriesRemoteId !== null) {
    const [master] = await listBoundEventRemoteStates(client, [row.calendarItemId], [seriesRemoteId]);
    pairedCopy = master === undefined ? null : pairedWithSeriesDay(master, row);
  }
  if (pairedCopy !== null && hasUnseenDetails(row)) {
    pairedCopy = { ...pairedCopy, base: withFirstSeen(pairedCopy.base, event) };
  }
  const compared = comparedFields(row.baseSnapshot, event, { ...pairedCopy?.base }, true);
  const former = { ...row, baseSnapshot: { ...row.baseSnapshot, fields: compared } };
  const snapshot = snapshotOfFollowing(former, event, { pairedCopy, isBrought });
  return withKeptDayBase(snapshot, row, event, isBrought);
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
  return baseOfNamedDay(given, fields.recurrenceId);
}

/** The base of the day whose exception this pass deleted and gives the item `itemId` anew, under another remote id. */
export function replacedDayBase(
  { boundOperations }: PassChanges,
  calendarItemId: string,
  itemId: string,
): RemoteEventFields | null {
  const replaced = boundOperations.find(
    ({ change: { kind, live } }) =>
      kind === "cancel" && live.row.calendarItemId === calendarItemId && live.row.spaceEventId === itemId,
  );
  return replaced === undefined ? null : dayBaseOf(replaced.change.live.row);
}

/**
 * Whether `event`, an exception of the bound `series` completed with the details of `seriesVersion`, is the version that
 * its state `row` holds back for that series. Another address or ETag alone is no other version.
 */
export function isHeldVersion(
  row: BoundRemoteEvent | undefined,
  series: BoundRemoteEvent,
  event: RemoteEvent,
  seriesVersion: Record<string, unknown>,
): boolean {
  if (row === undefined || !isHeldBack(row) || row.spaceEventId !== series.spaceEventId) return false;
  return restoredEvent(row).some((held) =>
    isDeepStrictEqual(snapshotOf(withSeriesDetails(held, seriesVersion)), snapshotOf(event)),
  );
}

/**
 * The state `event` takes over from `row`: what was applied last stays the base, so its differences are applied, and a
 * day that the space does not have as the member does stays marked with its own.
 */
export function takenOver({ goneSince: _former, ...row }: BoundRemoteEvent, event: RemoteEvent): BoundRemoteEvent {
  const { fields, detailsHidden, awaitsMerge, pairedCopy, dayBase } = row.baseSnapshot;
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
    },
  };
}
