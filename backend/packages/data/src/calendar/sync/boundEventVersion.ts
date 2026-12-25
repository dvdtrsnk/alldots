import type { PoolClient } from "pg";
import { getItemById } from "../../chokePoint/itemsStore.js";
import type { BoundChange } from "./boundEventSync.js";

/** Whether the change brings a later `SEQUENCE` of the meeting than the space Event has. */
export async function isNewerVersion(
  client: PoolClient,
  eventsDatabaseId: string,
  masterEventId: string,
  change: BoundChange,
): Promise<boolean> {
  if (change.kind === "cancel" || typeof change.event.sequence !== "number") return false;
  const stored = (await getItemById(client, eventsDatabaseId, masterEventId))?.properties.icalSequence;
  return typeof stored === "number" && change.event.sequence > stored;
}
