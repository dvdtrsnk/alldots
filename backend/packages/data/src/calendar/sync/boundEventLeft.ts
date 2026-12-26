// The version of a copy that follows which the space cannot take now, for a change of the item waits or it is in the
// trash: what is kept of it beside its merge base, and whether there is anything to keep it for (`boundEventSync.ts`).
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { withoutPairedCopy } from "./boundEventCopy.js";
import { getItemById, lockItemById } from "../../chokePoint/itemsStore.js";
import { getSystemTimezone } from "../../systemSettings.js";
import type { ItemRow } from "../../types.js";
import type { SpaceEventBinding } from "../calendarBindingStore.js";
import type { RemoteEvent, RemoteEventFields } from "./adapter.js";
import {
  mergeBaseOfDay,
  waitedFields,
  withoutChosenSince,
  type ChosenFields,
  type DayBase,
  type DayInSpace,
} from "./boundEventDay.js";
import { trashedOccurrenceIds } from "./boundEventOccurrences.js";
import { comparedBaseOf } from "./boundEventPatch.js";
import { pendingPushTo } from "./boundEventDayItems.js";
import { seriesRemoteIdOf, type BoundChange } from "./boundEventSync.js";
import type { SourceVersionRead } from "./boundEventSyncTypes.js";
import { isBoundEventPushSent, listPersonFields } from "./boundEventPushStore.js";
import type { BoundRemoteEvent } from "./calendarSyncStore.js";
import { changedEventFields } from "./eventMerge.js";
import { itemWhenLeftOf, snapshotOf, localEventFields, waitedOf, type LeftVersion } from "./remoteEventPatch.js";

/**
 * The item of a day, live or in the trash, as a version of the member's is compared with it: with its series and what a
 * person wrote last. `null` when there is no item.
 */
export async function dayWithChoices(
  client: PoolClient,
  eventsDatabaseId: string,
  itemId: string,
  { series, privateDetails }: { series: ItemRow; privateDetails: boolean },
): Promise<(DayInSpace & { chosen: ChosenFields }) | null> {
  const item = await getItemById(client, eventsDatabaseId, itemId);
  if (item === null) return null;
  const chosen = await listPersonFields(client, itemId);
  return { item: item.properties, series: series.properties, privateDetails, chosen };
}

export function waitedMark(row: BoundRemoteEvent): Pick<LeftVersion, "waited"> {
  const waited = waitedOf(row);
  return waited === null ? {} : { waited };
}

/**
 * `left`, a version left because a change of the item waits, with what that change had changed. Nothing waits once the
 * trash of the item reached the source's calendar, so then nothing is noted.
 */
export async function whileWaiting(
  client: PoolClient,
  left: LeftVersion,
  {
    item,
    source,
    privateDetails,
    sourceVersionOf,
  }: {
    item: ItemRow;
    source: SpaceEventBinding | null;
    privateDetails: boolean;
    sourceVersionOf: SourceVersionRead | undefined;
  },
): Promise<LeftVersion> {
  const { base, itemWhenLeft } = left;
  if (itemWhenLeft === null || source === null) return left;
  if (item.deletedAt !== null && (await isBoundEventPushSent(client, item.id, source.id))) return left;
  const stored = (await sourceVersionOf?.(source, item)) ?? null;
  const isPrivate = privateDetails || source.privateDetails;
  return { ...left, waited: waitedFields({ item: itemWhenLeft, source: stored, base, privateDetails: isPrivate }) };
}

/** Whether the version has something to write once the item is free, or something to tell its member. */
export function bringsSomething(version: RemoteEventFields, { base, itemWhenLeft, waited }: LeftVersion): boolean {
  if (itemWhenLeft === null) return true;
  const { fields, isKept } = withoutChosenSince(version, { base, itemWhenLeft, now: itemWhenLeft, waited });
  // A value the item has already is none to bring, as one of a detail first seen is.
  const toWrite = new Set(changedEventFields(itemWhenLeft, fields));
  return isKept || changedEventFields(base, fields).some((key) => toWrite.has(key));
}

/**
 * Whether the version has nothing the member's side has not met: its content is that of the version the state holds, or
 * of the one a push found an Event rule refuses.
 */
export function isAlreadyMet(change: BoundChange): boolean {
  if (change.kind !== "update") return false;
  const content = snapshotOf(change.event);
  const { baseSnapshot } = change.live.row;
  return (
    isDeepStrictEqual(content, withoutPairedCopy(baseSnapshot)) || isDeepStrictEqual(content, baseSnapshot.refused)
  );
}

/**
 * The version left once more for a copy that follows and may write no more: it stays left, whatever the binding is by
 * now, while its item is in the trash or a change of it waits for its push to `source`. `null` when no version was left
 * or nothing keeps it from the item, so that it is stored as any version of such a copy.
 */
export async function stillLeft(
  client: PoolClient,
  eventsDatabaseId: string,
  change: Extract<BoundChange, { kind: "update" }>,
  source: SpaceEventBinding | null,
): Promise<LeftVersion | null> {
  const { row } = change.live;
  if (itemWhenLeftOf(row) === null) return null;
  const item = await lockItemById(client, eventsDatabaseId, row.spaceEventId);
  if (item === null) return null;
  const pending = item.deletedAt === null ? await pendingPushTo(client, source, item.id) : null;
  if (item.deletedAt === null && (pending === null || pending.isEnded)) return null;
  return leftOf(client, change, item, false);
}

/** What is left of the change of `item`, live or trashed, which the space cannot take now. */
export async function leftOf(
  client: PoolClient,
  { live: { row }, event }: Exclude<BoundChange, { kind: "cancel" }>,
  item: ItemRow,
  isSource: boolean,
): Promise<LeftVersion> {
  const base = comparedBaseOf(row, event.fields);
  const known = itemWhenLeftOf(row);
  if (known !== null || isSource) return { base, itemWhenLeft: known, ...waitedMark(row) };
  const isException = seriesRemoteIdOf(row) !== null;
  return { base, itemWhenLeft: localEventFields(item.properties, await getSystemTimezone(client), isException) };
}

/**
 * A new exception of a copy that follows, of a day whose item is in the trash: it makes no item. Its state names the
 * trashed one and leaves the version; `null` when the day is not in the trash.
 */
export async function leftOfTrashedDay(
  client: PoolClient,
  eventsDatabaseId: string,
  series: ItemRow,
  exception: { event: RemoteEvent; day: string; base: DayBase; held: BoundRemoteEvent | null },
  waiting: {
    source: SpaceEventBinding | null;
    privateDetails: boolean;
    sourceVersionOf: SourceVersionRead | undefined;
  },
): Promise<{ itemId: string; left: LeftVersion | null } | null> {
  const { event, day, base, held } = exception;
  const [itemId] = await trashedOccurrenceIds(client, eventsDatabaseId, series.id, { day, byStart: true });
  if (itemId === undefined) return null;
  const item = await lockItemById(client, eventsDatabaseId, itemId);
  if (item === null || item.deletedAt === null) return null;
  const { privateDetails } = waiting;
  const inSpace = await dayWithChoices(client, eventsDatabaseId, itemId, { series, privateDetails });
  const found = {
    base: mergeBaseOfDay(event, base, held, inSpace),
    itemWhenLeft: localEventFields(item.properties, await getSystemTimezone(client), true),
  };
  const left = await whileWaiting(client, found, { item, ...waiting });
  return { itemId, left: bringsSomething(event.fields, left) ? left : null };
}
