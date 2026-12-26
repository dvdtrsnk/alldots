// Which calendar copy that is not the Event's source writes a locked Event.
import type { SpaceEventBinding } from "./calendarBindingStore.js";
import type { CalendarLock } from "./eventCalendarFactsStore.js";

/**
 * As SQL over the facts `f` of an Event and a binding `b`: the copy's calendar is the own calendar of the organizer the
 * Event's source names. False while the facts name none.
 */
export const organizersCalendarSql = (binding: string): string =>
  `EXISTS (SELECT 1 FROM member_calendar_addresses c
            WHERE c.tenant_id = ${binding}.tenant_id AND c.user_id = ${binding}.user_id
              AND c.calendar_item_id = ${binding}.calendar_item_id AND lower(f.organizer->>'email') = ANY(c.addresses))`;

/**
 * Whether what such a copy says is taken into the Event: only a writable `observer`, and, unless the lock is a
 * read-only calendar, only one in the organizer's own calendar. An invitation, or a file somebody imported, can name
 * anybody as its organizer and bring any `SEQUENCE`.
 */
export function followsLockedEvent(
  copy: Pick<SpaceEventBinding, "role" | "writable">,
  lock: CalendarLock,
  inOrganizersCalendar: boolean,
): boolean {
  return copy.role === "observer" && copy.writable && (lock === "readOnlyCalendar" || inOrganizersCalendar);
}
