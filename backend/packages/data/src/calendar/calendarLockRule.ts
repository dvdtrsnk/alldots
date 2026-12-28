// Which calendar copy writes a locked Event: the one rule, as SQL and, for a sync, as a function beside it.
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
 * As SQL over the facts `f` of a locked Event and a binding `b`: the copy is of the Event itself, not one that was
 * `merged` into it, and, unless the lock is a read-only calendar, lies in the organizer's own calendar.
 */
export const lockedCopySql = (binding: string): string =>
  `NOT ${binding}.merged AND (f.lock = 'readOnlyCalendar' OR ${organizersCalendarSql(binding)})`;

/**
 * As SQL over the same `b`, and `f` outer joined so that an Event without a lock is asked too: the change right of the
 * member through their binding, which is the `sourceOfTruth` (of a meeting others organize only in the organizer's own
 * calendar) or a writable `observer` that is not `merged` and, for a locked Event, has a `lockedCopySql`.
 */
export const lockedChangeSql = (binding: string): string =>
  `(${binding}.role = 'sourceOfTruth'
       AND (f.lock IS DISTINCT FROM 'organizedByOthers' OR ${organizersCalendarSql(binding)})
     OR ${binding}.role = 'observer' AND ${binding}.writable
       AND (f.lock IS NULL AND NOT ${binding}.merged OR ${lockedCopySql(binding)}))`;

/**
 * Whether what such a copy says is taken into the Event: only a writable `observer` that is not `merged`, and, unless
 * the lock is a read-only calendar, only one in the organizer's own calendar. An invitation, or a file somebody
 * imported, can name anybody as its organizer and bring any `SEQUENCE`.
 */
export function followsLockedEvent(
  copy: Pick<SpaceEventBinding, "role" | "writable" | "merged">,
  lock: CalendarLock,
  inOrganizersCalendar: boolean,
): boolean {
  const mayBeBelieved = copy.role === "observer" && copy.writable && !copy.merged;
  return mayBeBelieved && (lock === "readOnlyCalendar" || inOrganizersCalendar);
}
