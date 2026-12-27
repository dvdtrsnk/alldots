import type { PoolClient } from "pg";
import { scopeMemberUserId } from "../personalValues/personalContext.js";
import { projectPersonalValues } from "../personalValues/personalReads.js";
import { assigneesOf } from "../tasks/taskAssignedHook.js";
import { listSeriesItemIds } from "../tasks/taskRecurrenceStore.js";
import { reminderInputs } from "./timelineRead.js";
import type { CalendarTimelineLookups } from "./timelineLookups.js";
import { TIMELINE_VISIBILITY_KEY } from "./timelineVisibilityKeys.js";
import type { CalendarTimelineEntry } from "./timelineSources.js";

/** The stored items an entry takes the member's values from, the nearest first. Empty for a derived entry. */
function sourceItemIds(entry: CalendarTimelineEntry, seriesTaskIds: ReadonlyMap<string, string>): string[] {
  switch (entry.kind) {
    case "trace":
      return [entry.taskId];
    case "event":
      return "seriesId" in entry ? (entry.overridden ? [entry.id, entry.seriesId] : [entry.seriesId]) : [entry.id];
    case "task": {
      if (!("seriesId" in entry) || entry.overridden) return [entry.id];
      const seriesTaskId = seriesTaskIds.get(entry.seriesId);
      return seriesTaskId === undefined ? [] : [seriesTaskId];
    }
    case "birthday":
    case "holiday":
    case "sleep":
      return [];
  }
}

/**
 * In a space, the entries as the requesting member's own day. A Task entry (a Task, its traces and its occurrences,
 * a virtual occurrence following its series' Task) is kept when the member's `timelineVisibility` of the Task is
 * `shown`, or is empty and the member is among its `assignees` or it has none; a virtual occurrence then carries the member's
 * `notifications` and `alarm` of the series' Task. An Event entry is dropped when the member's value of it is
 * `hidden`: an occurrence item's own value, else its series' value. Without a member in scope, and so in a personal
 * tenant, the entries are returned as they are.
 */
export async function applyMemberDay(
  client: PoolClient,
  entries: CalendarTimelineEntry[],
  lookups: CalendarTimelineLookups,
): Promise<CalendarTimelineEntry[]> {
  const memberId = scopeMemberUserId();
  if (memberId === null) return entries;

  const virtualSeriesIds = entries.flatMap((entry) =>
    entry.kind === "task" && "seriesId" in entry && !entry.overridden ? [entry.seriesId] : [],
  );
  const seriesTaskIds = await listSeriesItemIds(client, virtualSeriesIds);
  const itemIds = [...new Set(entries.flatMap((entry) => sourceItemIds(entry, seriesTaskIds)))];
  const own = new Map(
    (await projectPersonalValues(client, await lookups.itemsByIds(itemIds))).map((item) => [item.id, item.properties]),
  );

  const visibilityOf = (ids: readonly string[]): unknown =>
    ids.map((id) => own.get(id)?.[TIMELINE_VISIBILITY_KEY]).find((value) => value !== undefined);
  /** The member's values of a Task the member's day shows, else `undefined`. */
  const shownTask = (taskId: string): Record<string, unknown> | undefined => {
    const properties = own.get(taskId);
    if (properties === undefined) return undefined;
    const visibility = properties[TIMELINE_VISIBILITY_KEY];
    const assignees = assigneesOf(properties.assignees);
    const shown =
      visibility === "shown" ||
      (visibility !== "hidden" && (assignees.length === 0 || assignees.includes(memberId)));
    return shown ? properties : undefined;
  };

  return entries.flatMap((entry): CalendarTimelineEntry[] => {
    switch (entry.kind) {
      case "event":
        return visibilityOf(sourceItemIds(entry, seriesTaskIds)) === "hidden" ? [] : [entry];
      case "trace":
        return shownTask(entry.taskId) === undefined ? [] : [entry];
      case "task": {
        const [taskId] = sourceItemIds(entry, seriesTaskIds);
        const properties = taskId === undefined ? undefined : shownTask(taskId);
        if (properties === undefined) return [];
        return ["seriesId" in entry && !entry.overridden ? { ...entry, ...reminderInputs("task", properties) } : entry];
      }
      case "birthday":
      case "holiday":
      case "sleep":
        return [entry];
    }
  });
}
