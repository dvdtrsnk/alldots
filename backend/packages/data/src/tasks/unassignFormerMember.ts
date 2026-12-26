import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import { runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { lockOpenTasksAssignedTo } from "../chokePoint/itemsStore.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { withTransaction } from "../db/pool.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { carriedAssignees } from "./carriedAssignees.js";

/**
 * Takes a former member out of `assignees` of the open tasks of the space in scope, whatever their membership is by
 * now. A finished task keeps the name. A task that was theirs alone is then nobody's. Any other former member still
 * named on such a task goes too, for the choke point refuses a write that names one.
 */
export async function unassignFormerMember(client: PoolClient, userId: string): Promise<void> {
  const tasks = await getDatabaseByModuleId(client, TASKS_MODULE_ID);
  if (!tasks) throw new Error("The space has no Tasks database");
  for (const task of await lockOpenTasksAssignedTo(client, tasks.id, userId)) {
    const { assignees = [] } = await carriedAssignees(client, task.assignees);
    await updateItemWithClient(client, {
      databaseId: tasks.id,
      itemId: task.id,
      propertiesPatch: { assignees: assignees.filter((assignee) => assignee !== userId) },
    });
  }
}

/**
 * For the end of a membership in a transaction of another tenant: queues, on its client, the job that does
 * `unassignFormerMember` in the space. The job does nothing for a space that is gone or being deleted.
 */
export async function enqueueFormerMemberUnassign(client: PoolClient, spaceId: string, userId: string): Promise<void> {
  // The job's tenant is the producer's scope; the insert itself touches no tenant's rows.
  await runDetachedAsSystem("former-member-unassign", () =>
    runInTenant(spaceId, () =>
      enqueueJob(
        client,
        CORE_TASK_NAMES.FORMER_MEMBER_UNASSIGN,
        { userId },
        { jobKey: `former-member-unassign:${spaceId}:${userId}` },
      ),
    ),
  );
}

const unassignPayloadSchema = z.strictObject({ userId: z.uuid() });

export async function handleFormerMemberUnassignTask(pool: Pool, payload: unknown): Promise<void> {
  const { userId } = unassignPayloadSchema.parse(payload);
  await withTransaction(pool, (client) => unassignFormerMember(client, userId));
}
