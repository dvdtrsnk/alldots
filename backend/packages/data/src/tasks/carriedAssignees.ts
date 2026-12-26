import type { PoolClient } from "pg";
import { lockActiveMemberUserIds } from "../tenancy/membershipsStore.js";
import { assigneesOf } from "./taskAssignedHook.js";

/**
 * The `assignees` a new occurrence takes from `value`, those of its series' current task: the ones who are still active
 * members, in the task's order, and no key when none is. A former member stays named on the tasks they finished, and
 * the choke point refuses a create that names one. An open task keeps the same ones when a membership ends.
 *
 * Holds the kept members' membership rows until the transaction ends, so it is called after the items and the
 * `task_recurrence` row are locked. The Tasks database of a personal tenant has no `assignees`, so an occurrence there never gets the key.
 */
export async function carriedAssignees(client: PoolClient, value: unknown): Promise<{ assignees?: string[] }> {
  const named = assigneesOf(value);
  if (named.length === 0) return {};
  const active = await lockActiveMemberUserIds(client, named);
  const assignees = named.filter((userId) => active.has(userId));
  return assignees.length === 0 ? {} : { assignees };
}
