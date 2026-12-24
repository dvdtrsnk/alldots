import type { ItemUpdateHook } from "../chokePoint/hooks.js";
import { createItemWithClient } from "../chokePoint/itemWrites.js";
import { getSystemTimezone } from "../systemSettings.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import type { ItemRow } from "../types.js";
import type { PoolClient } from "pg";
import { advanceTaskRecurrenceWithClient } from "./advanceTaskRecurrenceWithClient.js";
import { ADVANCING_STATUSES, lockStoredDaysBeforeAdvance } from "./taskOccurrenceFollow.js";
import {
  getTaskRecurrenceBySeriesId,
  updateTaskRecurrenceTemplate,
  type TaskRecurrenceTemplate,
} from "./taskRecurrenceStore.js";

/**
 * A user's or agent's write to a recurring task's current occurrence changes these for the whole series, as editing
 * a repeating task does in other task managers: the template takes the occurrence's new values, so the projection
 * and the next occurrence show them.
 */
const TEMPLATE_KEYS = ["name", "timeFrom", "timeTo", "notifications", "alarm", "flagged", "description"] as const;

/**
 * Setting a recurring occurrence to `done` or `wontDo` advances its series in the same transaction. The choke
 * point already locked the item; the advance locks the series row after it, in a space behind the stored occurrences it
 * needs. Only the current occurrence advances, so repeated or older transitions create nothing and no date gets a second
 * occurrence.
 *
 * Before that, a non-system write naming a template key on the current occurrence of an active series copies the
 * occurrence's stored values of those keys into the series template (`TEMPLATE_KEYS`). That locks the series row, so
 * the stored occurrences the advance needs are locked before it.
 */
export const taskRecurrenceItemUpdateHook: ItemUpdateHook = async ({
  client,
  database,
  item,
  propertiesPatch,
  writer,
}) => {
  if (database.ownerModuleId !== TASKS_MODULE_ID) return;
  if (writer.writerKind !== "system" && TEMPLATE_KEYS.some((key) => Object.hasOwn(propertiesPatch, key))) {
    await lockStoredDaysBeforeAdvance(client, item, propertiesPatch);
    await copyCurrentOccurrenceToTemplate(client, item);
  }
  if (!ADVANCING_STATUSES.includes(propertiesPatch.status)) return;
  await advanceTaskRecurrenceWithClient(
    client,
    { databaseId: item.databaseId, itemId: item.id, timezone: await getSystemTimezone(client) },
    createItemWithClient,
  );
};

/** The choke point holds the item lock; the series row is locked after it (items before `task_recurrence`). */
async function copyCurrentOccurrenceToTemplate(client: PoolClient, item: ItemRow): Promise<void> {
  const seriesId = item.properties.seriesId;
  if (typeof seriesId !== "string" || seriesId === "") return;
  const series = await getTaskRecurrenceBySeriesId(client, seriesId, true);
  if (!series || !series.active || series.itemId !== item.id || series.template === null) return;
  const template = { ...series.template, ...templateValues(item.properties) };
  await updateTaskRecurrenceTemplate(client, seriesId, template);
}

/** Only values of the template's own types; anything else keeps the template's value. */
function templateValues(properties: Record<string, unknown>): Partial<TaskRecurrenceTemplate> {
  const values: Partial<TaskRecurrenceTemplate> = {};
  const text = (value: unknown): value is string | null => value === null || typeof value === "string";
  if (typeof properties.name === "string") values.name = properties.name;
  if (text(properties.timeFrom)) values.timeFrom = properties.timeFrom;
  if (text(properties.timeTo)) values.timeTo = properties.timeTo;
  if (typeof properties.notifications === "boolean") values.notifications = properties.notifications;
  if (typeof properties.alarm === "boolean") values.alarm = properties.alarm;
  if (typeof properties.flagged === "boolean") values.flagged = properties.flagged;
  if (text(properties.description)) values.description = properties.description;
  return values;
}
