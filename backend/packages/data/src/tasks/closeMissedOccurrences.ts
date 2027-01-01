import { DateTime } from "luxon";
import type { PoolClient } from "pg";
import { isDeepStrictEqual } from "node:util";
import { createItemWithClient, rolloverTaskWithClient } from "../chokePoint/itemWrites.js";
import { lockItemByIdNowait } from "../chokePoint/itemsStore.js";
import { TASK_SERIES_WRITER } from "../chokePoint/writerKind.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { copyItemMemberValues } from "../personalValues/memberPropertyValuesStore.js";
import { withoutSpacePersonalValues } from "../personalValues/personalWriteGuard.js";
import { copyCarriedRelationEdges } from "./advanceTaskRecurrenceWithClient.js";
import { carriedAssignees } from "./carriedAssignees.js";
import { firstOccurrenceAfter, firstStartOnOrAfter, latestOccurrenceOnOrBefore } from "./nextDueDate.js";
import {
  findSeriesOccurrence,
  getTaskRecurrenceBySeriesId,
  getTaskRecurrenceSkippedDates,
  moveTaskRecurrenceToItem,
} from "./taskRecurrenceStore.js";

/**
 * Closes an open occurrence of an active series whose next date has arrived as `missed` and stores the series' latest
 * due occurrence: a fixed series' last rule date on or before `today`, a floating series' `today`. The dates between
 * stay virtual. A date the series skips stores nothing: a fixed series goes back to the last date it does not skip, and
 * while there is none after the open occurrence, or a floating series skips today, that one stays open. A series that
 * has ended leaves its last occurrence open. A created occurrence takes the assignees of the series' current task, its
 * `project`, `people` and `files` edges with their metadata, except those to an item in the trash, and, in a space,
 * every member's own values of it, whichever occurrence is closed. The series moves to the created occurrence unless
 * its current task is the occurrence of a date after `today`. Before it creates one it locks the current task with
 * `NOWAIT`: a member may hold that task and wait for this occurrence or the series.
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
  let latest =
    series.mode === "floating"
      ? firstStartOnOrAfter(series.rule, today)
      : latestOccurrenceOnOrBefore(series.rule, series.anchorDate, today);
  if (!latest) return;
  const skippedDates = await getTaskRecurrenceSkippedDates(client, properties.seriesId);
  let found = await findSeriesOccurrence(client, databaseId, properties.seriesId, latest);
  while (found === null && skippedDates.has(latest)) {
    if (series.mode === "floating") return;
    const before = DateTime.fromISO(latest, { zone: "utc" }).minus({ days: 1 }).toFormat("yyyy-MM-dd");
    latest = latestOccurrenceOnOrBefore(series.rule, series.anchorDate, before);
    if (latest === null || latest <= properties.occurrenceDate) return;
    found = await findSeriesOccurrence(client, databaseId, properties.seriesId, latest);
    // The series would have no open occurrence to go on from.
    if (found !== null && found.status !== "notDone") return;
  }
  const existing = found ? await lockItemByIdNowait(client, databaseId, found.id) : null;
  if (
    found &&
    (!existing ||
      existing.deletedAt ||
      existing.properties.seriesId !== properties.seriesId ||
      existing.properties.occurrenceDate !== latest)
  ) {
    throw new Error("Latest task occurrence changed during reservation");
  }
  // Held until this transaction ends, so a member's change of own values on the series' current task is either committed
  // and copied below or made after this rollover.
  const seriesTask =
    existing || series.itemId === itemId ? null : await lockItemByIdNowait(client, databaseId, series.itemId);
  const preserveFuture =
    seriesTask !== null &&
    !seriesTask.deletedAt &&
    seriesTask.properties.seriesId === properties.seriesId &&
    typeof seriesTask.properties.occurrenceDate === "string" &&
    seriesTask.properties.occurrenceDate > today;
  await rolloverTaskWithClient(client, { databaseId, itemId, status: "missed" });
  if (existing) return;
  const carriedFrom = seriesTask ?? { id: itemId, properties };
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
        ...(await carriedAssignees(client, carriedFrom.properties.assignees)),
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
  await copyCarriedRelationEdges(client, databaseId, carriedFrom.id, created.id);
}
