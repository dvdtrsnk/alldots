// The version of a copy that follows which the space cannot take now, for a change of the item waits or it is in the
// trash: what is kept of it beside its merge base, and whether there is anything to keep it for (`boundEventSync.ts`).
import type { PoolClient } from "pg";
import { getSystemTimezone } from "../../systemSettings.js";
import type { ItemRow } from "../../types.js";
import type { SpaceEventBinding } from "../calendarBindingStore.js";
import type { RemoteEventFields } from "./adapter.js";
import { waitedFields, withoutChosenSince } from "./boundEventDay.js";
import { comparedBaseOf } from "./boundEventPatch.js";
import { seriesRemoteIdOf, type BoundChange } from "./boundEventSync.js";
import type { SourceVersionRead } from "./boundEventSyncTypes.js";
import type { BoundRemoteEvent } from "./calendarSyncStore.js";
import { changedEventFields } from "./eventMerge.js";
import { itemWhenLeftOf, localEventFields, waitedOf, type LeftVersion } from "./remoteEventPatch.js";

export function waitedMark(row: BoundRemoteEvent): Pick<LeftVersion, "waited"> {
  const waited = waitedOf(row);
  return waited === null ? {} : { waited };
}

/** `left`, a version left because a change of the item waits, with what that change had changed. */
export async function whileWaiting(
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
  const stored = (await sourceVersionOf?.(source, item)) ?? null;
  const isPrivate = privateDetails || source.privateDetails;
  return { ...left, waited: waitedFields({ item: itemWhenLeft, source: stored, base, privateDetails: isPrivate }) };
}

/** Whether the version has something to write once the item is free, or something to tell its member. */
export function bringsSomething(version: RemoteEventFields, { base, itemWhenLeft, waited }: LeftVersion): boolean {
  if (itemWhenLeft === null || waited === undefined) return true;
  const { fields, isKept } = withoutChosenSince(version, { base, itemWhenLeft, now: itemWhenLeft, waited });
  // A value the item has already is none to bring, as one of a detail first seen is.
  const toWrite = new Set(changedEventFields(itemWhenLeft, fields));
  return isKept || changedEventFields(base, fields).some((key) => toWrite.has(key));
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
