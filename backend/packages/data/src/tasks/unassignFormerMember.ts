import type { PoolClient } from "pg";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { lockOpenTasksAssignedTo } from "../chokePoint/itemsStore.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { runInSpaceOfEndedMembership } from "../db/pool.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { carriedAssignees } from "./carriedAssignees.js";

async function unassignInSpace(client: PoolClient, userId: string): Promise<void> {
  const tasks = await getDatabaseByModuleId(client, TASKS_MODULE_ID);
  if (!tasks) throw new Error("The space has no Tasks database");
  for (const task of await lockOpenTasksAssignedTo(client, tasks.id, userId)) {
    // The membership has ended, so the user is among those left out.
    const { assignees = [] } = await carriedAssignees(client, task.assignees);
    await updateItemWithClient(client, {
      databaseId: tasks.id,
      itemId: task.id,
      propertiesPatch: { assignees },
    });
  }
}

/**
 * Takes a former member out of `assignees` of the open tasks of a space, in the transaction that ended their
 * membership, after the membership rows are locked. A finished task keeps the name. A task that was theirs alone is
 * then nobody's.
 */
export async function unassignFormerMember(client: PoolClient, spaceId: string, userId: string): Promise<void> {
  await runInSpaceOfEndedMembership(client, spaceId, () => unassignInSpace(client, userId));
}
