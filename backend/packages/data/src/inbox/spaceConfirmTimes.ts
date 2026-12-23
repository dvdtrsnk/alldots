import { instantToWallClock, wallClockToInstant } from "../calendarTime.js";
import { deriveEventTimeProperties } from "../calendar/eventTime.js";
import { EVENT_TIME_ZONE_PROPERTY_KEY } from "../calendar/syncedEventFields.js";
import { EVENTS_MODULE_ID, TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { prepareTaskWrite } from "../tasks/taskPreWriteTransform.js";

export interface CardZones {
  /** The zone the card's wall-clock times are in. */
  personal: string;
  space: string;
}

/** An Event's times as a confirmation in the personal tenant reads them; a timed one names that zone when it is another. */
function eventTimesInSpace(properties: Record<string, unknown>, zones: CardZones): Record<string, unknown> {
  // `time` is derived again by the write; it is set exactly when the Event has a start.
  const { time, ...read } = deriveEventTimeProperties(null, properties, zones.personal);
  const keepsZone = typeof time === "string" && zones.personal !== zones.space;
  return keepsZone ? { ...read, [EVENT_TIME_ZONE_PROPERTY_KEY]: zones.personal } : read;
}

/**
 * A timed Task's day and times at the same moments in the space's zone, because a Task has no zone of its own. It ends on
 * the day it starts, so an end that is no later time of that day becomes `24:00`. The write then moves an open Task whose
 * day is past in the space to the space's today, as it does everywhere.
 */
async function taskTimesInSpace(
  properties: Record<string, unknown>,
  zones: CardZones,
): Promise<Record<string, unknown>> {
  if (zones.personal === zones.space) return properties;
  // Refuses here what the write would refuse, such as an end before the start, which `24:00` would hide.
  const { date, timeFrom, timeTo } = await prepareTaskWrite({ stored: null, patch: properties });
  if (typeof date !== "string" || typeof timeFrom !== "string") return properties;
  const inSpace = (time: string) =>
    instantToWallClock(wallClockToInstant(date, time, zones.personal).toJSDate(), zones.space);
  const start = inSpace(timeFrom);
  const moved = { ...properties, date: start.date, timeFrom: start.time };
  if (typeof timeTo !== "string") return moved;
  const end = inSpace(timeTo);
  return { ...moved, timeTo: end.date === start.date && end.time > start.time ? end.time : "24:00" };
}

/** The properties of a card's item with its times as the space stores them; days without a time are unchanged. */
export async function withTimesInSpace(
  moduleId: string | null,
  properties: Record<string, unknown>,
  zones: CardZones,
): Promise<Record<string, unknown>> {
  if (moduleId === EVENTS_MODULE_ID) return eventTimesInSpace(properties, zones);
  if (moduleId === TASKS_MODULE_ID) return taskTimesInSpace(properties, zones);
  return properties;
}
