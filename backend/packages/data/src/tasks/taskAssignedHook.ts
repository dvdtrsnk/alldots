import type { PoolClient } from "pg";
import { z } from "zod";
import { currentActingUserId } from "@alldots/shared";
import type { ItemCreateHook, ItemUpdateHook } from "../chokePoint/hooks.js";
import { writeNotification } from "../notifications/notify.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getSpaceProject } from "../tenancy/spaceProfilesStore.js";

const ASSIGNEES_KEY = "assignees";

/** The name of a task has no maximum length, and a push that carries this notification has one. */
const NAME_MAX_CHARACTERS = 120;

/** Cut by code points, so an emoji of two UTF-16 units is never halved. */
function capped(name: string): string {
  return Array.from(name).slice(0, NAME_MAX_CHARACTERS).join("");
}

const assigneesSchema = z.array(z.uuid()).nullable();

export function assigneesOf(value: unknown): readonly string[] {
  return assigneesSchema.parse(value ?? null) ?? [];
}

async function assignerName(client: PoolClient, userId: string): Promise<string> {
  const { rows } = await client.query<{ display_name: string | null; email: string }>(
    "SELECT display_name, email FROM users WHERE id = $1",
    [userId],
  );
  const row = rows[0];
  if (!row) throw new Error("The member who assigned a task has no account");
  return row.display_name ?? row.email;
}

/**
 * Writes `task_assigned` to each member of `added` other than the acting one, in the write's own transaction and in
 * the tenant of the task. The task's version makes the notification of this write distinct from an earlier one the
 * same member got after being removed and added again.
 */
async function notifyAssigned(
  client: PoolClient,
  task: { id: string; version: string; properties: Record<string, unknown> },
  added: readonly string[],
): Promise<void> {
  const writer = currentActingUserId();
  // A write of no member (a system write) has no assigner to name.
  if (writer === null) return;
  const recipients = added.filter((userId) => userId !== writer);
  if (recipients.length === 0) return;
  const assigner = capped(await assignerName(client, writer));
  const name = typeof task.properties.name === "string" ? capped(task.properties.name) : null;
  // A task of a shared project says which one: the recipient has it apart from their own.
  const project = await getSpaceProject(client);
  for (const userId of recipients) {
    await writeNotification(client, {
      userId,
      kind: "task_assigned",
      titleParams: { assigner },
      bodyKey: project ? "notification.task_assigned.projectBody" : "notification.task_assigned.body",
      bodyParams: { task: name, ...(project ? { project: capped(project.name) } : {}) },
      linkHref: `?page=task&id=${task.id}`,
      sourceTable: "items",
      sourceId: task.id,
      transitionInstance: task.version,
      // The title names the assigner, so the erasure of their account finds the notification by this id.
      payload: { assignerUserId: writer },
    });
  }
}

/**
 * A task created with assignees tells each of them who is not its creator. An occurrence the Tasks module stores tells
 * nobody: its assignees are those of the series, carried over.
 */
export const taskAssignedCreateHook: ItemCreateHook = async ({ client, database, item, properties, writer }) => {
  if (database.ownerModuleId !== TASKS_MODULE_ID || writer.systemProcess === "taskSeries") return;
  await notifyAssigned(client, item, assigneesOf(properties[ASSIGNEES_KEY]));
};

/** A write that adds members to `assignees` tells each added member who is not the writer. */
export const taskAssignedUpdateHook: ItemUpdateHook = async ({ client, database, item, propertiesPatch, previous }) => {
  if (database.ownerModuleId !== TASKS_MODULE_ID || !Object.hasOwn(propertiesPatch, ASSIGNEES_KEY)) return;
  const before = new Set(assigneesOf(previous?.[ASSIGNEES_KEY]));
  await notifyAssigned(
    client,
    item,
    assigneesOf(item.properties[ASSIGNEES_KEY]).filter((userId) => !before.has(userId)),
  );
};
