import type { PoolClient } from "pg";
import { getCalendarWriteThrough } from "../../tenancy/membershipsStore.js";
import { getEventSource, lockSourceRows, type SpaceEventBinding } from "../calendarBindingStore.js";
import type { BoundBinding } from "./boundEventSync.js";

/** The Event's source went to another member between its read and its lock; the transaction starts over. */
export class EventSourceMovedError extends Error {}

/**
 * Holds what a sync's write of an Event relies on besides the member's own membership, which the caller holds, and
 * binding, and answers the Event's active source and whether it lets the member change the Event: a source of
 * another member's calendar only while that member's switch is on. It holds the membership of the source's member, then
 * the rows of the Event's sources, ended ones included. An ending holds the same two when it waits for its successor,
 * which may be the member's own binding, so that binding is locked only after them.
 */
export async function lockEventSource(
  client: PoolClient,
  { spaceId, masterEventId, userId }: Pick<BoundBinding, "spaceId" | "masterEventId" | "userId">,
  mode: "share" | "update",
): Promise<{ source: SpaceEventBinding | null; admitsMember: boolean }> {
  const read = await getEventSource(client, spaceId, masterEventId);
  const otherUserId = read?.userId === userId ? null : (read?.userId ?? null);
  const admitsMember =
    otherUserId === null || (await getCalendarWriteThrough(client, spaceId, otherUserId, { lock: "share" }));
  await lockSourceRows(client, spaceId, [masterEventId], mode);
  const source = await getEventSource(client, spaceId, masterEventId);
  if (source !== null && source.userId !== read?.userId) throw new EventSourceMovedError();
  return { source, admitsMember: source === null || admitsMember };
}
