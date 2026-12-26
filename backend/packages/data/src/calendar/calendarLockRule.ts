// What a calendar copy that is not the Event's source may write into a locked Event.
import type { SpaceEventBinding } from "./calendarBindingStore.js";
import type { CalendarLock } from "./eventCalendarFactsStore.js";

/**
 * Whether what such a copy says is taken into the Event: only a writable `observer`, of a meeting others organize only
 * one in the organizer's own calendar. The `SEQUENCE` a copy brings decides nothing: whoever can edit it can raise it.
 */
export function followsLockedEvent(
  copy: Pick<SpaceEventBinding, "role" | "writable" | "organizerCalendar">,
  lock: CalendarLock,
): boolean {
  return copy.role === "observer" && copy.writable && (lock !== "organizedByOthers" || copy.organizerCalendar);
}
