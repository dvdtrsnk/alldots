// What a task takes its subtasks along to: the trash (a trashed parent trashes every task below it under one
// `deletedAt`, so one restore brings them back) and completion (a parent set to `done` completes its open subtasks).
import type {
  ItemCascadeExpansion,
  ItemDeletePreLockHook,
  ItemPurgePreLockHook,
  ItemRestorePreLockHook,
  ItemUpdateHook,
  ItemUpdatePreLockHook,
} from "../chokePoint/hooks.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { taskSeriesCascadeExpansion } from "./taskSeriesTrash.js";
import { getTaskTreeDefinitionId, listSubtaskIds, listTaskDescendantIds, lockTaskTreeShared } from "./taskTree.js";

const CLOSED_STATUSES: readonly unknown[] = ["done", "wontDo"];

/**
 * Every task below the root, live or trashed, nearest level first. Delete skips the trashed ones; restore takes those
 * of the root's epoch, so a subtask trashed on its own before its parent stays in the trash.
 */
const taskSubtreeCascadeExpansion: ItemCascadeExpansion = async ({ client, database, root }) => {
  const definitionId = await getTaskTreeDefinitionId(client);
  if (definitionId === null) return [];
  const ids = await listTaskDescendantIds(client, definitionId, root.id);
  const rows = await itemsStore.getItemsByIdsInDatabaseIncludingDeleted(client, database.id, ids);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => byId.get(id) ?? []);
};

/**
 * The instances of the root's recurring series, then the tasks below the root. A task is never both: the tree guard
 * refuses a recurring task in a tree, and a task in a tree cannot start repeating.
 */
export const taskCascadeExpansion: ItemCascadeExpansion = async (context) => [
  ...(await taskSeriesCascadeExpansion(context)),
  ...(await taskSubtreeCascadeExpansion(context)),
];

/**
 * The tree lock in shared mode before the cascade locks its first task, as an edge writer takes it before it locks
 * the tasks of the edge, so the subtasks the cascade collects cannot change under it.
 */
export const taskTreeItemDeletePreLockHook: ItemDeletePreLockHook = ({ client }) => lockTaskTreeShared(client);

export const taskTreeItemRestorePreLockHook: ItemRestorePreLockHook = ({ client }) => lockTaskTreeShared(client);

export const taskTreeItemPurgePreLockHook: ItemPurgePreLockHook = ({ client }) => lockTaskTreeShared(client);

/** The same for a write that completes a task, so the subtasks `taskTreeCompletionHook` completes cannot change. */
export const taskTreeItemUpdatePreLockHook: ItemUpdatePreLockHook = async ({ client, patch }) => {
  if (patch.status === "done") await lockTaskTreeShared(client);
};

/**
 * A task set to `done` from another status completes its live subtasks that are neither `done` nor `wontDo`, as the
 * same writer and on the parent's completion day. Each subtask's own write runs this hook again, so the whole subtree
 * below completes. A parent set back to `notDone` leaves its subtasks as they are.
 */
export const taskTreeCompletionHook: ItemUpdateHook = async ({
  client,
  database,
  item,
  propertiesPatch,
  previous,
  writer,
  humanWriterUserId,
}) => {
  if (database.ownerModuleId !== TASKS_MODULE_ID) return;
  if (propertiesPatch.status !== "done" || previous?.status === "done") return;
  const definitionId = await getTaskTreeDefinitionId(client);
  if (definitionId === null) return;
  const subtasks = await itemsStore.getItemsByIds(client, await listSubtaskIds(client, definitionId, item.id));
  const completedOn = item.properties.completedOn;
  // In id order, the order every writer of several subtasks locks them in.
  for (const subtask of subtasks.sort((a, b) => a.id.localeCompare(b.id))) {
    if (CLOSED_STATUSES.includes(subtask.properties.status)) continue;
    await updateItemWithClient(
      client,
      {
        databaseId: subtask.databaseId,
        itemId: subtask.id,
        propertiesPatch: { status: "done", ...(typeof completedOn === "string" ? { completedOn } : {}) },
      },
      { writer, actingUserId: humanWriterUserId, humanWriterUserId },
    );
  }
};
