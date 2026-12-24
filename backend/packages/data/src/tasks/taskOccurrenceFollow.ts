// Keeps the stored occurrences of a repeating task in a space following each member's own values of the series' current
// task, as the days that are not stored do. Another value the member set on an occurrence itself stays.
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import type { PersonalValueWriteHook } from "../chokePoint/hooks.js";
import { setPersonalValuesWithClient } from "../chokePoint/personalValueOps.js";
import { listMemberValues, listPersonalProperties } from "../personalValues/memberPropertyValuesStore.js";
import { personalDefault } from "../personalValues/personalContext.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getTaskRecurrence, getTaskRecurrenceBySeriesId } from "./taskRecurrenceStore.js";

interface CurrentTask {
  id: string;
  databaseId: string;
  seriesId: string;
  occurrenceDate: string;
}

/**
 * The live occurrences of the series other than its current task that are open or later than it, locked: a value the
 * member is setting on one is waited for. The current task is left out because the write holds it `FOR SHARE`, as another
 * member's write may at the same time.
 */
async function lockFollowingOccurrences(client: PoolClient, current: CurrentTask): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items
      WHERE database_id = $1 AND deleted_at IS NULL AND id <> $3
        AND properties->>'seriesId' = $2
        AND (properties->>'status' = 'notDone' OR properties->>'occurrenceDate' > $4)
      ORDER BY id
      FOR NO KEY UPDATE`,
    [current.databaseId, current.seriesId, current.id, current.occurrenceDate],
  );
  return rows.map((row) => row.id);
}

/**
 * When a member changes own values of the series' current task, every other open occurrence and every later one, which
 * can be opened again, takes the new value where the member's value was still the old one.
 *
 * The occurrences are locked before the `task_recurrence` row, under which occurrences are stored, and read again behind
 * it, so one stored meanwhile is not missed. A rollover does not wait for the current task and can have moved the series
 * by then: the task it created is a later occurrence and takes the change too.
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
  const { seriesId, occurrenceDate } = item.properties;
  if (!database.system || database.ownerModuleId !== TASKS_MODULE_ID) return;
  if (typeof seriesId !== "string" || typeof occurrenceDate !== "string") return;
  const changed = Object.keys(values).filter((key) => !isDeepStrictEqual(values[key], previous[key]));
  if (changed.length === 0) return;
  if ((await getTaskRecurrence(client, item.id))?.seriesId !== seriesId) return;
  const current = { id: item.id, databaseId: database.id, seriesId, occurrenceDate };
  await lockFollowingOccurrences(client, current);
  await getTaskRecurrenceBySeriesId(client, seriesId, true);
  const occurrenceIds = await lockFollowingOccurrences(client, current);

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
      const read = row === undefined ? (personalDefault(property)?.value ?? null) : row.value;
      if (isDeepStrictEqual(read, previous[property.key])) followed[property.key] = values[property.key];
    }
    if (Object.keys(followed).length === 0) continue;
    await setPersonalValuesWithClient(client, { itemId, values: followed }, { writer, actingUserId: userId });
  }
};
