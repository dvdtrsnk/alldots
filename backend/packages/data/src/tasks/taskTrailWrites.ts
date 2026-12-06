// Writes the trail of a task (`Tasks.sinceTime`) as the Tasks process, outside the user-facing transform.
import type { PoolClient } from "pg";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { trailToStored, type Trail } from "./taskTrail.js";

/** The trail is system-owned; only the Tasks process writes it outside the Tasks transform. */
export const TRAIL_WRITE_OPTIONS = { allowedSystemKeys: ["sinceTime"], systemOwnerProcess: TASKS_MODULE_ID } as const;

/** Replaces the stored trail of a locked task. */
export async function writeTrail(
  client: PoolClient,
  tasksDatabaseId: string,
  taskId: string,
  trail: Trail,
  extra: Record<string, unknown> = {},
  options: Record<string, unknown> = {},
): Promise<void> {
  await updateItemWithClient(
    client,
    {
      databaseId: tasksDatabaseId,
      itemId: taskId,
      propertiesPatch: { ...extra, sinceTime: trailToStored(trail) },
    },
    { ...TRAIL_WRITE_OPTIONS, ...options },
  );
}
