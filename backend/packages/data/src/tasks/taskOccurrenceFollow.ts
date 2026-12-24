// Keeps the stored occurrences of a repeating task in a space following each member's own values of the series, as the
// days that are not stored do: when a member changes a value of the series' current task, and when the series moves onto
// a stored occurrence that has a value of its own. A stored occurrence ahead so has the series' value or another one the
// member set on it, which stays.
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import type { PersonalValueWriteHook } from "../chokePoint/hooks.js";
import { setPersonalValuesWithClient } from "../chokePoint/personalValueOps.js";
import { runAfterCommit } from "../db/pool.js";
import {
  carryChangedMemberValues,
  listMemberValues,
  listPersonalProperties,
} from "../personalValues/memberPropertyValuesStore.js";
import { isSpaceTenant, personalDefault } from "../personalValues/personalContext.js";
import { notifyInvalidation } from "../realtimeHook.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import type { ItemRow } from "../types.js";
import { getTaskRecurrence, getTaskRecurrenceBySeriesId } from "./taskRecurrenceStore.js";

/** The statuses that move a series on from its current task. `wontDo` skips one occurrence; it never ends the series. */
export const ADVANCING_STATUSES: readonly unknown[] = ["done", "wontDo"];

interface SeriesTask {
  id: string;
  databaseId: string;
  seriesId: string;
  occurrenceDate: string;
}

/** A live occurrence of a series other than its current task, locked. */
export interface StoredDay {
  id: string;
  status: string | null;
  occurrenceDate: string | null;
}

/** The task as the current one of its series; `null` for a task of no series and for another occurrence. */
async function asCurrentTask(
  client: PoolClient,
  task: Pick<ItemRow, "id" | "databaseId" | "properties">,
): Promise<SeriesTask | null> {
  const { seriesId, occurrenceDate } = task.properties;
  if (typeof seriesId !== "string" || typeof occurrenceDate !== "string") return null;
  if ((await getTaskRecurrence(client, task.id))?.seriesId !== seriesId) return null;
  return { id: task.id, databaseId: task.databaseId, seriesId, occurrenceDate };
}

/**
 * The live occurrences of the series other than its current task that are open or later than it, locked: a value the
 * member is setting on one is waited for. The current task is left out because the caller holds it, a member's write
 * `FOR SHARE`, as another member's write may at the same time.
 */
async function lockFollowingOccurrences(client: PoolClient, current: SeriesTask): Promise<StoredDay[]> {
  const { rows } = await client.query<{ id: string; status: string | null; occurrence_date: string | null }>(
    `SELECT id, properties->>'status' AS status, properties->>'occurrenceDate' AS occurrence_date FROM items
      WHERE database_id = $1 AND deleted_at IS NULL AND id <> $3
        AND properties->>'seriesId' = $2
        AND (properties->>'status' = 'notDone' OR properties->>'occurrenceDate' > $4)
      ORDER BY id
      FOR NO KEY UPDATE`,
    [current.databaseId, current.seriesId, current.id, current.occurrenceDate],
  );
  return rows.map((row) => ({ id: row.id, status: row.status, occurrenceDate: row.occurrence_date }));
}

/**
 * The occurrences are locked before the `task_recurrence` row, under which occurrences are stored, and read again behind
 * it, so one stored meanwhile is not missed.
 */
async function lockOccurrencesThenSeries(client: PoolClient, current: SeriesTask): Promise<StoredDay[]> {
  await lockFollowingOccurrences(client, current);
  await getTaskRecurrenceBySeriesId(client, current.seriesId, true);
  return lockFollowingOccurrences(client, current);
}

/**
 * For the advance, which holds `task`: in a space the stored occurrences that are open or later than the series' current
 * task, the one the series moves onto among them, then the `task_recurrence` row. Locks nothing in a personal tenant and
 * for a task that is not the current one. The series cannot move onto such a task meanwhile, since a move locks the
 * stored occurrence it goes to.
 */
export async function lockStoredDaysOfSeriesTask(client: PoolClient, task: ItemRow): Promise<StoredDay[]> {
  if (typeof task.properties.seriesId !== "string" || !(await isSpaceTenant(client))) return [];
  const current = await asCurrentTask(client, task);
  return current === null ? [] : lockOccurrencesThenSeries(client, current);
}

/**
 * The locks of `lockStoredDaysOfSeriesTask` for a write that holds `task` and locks the `task_recurrence` row before it
 * reaches the advance; nothing for a patch that does not close the task. `startsFrom` is a day the write may move the
 * series' start back to: the occurrences later than it count.
 */
export async function lockStoredDaysBeforeAdvance(
  client: PoolClient,
  task: ItemRow,
  patch: Record<string, unknown>,
  startsFrom?: string,
): Promise<void> {
  if (!ADVANCING_STATUSES.includes(patch.status)) return;
  const { occurrenceDate } = task.properties;
  const movesBack = startsFrom !== undefined && typeof occurrenceDate === "string" && startsFrom < occurrenceDate;
  await lockStoredDaysOfSeriesTask(
    client,
    movesBack ? { ...task, properties: { ...task.properties, occurrenceDate: startsFrom } } : task,
  );
}

/**
 * After the series moved from `fromItemId` onto an occurrence that was stored before: a value a member had set on it is
 * the series' value from then on, so every other occurrence of `storedDays` that is open or later than it takes the
 * value where the member's was still the one of the task the series left. `storedDays` are those locked before the move
 * and are empty in a personal tenant. Each member whose value changed is told of the occurrence after the commit, as by
 * their own write.
 */
export async function followSeriesMove(
  client: PoolClient,
  move: {
    databaseId: string;
    fromItemId: string;
    to: { id: string; occurrenceDate: string };
    storedDays: readonly StoredDay[];
  },
): Promise<void> {
  const { databaseId, fromItemId, to } = move;
  const itemIds = move.storedDays
    .filter(
      (day) =>
        day.id !== to.id &&
        (day.status === "notDone" || (day.occurrenceDate !== null && day.occurrenceDate > to.occurrenceDate)),
    )
    .map((day) => day.id);
  if (itemIds.length === 0) return;
  for (const { userId, itemId } of await carryChangedMemberValues(client, { fromItemId, toItemId: to.id, itemIds })) {
    runAfterCommit(client, () =>
      notifyInvalidation({
        scope: "item",
        databaseId,
        itemId,
        op: "update",
        updatedAt: new Date().toISOString(),
        userId,
        memberOnly: true,
      }),
    );
  }
}

/**
 * When a member changes own values of the series' current task, every other open occurrence and every later one, which
 * can be opened again, takes the new value where the member's value was still the old one.
 *
 * The series stays on the item until the write ends: every move locks the task it leaves, which the write holds
 * `FOR SHARE`.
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
  if (!database.system || database.ownerModuleId !== TASKS_MODULE_ID) return;
  const changed = Object.keys(values).filter((key) => !isDeepStrictEqual(values[key], previous[key]));
  if (changed.length === 0) return;
  const current = await asCurrentTask(client, item);
  if (current === null) return;
  const occurrenceIds = (await lockOccurrencesThenSeries(client, current)).map((day) => day.id);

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
