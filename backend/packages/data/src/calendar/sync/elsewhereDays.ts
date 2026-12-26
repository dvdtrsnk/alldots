// The owner's side of a day that stayed in another project while its series is bound to the owner's calendar. The day's
// item keeps its own state and push; the series' remote state is the bound one, and the series item is in the space.
import type { PoolClient } from "pg";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { EVENT_EXCEPTION_DATES_PROPERTY_KEY, EVENT_RECURRENCE_RULE_PROPERTY_KEY } from "../syncedEventKeys.js";
import { dayOfStart } from "../syncedEventFields.js";
import type { ItemRow } from "../../types.js";
import {
  getEventRemoteState,
  listBoundEventRemoteStates,
  type BoundRemoteEvent,
  type CalendarSyncIds,
  type StoredRemoteEvent,
} from "./calendarSyncStore.js";
import { getItemById } from "../../chokePoint/itemsStore.js";
import { seriesRemoteIdOf } from "./boundEventSync.js";
import { baseFieldsOf, snapshotFields } from "./remoteEventPatch.js";

/** The key of one day of a series among `listOwnDaysElsewhere`. */
export const dayKey = (seriesId: string, day: string): string => `${seriesId}\n${day}`;

/** Which days of the bound series in `masters` have an item of their own in this tenant. */
export async function listOwnDaysElsewhere(
  client: PoolClient,
  eventsDatabaseId: string,
  masters: readonly BoundRemoteEvent[],
): Promise<Set<string>> {
  const { rows } = await client.query<{ series_id: string; day: string }>(
    `SELECT properties->>$3 AS series_id,
            coalesce(properties->>'occurrenceDate', left(properties->>'recurrenceId', 10)) AS day
       FROM items
      WHERE database_id = $1 AND deleted_at IS NULL AND properties->>$3 = ANY($2::text[])`,
    [eventsDatabaseId, masters.map((row) => row.spaceEventId), EVENT_SERIES_ID_PROPERTY_KEY],
  );
  return new Set(rows.map((row) => dayKey(row.series_id, row.day)));
}

export const isOwnDayElsewhere = (days: ReadonlySet<string>, seriesId: string, recurrenceId: string | null): boolean =>
  recurrenceId !== null && days.has(dayKey(seriesId, dayOfStart(recurrenceId)));

export const masterHasOwnDay = (days: ReadonlySet<string>, seriesId: string): boolean =>
  [...days].some((key) => key.startsWith(`${seriesId}\n`));

export interface Series {
  eventItemId: string;
  stored: StoredRemoteEvent & { calendarItemId: string };
  /** Of a series whose item is in a space: the bound state that is the series' remote one. */
  bound?: BoundRemoteEvent;
}

/** The bound state of the series itself, of `calendarItemId` when the series has one there. */
async function boundMasterOf(
  client: PoolClient,
  seriesId: string,
  calendarItemId: string | null,
): Promise<BoundRemoteEvent | null> {
  const { rows } = await client.query<{ calendar_item_id: string }>(
    `SELECT calendar_item_id FROM bound_event_remote_state
      WHERE tenant_id = app_tenant_default() AND space_event_id = $1`,
    [seriesId],
  );
  const states = await listBoundEventRemoteStates(
    client,
    rows.map((row) => row.calendar_item_id),
  );
  const masters = states.filter((row) => row.spaceEventId === seriesId && seriesRemoteIdOf(row) === null);
  return masters.find((row) => row.calendarItemId === calendarItemId) ?? masters[0] ?? null;
}

/**
 * The series of an occurrence item and what the calendar is told of it. For a day that stayed with the owner while its
 * series moved into a space, both come from the bound state.
 */
export async function seriesOf(
  client: PoolClient,
  ids: CalendarSyncIds,
  seriesId: string,
  calendarItemId: string | null,
): Promise<{ series: Series; item: Pick<ItemRow, "properties" | "deletedAt"> } | null> {
  const stored = await getEventRemoteState(client, seriesId);
  const item = await getItemById(client, ids.eventsDatabaseId, seriesId);
  if (item !== null) return stored === null ? null : { series: { eventItemId: seriesId, stored }, item };
  const bound = await boundMasterOf(client, seriesId, calendarItemId);
  if (bound === null) return null;
  const fields = baseFieldsOf(snapshotFields(bound.baseSnapshot));
  // The fields are named as the properties are, so the whole content is here to compare a day's change with.
  const properties = {
    ...fields,
    [EVENT_RECURRENCE_RULE_PROPERTY_KEY]: fields.recurrenceRule,
    [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: fields.exceptionDates,
  };
  return {
    series: { eventItemId: seriesId, stored: { ...bound, eventItemId: seriesId, deleted: false }, bound },
    item: { properties, deletedAt: null },
  };
}
