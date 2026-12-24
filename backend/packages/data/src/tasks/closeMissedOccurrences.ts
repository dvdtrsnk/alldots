import type { PoolClient } from "pg";
import { isDeepStrictEqual } from "node:util";
import { createItemWithClient, rolloverTaskWithClient } from "../chokePoint/itemWrites.js";
import { getItemById, lockItemByIdNowait } from "../chokePoint/itemsStore.js";
import { TASK_SERIES_WRITER } from "../chokePoint/writerKind.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { copyItemMemberValues } from "../personalValues/memberPropertyValuesStore.js";
import { withoutSpacePersonalValues } from "../personalValues/personalWriteGuard.js";
import { carriedAssignees } from "./carriedAssignees.js";
import { firstOccurrenceAfter, firstStartOnOrAfter, latestOccurrenceOnOrBefore } from "./nextDueDate.js";
import { getTaskRecurrenceBySeriesId, moveTaskRecurrenceToItem } from "./taskRecurrenceStore.js";

/**
 * Closes an open occurrence of an active series whose next date has arrived as `missed` and stores the series' latest
 * due occurrence: a fixed series' last rule date on or before `today`, a floating series' `today`. The dates between
 * stay virtual. A series that has ended leaves its last occurrence open. A created occurrence takes the assignees of the
 * series' current task and, in a space, every member's own values of it, whichever occurrence is closed. The series moves
 * to the created occurrence unless its current task is the occurrence of a date after `today`.
 */
export async function closeMissedOccurrence(
  client: PoolClient,
  databaseId: string,
  itemId: string,
  today: string,
): Promise<void> {
  const current = await client.query<{ properties: Record<string, unknown> }>(
    "SELECT properties FROM items WHERE database_id = $1 AND id = $2 AND deleted_at IS NULL FOR NO KEY UPDATE",
    [databaseId, itemId],
  );
  const properties = current.rows[0]?.properties;
  if (
    !properties ||
    properties.status !== "notDone" ||
    typeof properties.seriesId !== "string" ||
    typeof properties.occurrenceDate !== "string" ||
    properties.occurrenceDate >= today
  )
    return;
  const series = await getTaskRecurrenceBySeriesId(client, properties.seriesId, true);
  if (!series?.active || !series.anchorDate || !series.template) return;
  const next = firstOccurrenceAfter(
    series.rule,
    properties.occurrenceDate,
    properties.occurrenceDate,
    series.anchorDate,
    series.anchorDate,
  );
  // A series that has ended leaves its last occurrence open, as a one-off task would be.
  if (next === null || next > today) return;
  // A floating series counts from completion, so its missed occurrence is followed by one due today (or the Monday
  // after, when it skips weekends), not by a date its anchor would already have passed.
  const latest =
    series.mode === "floating"
      ? firstStartOnOrAfter(series.rule, today)
      : latestOccurrenceOnOrBefore(series.rule, series.anchorDate, today);
  if (!latest) return;
  const found = await client.query<{ id: string }>(
    `SELECT id FROM items WHERE database_id = $1 AND deleted_at IS NULL
       AND properties->>'seriesId' = $2 AND properties->>'occurrenceDate' = $3 ORDER BY id LIMIT 1`,
    [databaseId, properties.seriesId, latest],
  );
  const existing = found.rows[0] ? await lockItemByIdNowait(client, databaseId, found.rows[0].id) : null;
  if (
    found.rows[0] &&
    (!existing ||
      existing.deletedAt ||
      existing.properties.seriesId !== properties.seriesId ||
      existing.properties.occurrenceDate !== latest)
  ) {
    throw new Error("Latest task occurrence changed during reservation");
  }
  let preserveFuture = false;
  if (!existing) {
    const future = await client.query<{ id: string }>(
      `SELECT id FROM items WHERE database_id = $1 AND id = $2 AND deleted_at IS NULL
         AND properties->>'seriesId' = $3 AND properties->>'occurrenceDate' > $4`,
      [databaseId, series.itemId, properties.seriesId, today],
    );
    const futureId = future.rows[0]?.id;
    if (futureId) {
      const reserved = await lockItemByIdNowait(client, databaseId, futureId);
      if (
        !reserved ||
        reserved.deletedAt ||
        reserved.properties.seriesId !== properties.seriesId ||
        typeof reserved.properties.occurrenceDate !== "string" ||
        reserved.properties.occurrenceDate <= today
      )
        throw new Error("Future task occurrence changed during reservation");
      preserveFuture = true;
    }
  }
  await rolloverTaskWithClient(client, { databaseId, itemId, status: "missed" });
  if (existing) return;
  const template = series.template;
  const previous: unknown = properties.recurrence;
  const preset =
    series.itemId === itemId &&
    typeof previous === "object" &&
    previous !== null &&
    "mode" in previous &&
    previous.mode === series.mode &&
    "rule" in previous &&
    isDeepStrictEqual(previous.rule, series.rule) &&
    "preset" in previous &&
    (previous.preset === "daily" ||
      previous.preset === "weekdays" ||
      previous.preset === "weekly" ||
      previous.preset === "monthly" ||
      previous.preset === "yearly")
      ? previous.preset
      : null;
  const seriesTask =
    series.itemId === itemId ? properties : (await getItemById(client, databaseId, series.itemId))?.properties;
  const created = await createItemWithClient(
    client,
    {
      databaseId,
      properties: await withoutSpacePersonalValues(client, databaseId, {
        ...(template.name === null ? {} : { name: template.name }),
        timeFrom: template.timeFrom,
        timeTo: template.timeTo,
        notifications: template.notifications,
        alarm: template.alarm,
        flagged: template.flagged,
        description: template.description,
        ...(await carriedAssignees(client, seriesTask?.assignees)),
        status: "notDone",
        date: latest,
        seriesId: properties.seriesId,
        occurrenceDate: latest,
        recurrence: { preset, mode: series.mode, rule: series.rule },
      }),
    },
    {
      allowedSystemKeys: ["seriesId", "occurrenceDate", "recurrence"],
      systemOwnerProcess: TASKS_MODULE_ID,
      writer: TASK_SERIES_WRITER,
    },
  );
  if (preserveFuture) await copyItemMemberValues(client, { fromItemId: series.itemId, toItemId: created.id });
  else await moveTaskRecurrenceToItem(client, properties.seriesId, created.id, series.itemId);
}
