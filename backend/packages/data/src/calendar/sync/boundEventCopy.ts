// What a member's second copy of a bound space Event remembers of the first. The sync pairs the copy beside the one that
// is the Event's source of truth, and the member may be moving the event from that calendar to this one: when the source's
// copy is deleted, this one becomes the source (`boundEventMove.ts`), and what the member changed on the way is what the
// copy differs in from the source's as it was at the pairing. The record is kept in the copy's `base_snapshot`, next to
// the provider's fields, by every version stored while the copy only follows the Event.
import { createHash } from "node:crypto";
import { z } from "zod";
import { dayOfStart } from "../syncedEventFields.js";
import type { CalendarSyncWindow, RemoteEvent, RemoteEventFields } from "./adapter.js";
import { seriesFieldsOnDay } from "./boundEventOverwritten.js";
import { seriesRemoteIdOf } from "./boundEventSync.js";
import { remoteEventFieldsSchema } from "./calendarSyncSchemas.js";
import type { BoundRemoteEvent } from "./calendarSyncStore.js";
import { mergeBoundEventFields } from "./eventMerge.js";
import { baseFieldsOf, REMOTE_EVENT_FIELD_KEYS, snapshotFields, snapshotOf } from "./remoteEventPatch.js";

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

/** The record of an exception of such a copy whose day the source's copy has as `exception`. */
export function pairedWithException(exception: BoundRemoteEvent): PairedCopy {
  return { base: fieldsOf(exception), source: null };
}

/**
 * The record of an exception that `former` is a version of, for a day the source's copy had none of: what its series
 * `master` had there, with what a sync of this copy has brought into the space since. `null` without a record of that.
 */
export function pairedWithSeriesDay(master: BoundRemoteEvent, former: BoundRemoteEvent): PairedCopy | null {
  const series = pairedCopyOf(master);
  const { recurrenceId } = fieldsOf(former);
  if (series === null || recurrenceId === null) return null;
  return { base: { ...seriesFieldsOnDay(series.base, dayOfStart(recurrenceId)), recurrenceId }, source: null };
}

export function pairedCopyOf({ baseSnapshot }: Pick<BoundRemoteEvent, "baseSnapshot">): PairedCopy | null {
  return baseSnapshot.pairedCopy === undefined ? null : pairedCopySchema.parse(baseSnapshot.pairedCopy);
}

export function withPairedCopy(snapshot: Record<string, unknown>, pairedCopy: PairedCopy): Record<string, unknown> {
  return { ...snapshot, pairedCopy };
}

/** The snapshot as the provider's version alone, which is what another version is compared with. */
export function withoutPairedCopy({ pairedCopy: _record, ...snapshot }: Record<string, unknown>) {
  return snapshot;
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
