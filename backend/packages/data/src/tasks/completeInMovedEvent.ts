// Closing a task in an Event that lives in another tenant of the user: the task stays, so the Event is named by a
// pointer beside it.
import type { Pool } from "pg";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import { inPlace, type MovedItemUser } from "../projectTransfer/locateMovedItem.js";
import { listPointedItems, upsertPersonalSpaceLink } from "../projectTransfer/personalSpaceLinksStore.js";
import { pointerEnds, type PointerEdgeRequest } from "../projectTransfer/pointerEdges.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { clearCompletedInEvent } from "./taskCompletedInEventHook.js";
import { readEventTasks, type EventTasks } from "./taskStateInEvent.js";

/** The relation by which a task was put into an Event, as a pointer names it. */
const HOST_POINTER_KEY = "hostEvents";

/**
 * Closes the task of `request.subjectId` in the Event `request.targetId` and answers that Event's tasks. The pointer
 * and the status are written in one transaction of the task's tenant, the pointer first, so the completion hook adds no
 * edge of its own. `null`, with nothing written, unless the tenant is the personal one, the task and the Event are live
 * and a pointer says the task was put into the Event.
 */
export async function completeTaskInMovedEvent(
  pool: Pool,
  user: MovedItemUser,
  request: PointerEdgeRequest,
  status: "done" | "wontDo",
): Promise<EventTasks | null> {
  const { subject, subjectId, target, targetId } = request;
  if (subject.member !== null) return null;
  const ends = await pointerEnds(pool, user, request);
  if (!ends) return null;
  // Read before the write, so that nothing is written for an Event that cannot be answered.
  const eventTasks = await inPlace(user, target, () =>
    withTransaction(pool, (client) => readEventTasks(client, targetId)),
  );
  if (eventTasks === null) return null;
  const written = await inPlace(user, subject, () =>
    withTransaction(pool, async (client) => {
      const tasks = await getDatabaseByModuleId(client, TASKS_MODULE_ID);
      const task = tasks ? await itemsStore.lockItemById(client, tasks.id, subjectId) : null;
      if (!tasks || !task || task.deletedAt) return false;
      if (!(await listPointedItems(client, subjectId, HOST_POINTER_KEY)).includes(targetId)) return false;
      await clearCompletedInEvent(client, tasks.id, subjectId);
      await upsertPersonalSpaceLink(client, { ...ends, metadata: "{}" });
      await updateItemWithClient(
        client,
        { databaseId: tasks.id, itemId: subjectId, propertiesPatch: { status } },
        { writer: { writerKind: "user" }, actingUserId: user.userId, humanWriterUserId: user.userId },
      );
      return true;
    }),
  );
  return written ? eventTasks : null;
}
