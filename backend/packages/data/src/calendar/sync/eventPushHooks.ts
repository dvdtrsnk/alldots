// Records a change of an Event in, into or out of a writable account calendar, by any writer but the calendar sync and
// the calendar binding, as the state its provider should reach, in the transaction of the change, and queues the push
// (`eventPushJob.ts`). The calendar sync's own writes record nothing: they bring the provider's state here. The
// binding's writes record nothing either: the Event it removes is not deleted at the provider.
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { getDatabase } from "../../chokePoint/databasesStore.js";
import type {
  ItemCreateHook,
  ItemDeleteHook,
  ItemRestoreHook,
  ItemUpdateHook,
  RelationEdgeChangedHook,
} from "../../chokePoint/hooks.js";
import type { SystemWriterProcess } from "../../chokePoint/writerKind.js";
import { CALENDARS_MODULE_ID } from "../../seed/calendarsKeys.js";
import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { getItemById } from "../../chokePoint/itemsStore.js";
import type { DatabaseRow, ItemRow } from "../../types.js";
import { copiedEndDate } from "../duplicateCalendarItem.js";
import {
  EVENT_OCCURRENCE_DATE_PROPERTY_KEY,
  EVENT_SERIES_ID_PROPERTY_KEY,
  SUBSCRIBED_EVENT_KEY_PROPERTY_KEY,
} from "../eventOccurrenceId.js";
import { EVENT_RECURRENCE_PROPERTY_KEY } from "../eventRecurrenceRule.js";
import { EVENT_RECURRENCE_ID_PROPERTY_KEY } from "../syncedEventFields.js";
import { enqueueCalendarEventPush } from "./calendarAccountSyncEnqueue.js";
import { readEventPushContext, recordEventPushIntent, type CalendarEventPushOperation } from "./eventPushStore.js";

/** The Event properties a provider stores; a change of any other (a task's placement, `nextOccurrenceDate`) is ours. */
export const PUSHED_EVENT_PROPERTY_KEYS = [
  "name",
  "date",
  "endDate",
  "timeFrom",
  "timeTo",
  "place",
  "description",
  "url",
  "alertMinutes",
  EVENT_RECURRENCE_PROPERTY_KEY,
] as const;

function isEventsDatabase(database: DatabaseRow): boolean {
  return database.system && database.ownerModuleId === EVENTS_MODULE_ID;
}

/** The calendar sync brings the provider's state here, and the calendar binding moves an Event out of the provider's reach. */
function isProviderStateWriter(writer: { systemProcess?: SystemWriterProcess }): boolean {
  return writer.systemProcess === "calendarSync" || writer.systemProcess === "calendarBinding";
}

/** The fields a provider stores of an occurrence, as its series gives them on the occurrence's day. */
const OCCURRENCE_PUSHED_KEYS = PUSHED_EVENT_PROPERTY_KEYS.filter((key) => key !== EVENT_RECURRENCE_PROPERTY_KEY);

/**
 * Whether `event` is an occurrence item that still has every provider field its live series gives that day, so the
 * provider shows it as it is without an override.
 */
async function isUnchangedOccurrence(client: PoolClient, eventsDatabaseId: string, event: ItemRow): Promise<boolean> {
  const seriesId = event.properties[EVENT_SERIES_ID_PROPERTY_KEY];
  const occurrenceDate = event.properties[EVENT_OCCURRENCE_DATE_PROPERTY_KEY];
  if (typeof seriesId !== "string" || typeof occurrenceDate !== "string") return false;
  const series = await getItemById(client, eventsDatabaseId, seriesId);
  if (series === null || series.deletedAt !== null) return false;
  const expected: Record<string, unknown> = {
    ...series.properties,
    date: occurrenceDate,
    endDate: copiedEndDate(series.properties, occurrenceDate, undefined) ?? null,
  };
  return OCCURRENCE_PUSHED_KEYS.every((key) => isDeepStrictEqual(event.properties[key] ?? null, expected[key] ?? null));
}

/**
 * The operation the Event's provider needs now: none for an Event the sync never had and that is not (or no longer)
 * in a writable tracked account calendar, unless an earlier change is still recorded for it. A companion Event (the
 * page of a subscribed event) never reaches a provider. An occurrence the provider never had is created there only
 * once it differs from its series, and its cancellation in an account calendar is sent even before that.
 */
async function recordEventPush(
  client: PoolClient,
  database: DatabaseRow,
  event: ItemRow,
  { restored = false }: { restored?: boolean } = {},
): Promise<void> {
  if (event.properties[SUBSCRIBED_EVENT_KEY_PROPERTY_KEY] !== undefined) return;
  const trashed = event.deletedAt !== null;
  const context = await readEventPushContext(client, event.id);
  const target = context.calendar;
  const writable = target !== null && !target.readOnly && target.tracked;
  // A system writer's change of an Event its read-only or untracked calendar holds is not the provider's to take.
  if (!trashed && target !== null && !writable && context.remoteCalendarItemId === target.calendarItemId) return;
  let operation: CalendarEventPushOperation;
  if (trashed || !writable) {
    const occurrence = trashed && target !== null && event.properties[EVENT_SERIES_ID_PROPERTY_KEY] !== undefined;
    if (context.remoteCalendarItemId === null && !context.hasPushState && !occurrence) return;
    operation = "delete";
  } else if (context.remoteCalendarItemId === null) {
    // A restored item that names a provider's start may be the provider's own exception, which a pass had trashed.
    const isRestoredNamed = restored && typeof event.properties[EVENT_RECURRENCE_ID_PROPERTY_KEY] === "string";
    if (!context.hasPushState && !isRestoredNamed && (await isUnchangedOccurrence(client, database.id, event))) return;
    operation = "create";
  } else {
    operation = context.remoteCalendarItemId === target.calendarItemId ? "update" : "move";
  }
  const act = trashed ? "cancelled" : restored ? "restored" : null;
  const isDay = event.properties[EVENT_SERIES_ID_PROPERTY_KEY] !== undefined;
  await recordEventPushIntent(client, event.id, operation, isDay ? act : null);
  await enqueueCalendarEventPush(client, event.id);
}

/** After the calendar edge of a new Event is written (`defaultCalendarCreateHook` runs before it). */
export const eventPushItemCreateHook: ItemCreateHook = async ({ client, database, item, writer }) => {
  if (!isEventsDatabase(database) || isProviderStateWriter(writer)) return;
  await recordEventPush(client, database, item);
};

export const eventPushItemUpdateHook: ItemUpdateHook = async ({ client, database, item, propertiesPatch, writer }) => {
  if (!isEventsDatabase(database) || isProviderStateWriter(writer)) return;
  if (!PUSHED_EVENT_PROPERTY_KEYS.some((key) => Object.hasOwn(propertiesPatch, key))) return;
  await recordEventPush(client, database, item);
};

export const eventPushItemDeleteHook: ItemDeleteHook = async ({ client, database, item, systemProcess }) => {
  if (!isEventsDatabase(database) || isProviderStateWriter({ ...(systemProcess ? { systemProcess } : {}) })) return;
  await recordEventPush(client, database, item);
};

export const eventPushItemRestoreHook: ItemRestoreHook = async ({ client, database, item, systemProcess }) => {
  if (!isEventsDatabase(database) || isProviderStateWriter({ ...(systemProcess ? { systemProcess } : {}) })) return;
  await recordEventPush(client, database, item, { restored: true });
};

/** A move between calendars: an edge of `Events.calendar` / `Calendars.events` added or removed. */
export const eventPushEdgeChangedHook: RelationEdgeChangedHook = async ({
  client,
  op,
  relationDefinitionId,
  itemA,
  itemB,
  writer,
}) => {
  if (op === "update" || isProviderStateWriter(writer)) return;
  const { rows } = await client.query<{ id: string; database_id: string }>(
    `SELECT i.id, i.database_id
       FROM items i JOIN databases d ON d.id = i.database_id AND d.tenant_id = i.tenant_id
      WHERE i.id IN ($2, $3) AND d.system AND d.owner_module_id = $4
        AND EXISTS (SELECT 1 FROM properties p
                      JOIN databases cd ON cd.id = p.database_id AND cd.tenant_id = p.tenant_id
                     WHERE cd.system AND cd.owner_module_id = $5 AND p.key = 'events'
                       AND (p.config->>'relationDefinitionId')::uuid = $1)`,
    [relationDefinitionId, itemA, itemB, EVENTS_MODULE_ID, CALENDARS_MODULE_ID],
  );
  const row = rows[0];
  if (row === undefined) return;
  const database = await getDatabase(client, row.database_id);
  const event = await getItemById(client, row.database_id, row.id);
  if (database === null || event === null) return;
  await recordEventPush(client, database, event);
};
