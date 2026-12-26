// Who may change the calendar fields of a locked Event of a space, and what a reader is told of it.
import { organizersCalendarSql } from "./calendarLockRule.js";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { currentTenantScope } from "@alldots/shared";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { withTransaction } from "../db/pool.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "./eventOccurrenceId.js";
import { assertSpaceScope } from "./calendarSpaceScope.js";
import { CALENDAR_LOCKS, type CalendarLock } from "./eventCalendarFactsStore.js";

/**
 * The rule as SQL over the facts `f` of an Event and a binding `b` of the acting member: their own active binding that
 * is the `sourceOfTruth` (of a meeting organized by others only in the organizer's own calendar), or a writable
 * `observer` of the Event itself that, unless the lock is a read-only calendar, lies in that calendar.
 */
export const ALLOWS_CHANGE_SQL = `b.state = 'active' AND (b.role = 'sourceOfTruth' AND (f.lock <> 'organizedByOthers' OR ${organizersCalendarSql("b")})
  OR b.role = 'observer' AND b.writable AND NOT b.merged
     AND (f.lock = 'readOnlyCalendar' OR ${organizersCalendarSql("b")}))`;

const lockRow = z.object({ id: z.uuid(), lock: z.enum(CALENDAR_LOCKS) });

/**
 * For a member of the space: the items among `itemIds` whose Event is locked and that they may not change, with
 * the lock; an occurrence item has its series' one. One query for the whole page. Empty without a user.
 */
export async function listCalendarLocks(
  client: Pool | PoolClient,
  spaceId: string,
  userId: string | null | undefined,
  itemIds: readonly string[],
): Promise<Map<string, CalendarLock>> {
  assertSpaceScope(spaceId);
  if (userId == null || itemIds.length === 0) return new Map();
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT i.id, f.lock FROM items i
       JOIN event_calendar_facts f
         ON f.tenant_id = i.tenant_id AND f.event_id::text = coalesce(i.properties->>$4, i.id::text)
      WHERE i.id = ANY($2::uuid[]) AND f.lock IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM space_event_bindings b
                          JOIN tenant_memberships m ON m.tenant_id = b.tenant_id AND m.user_id = b.user_id
                         WHERE b.tenant_id = $1 AND b.event_id = f.event_id AND b.user_id = $3
                           AND m.state = 'active' AND m.role IN ('owner', 'editor') AND ${ALLOWS_CHANGE_SQL})`,
    [spaceId, itemIds, userId, EVENT_SERIES_ID_PROPERTY_KEY],
  );
  return new Map(
    rows.map((raw) => {
      const row = lockRow.parse(raw);
      return [row.id, row.lock];
    }),
  );
}

/** The space in scope, where a read of Events says which the reader may not change; `null` in any other scope. */
export function calendarLocksSpace(): string | null {
  const scope = currentTenantScope();
  return scope?.kind === "tenant" && scope.member !== undefined ? scope.tenantId : null;
}

/**
 * The items as a read answers them: in a space, each Event carries `calendarLock`, `null` when the reader may change its
 * calendar fields.
 */
export async function withCalendarLocks<T extends { id: string; databaseId: string }>(
  pool: Pool,
  userId: string,
  items: readonly T[],
): Promise<(T & { calendarLock?: CalendarLock | null })[]> {
  const spaceId = calendarLocksSpace();
  if (spaceId === null) return [...items];
  return withTransaction(pool, async (client) => {
    const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
    const eventIds = items.filter((item) => item.databaseId === events?.id).map((item) => item.id);
    const locks = await listCalendarLocks(client, spaceId, userId, eventIds);
    return items.map((item) =>
      item.databaseId === events?.id ? { ...item, calendarLock: locks.get(item.id) ?? null } : item,
    );
  });
}
