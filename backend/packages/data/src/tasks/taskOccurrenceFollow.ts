// Keeps the stored open occurrences of a repeating task in a space following each member's own values of the series'
// current task, as the days that are not stored do. A value the member set on an occurrence itself stays.
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import type { PersonalValueWriteHook } from "../chokePoint/hooks.js";
import { setPersonalValuesWithClient } from "../chokePoint/personalValueOps.js";
import { listMemberValues, listPersonalProperties } from "../personalValues/memberPropertyValuesStore.js";
import { personalDefault } from "../personalValues/personalContext.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getTaskRecurrence } from "./taskRecurrenceStore.js";

/**
 * The live open occurrences of the series other than its current task, locked: a value the member is setting on one is
 * waited for. The write itself holds the current task `FOR SHARE`, as another member's write may at the same time.
 */
async function lockOtherOpenOccurrences(
  client: PoolClient,
  databaseId: string,
  seriesId: string,
  currentTaskId: string,
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items
      WHERE database_id = $1 AND deleted_at IS NULL AND id <> $3
        AND properties->>'seriesId' = $2 AND properties->>'status' = 'notDone'
      ORDER BY id
      FOR NO KEY UPDATE`,
    [databaseId, seriesId, currentTaskId],
  );
  return rows.map((row) => row.id);
}

/**
 * When a member changes own values of the series' current task, every other open occurrence where the member's value
 * was still the old one takes the new one. The occurrences are locked before the `task_recurrence` row, under which
 * occurrences are stored, and read again behind it, so one stored meanwhile is not missed.
 */
export const seriesTaskFollowPersonalWriteHook: PersonalValueWriteHook = async ({
  client,
  database,
  item,
  userId,
  writer,
  values,
  previous,
}) => {
  const { seriesId } = item.properties;
  if (!database.system || database.ownerModuleId !== TASKS_MODULE_ID || typeof seriesId !== "string") return;
  const changed = Object.keys(values).filter((key) => !isDeepStrictEqual(values[key], previous[key]));
  if (changed.length === 0) return;
  if ((await getTaskRecurrence(client, item.id))?.seriesId !== seriesId) return;
  await lockOtherOpenOccurrences(client, database.id, seriesId, item.id);
  if ((await getTaskRecurrence(client, item.id, true))?.seriesId !== seriesId) return;
  const occurrenceIds = await lockOtherOpenOccurrences(client, database.id, seriesId, item.id);

  const properties = (await listPersonalProperties(client, [database.id])).filter(({ key }) => changed.includes(key));
  const own = await listMemberValues(
    client,
    userId,
    occurrenceIds,
    properties.map((property) => property.id),
  );
  for (const itemId of occurrenceIds) {
    const followed: Record<string, unknown> = {};
    for (const property of properties) {
      const row = own.find((entry) => entry.itemId === itemId && entry.propertyId === property.id);
      const current = row === undefined ? (personalDefault(property)?.value ?? null) : row.value;
      if (isDeepStrictEqual(current, previous[property.key])) followed[property.key] = values[property.key];
    }
    if (Object.keys(followed).length === 0) continue;
    await setPersonalValuesWithClient(client, { itemId, values: followed }, { writer, actingUserId: userId });
  }
};
