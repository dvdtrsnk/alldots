// Closing a task in an Event that lives in another tenant of the user: the task stays, so the Event is named by a
// pointer in the user's personal tenant.
import type { Pool, PoolClient } from "pg";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import { ConflictError } from "../errors.js";
import { inPlace, personalPlace, type MovedItemUser } from "../projectTransfer/locateMovedItem.js";
import {
  deletePointersOfItem,
  listPointedItems,
  upsertPersonalSpaceLink,
} from "../projectTransfer/personalSpaceLinksStore.js";
import { pointerEnds, type PointerEdgeRequest } from "../projectTransfer/pointerEdges.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { clearCompletedInEvent, COMPLETION_POINTER } from "./taskCompletedInEventHook.js";
import { readEventTasks, type EventTasks } from "./taskStateInEvent.js";

/** The relation by which a task was put into an Event, as a pointer names it. */
const HOST_POINTER = { databaseKey: "tasks", relationKey: "hostEvents" } as const;

/**
 * Closes the task of `request.subjectId` in the Event `request.targetId` and answers that Event's tasks. `null`, with
 * nothing written, unless the task and the Event are live and a pointer says the task was put into the Event. Between
 * two shared projects it is refused.
 *
 * A personal task's pointer and status are written in one transaction, the pointer first, so the completion hook adds no
 * edge. A space's task and its pointer are in two tenants: the pointer is committed first and the status after it, and
 * a repeat finishes a stop between them. The write of a pointer in the Event's own tenant holds the Event. A personal
 * task's write is in another tenant than its Event and cannot: a completion may land after the Event is trashed, and
 * is answered as one trashed right after.
 */
export async function completeTaskInMovedEvent(
  pool: Pool,
  user: MovedItemUser,
  request: PointerEdgeRequest,
  status: "done" | "wontDo",
): Promise<EventTasks | null> {
  const { subject, subjectId, target, targetId } = request;
  if (subject.member && target.member) {
    throw new ConflictError("Shared projects cannot be linked", undefined, "item_link_elsewhere");
  }
  const ends = await pointerEnds(pool, user, request);
  if (!ends) return null;
  const readAnswer = () => inPlace(user, target, () => withTransaction(pool, (c) => readEventTasks(c, targetId)));
  // Read before the write too, so that nothing is written for an Event that cannot be answered.
  const before = await readAnswer();
  if (before === null) return null;

  /** The id of the Tasks database, with the task locked; `null` when the task is not live. */
  const lockTask = async (client: PoolClient): Promise<string | null> => {
    const tasks = await getDatabaseByModuleId(client, TASKS_MODULE_ID);
    const task = tasks ? await itemsStore.lockItemById(client, tasks.id, subjectId) : null;
    return tasks && task && !task.deletedAt ? tasks.id : null;
  };
  const isHosted = async (client: PoolClient) =>
    (await listPointedItems(client, subjectId, HOST_POINTER)).includes(targetId);
  /** For an Event of the tenant in scope, held until the commit. */
  const lockLiveEvent = async (client: PoolClient) => {
    const event = (await itemsStore.getItemsByIdsIncludingDeleted(client, [targetId]))[0];
    const locked = event && (await itemsStore.lockItemById(client, event.databaseId, targetId));
    return Boolean(locked && !locked.deletedAt);
  };
  const writeStatus = (client: PoolClient, tasksDatabaseId: string) =>
    updateItemWithClient(
      client,
      { databaseId: tasksDatabaseId, itemId: subjectId, propertiesPatch: { status } },
      { writer: { writerKind: "user" }, actingUserId: user.userId, humanWriterUserId: user.userId },
    );
  const point = async (client: PoolClient) => {
    await deletePointersOfItem(client, subjectId, COMPLETION_POINTER);
    await upsertPersonalSpaceLink(client, { ...ends, metadata: "{}" });
  };
  const inSubject = <T>(run: (client: PoolClient) => Promise<T>) =>
    inPlace(user, subject, () => withTransaction(pool, run));

  let written: boolean;
  if (!subject.member) {
    written = await inSubject(async (client) => {
      const tasksDatabaseId = await lockTask(client);
      if (tasksDatabaseId === null || !(await isHosted(client))) return false;
      await clearCompletedInEvent(client, tasksDatabaseId, subjectId);
      await point(client);
      await writeStatus(client, tasksDatabaseId);
      return true;
    });
  } else {
    written =
      (await inSubject(lockTask)) !== null &&
      (await inPlace(user, personalPlace(user), () =>
        withTransaction(pool, async (client) => {
          if (!(await isHosted(client)) || !(await lockLiveEvent(client))) return false;
          await point(client);
          return true;
        }),
      )) &&
      (await inSubject(async (client) => {
        const tasksDatabaseId = await lockTask(client);
        if (tasksDatabaseId === null) return false;
        await writeStatus(client, tasksDatabaseId);
        // After the status: its hook sees no pointer here and may have added an edge of this tenant.
        await clearCompletedInEvent(client, tasksDatabaseId, subjectId);
        return true;
      }));
  }
  return written ? ((await readAnswer()) ?? before) : null;
}
