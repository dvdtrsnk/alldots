// The way back of the part `events`: every binding of the space ends, and a series the owner's calendar holds follows
// that calendar as a personal one again, with the changes its provider still needs. A companion of a subscribed event
// gets its key back, and what the space said of the calendar goes. Nothing is deleted at a provider.
import { requireRowCount } from "../movedRows.js";
import {
  dayOfStart,
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
  readExceptionDates,
} from "../../calendar/syncedEventFields.js";
import { baseFieldsOf, snapshotFields } from "../../calendar/sync/remoteEventPatch.js";
import { occurrenceDayOf } from "../../calendar/cancelledOccurrences.js";
import { takeDaysElsewhere, type DayElsewhere } from "../../calendar/eventDaysElsewhereStore.js";
import { movedOriginalStart, repointPatch } from "../../calendar/eventSeriesFuture.js";
import { randomUUID } from "node:crypto";
import { logger } from "../../calendar/logger.js";
import type { PoolClient } from "pg";
import { endBindingsOfSpace, lockSourceRows } from "../../calendar/calendarBindingStore.js";
import { EVENT_RECURRENCE_ID_PROPERTY_KEY } from "../../calendar/syncedEventKeys.js";
import { isOwnCalendar } from "../../calendar/calendarRowHooks.js";
import { deleteEventCalendarFacts } from "../../calendar/eventCalendarFactsStore.js";
import { EVENT_SERIES_ID_PROPERTY_KEY, SUBSCRIBED_EVENT_KEY_PROPERTY_KEY } from "../../calendar/eventOccurrenceId.js";
import { takeSharedCompanions } from "../../calendar/sharedCompanionEvents.js";
import { hasWaitingBoundAttendeesChange } from "../../calendar/sync/boundAttendeesChangeQueue.js";
import { takeBoundEventPushes, type TakenBoundEventPush } from "../../calendar/sync/boundEventPushStore.js";
import { deleteSyncRecordsOfItems } from "../../calendar/sync/boundEventSyncRecordStore.js";
import { enqueueCalendarEventPush } from "../../calendar/sync/calendarAccountSyncEnqueue.js";
import {
  getAccountOfCalendar,
  resolveCalendarSyncIds,
  takeBoundStatesOfSpace,
  type BoundRemoteEvent,
  type CalendarSyncIds,
} from "../../calendar/sync/calendarSyncStore.js";
import { listSignInAccounts } from "../../calendar/sync/calendarSignInStore.js";
import {
  insertSettledEventPush,
  isRestoredDayCode,
  recordEventPushIntent,
} from "../../calendar/sync/eventPushStore.js";
import {
  clearCursorOfTrackedCalendar,
  insertReturnedEventRemoteState,
} from "../../calendar/sync/returnedRemoteStateStore.js";
import { CALENDARS_MODULE_ID } from "../../seed/calendarsKeys.js";
import type { TransferHalf } from "../moveBetweenOwnTenants.js";
import { readSystemSchema, requireDefinition, type SystemSchema } from "../systemSchema.js";
import { NotPreparedError } from "../transferStorage.js";
import { TransferFailedError } from "../transferStore.js";
import { insertEdges } from "./edges.js";
import { requireNoWaitingMail, returnMailMeetings } from "./eventMail.js";
import { lockAccountOrWait } from "./eventAccounts.js";
import type { PartReturn } from "./part.js";

/** An Event that comes back, with the master of its series, itself for a master or single Event. */
interface ReturnedEvent {
  id: string;
  masterId: string;
}

/** The owner's calendar a series was bound to in the space; `isSource` when its changes were sent there. */
interface OwnBinding {
  calendarItemId: string;
  isSource: boolean;
}

export async function takeEventsBack(
  { client, transfer }: TransferHalf,
  itemIds: readonly string[],
  space: SystemSchema,
  ofSet: boolean,
): Promise<PartReturn> {
  const { rows } = await client.query<{ id: string; master_id: string }>(
    `SELECT id, coalesce(properties->>$3, id::text) AS master_id FROM items
      WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND database_id = $2 ORDER BY id`,
    [itemIds, space.databases.get("events") ?? null, EVENT_SERIES_ID_PROPERTY_KEY],
  );
  const events = rows.map((row) => ({ id: row.id, masterId: row.master_id }));
  await requireNoWaitingMail(
    client,
    transfer.spaceTenantId,
    events.map((event) => event.id),
  );

  // A space that goes on keeps what it holds of its other Events.
  const only = ofSet ? events.map((event) => event.id) : null;
  const pushes = await takeBoundEventPushes(client, only);
  if (pushes.some((push) => push.leased)) throw new NotPreparedError("a calendar push runs");
  const daysElsewhere = await takeDaysElsewhere(
    client,
    events.map((event) => event.id),
  );
  await deleteEventCalendarFacts(
    client,
    events.map((event) => event.id),
  );
  await deleteSyncRecordsOfItems(
    client,
    events.map((event) => event.id),
  );
  // A request that changes guests holds the source rows while it queues its job, so the job is looked for under them.
  const masterIds = [...new Set(events.map((event) => event.masterId))];
  await lockSourceRows(client, transfer.spaceTenantId, masterIds);
  for (const masterId of masterIds) {
    if (await hasWaitingBoundAttendeesChange(client, masterId)) throw new NotPreparedError("a change of guests waits");
  }
  const bindings = new Map<string, OwnBinding>();
  for (const binding of await endBindingsOfSpace(client, transfer.spaceTenantId, only)) {
    if (binding.userId !== transfer.ownerUserId) continue;
    const isSource = binding.role === "sourceOfTruth";
    // Else the mirror, whose copy the Event took its values from.
    if (isSource || binding.role === "mirror" || !bindings.get(binding.eventId)) {
      bindings.set(binding.eventId, { calendarItemId: binding.calendarItemId, isSource });
    }
  }
  return async (half) => {
    await bringEventsBack(half, events, bindings, pushes, daysElsewhere, only);
    await returnMailMeetings(half, only);
  };
}

async function bringEventsBack(
  { client, transfer }: TransferHalf,
  events: readonly ReturnedEvent[],
  bindings: ReadonlyMap<string, OwnBinding>,
  pushes: readonly TakenBoundEventPush[],
  daysElsewhere: readonly DayElsewhere[],
  only: readonly string[] | null,
): Promise<void> {
  const ids = await resolveCalendarSyncIds(client);
  if (ids === null) throw new Error("The tenant has no calendar databases");
  await guardOwnAccounts(client, ids, bindings);

  const states = await takeBoundStatesOfSpace(client, transfer.spaceTenantId, only);
  const followed = await followAgain(client, ids, events, bindings, states);
  await placeInCalendars(client, ids, events, followed);
  await restoreCompanionKeys(client, transfer.spaceTenantId, only);
  await followSplits(client, ids, daysElsewhere);
  await restoreDaysElsewhere(client, ids, daysElsewhere, states);
  await handOverPushes(client, events, bindings, pushes);
}

/** An item, live or trashed, of a day whose series was split in the space names the series and day that have it now. */
async function followSplits(
  client: PoolClient,
  ids: CalendarSyncIds,
  daysElsewhere: readonly DayElsewhere[],
): Promise<void> {
  for (const { seriesId, day, itemSeriesId, itemDay } of daysElsewhere) {
    if (seriesId === itemSeriesId) continue;
    const { rows } = await client.query<{ id: string; properties: Record<string, unknown> }>(
      `SELECT id, properties FROM items
        WHERE tenant_id = app_tenant_default() AND database_id = $1 AND properties->>$2 = $3
        FOR UPDATE`,
      [ids.eventsDatabaseId, EVENT_SERIES_ID_PROPERTY_KEY, itemSeriesId],
    );
    const delta = (Date.parse(day) - Date.parse(itemDay)) / 86_400_000;
    for (const item of rows.filter((row) => occurrenceDayOf(row.properties) === itemDay)) {
      const originalStart = movedOriginalStart(item, delta);
      const patch = {
        ...repointPatch(item, seriesId, delta),
        ...(originalStart === null ? {} : { [EVENT_RECURRENCE_ID_PROPERTY_KEY]: originalStart }),
      };
      const { rowCount } = await client.query(
        `UPDATE items SET properties = properties || $2::jsonb, version = version + 1, updated_at = now()
          WHERE tenant_id = app_tenant_default() AND id = $1`,
        [item.id, JSON.stringify(patch)],
      );
      requireRowCount({ rowCount }, 1, "the return of a day of a split series");
    }
  }
}

/**
 * A series and its day of another project are together again. The date stays an exception when the provider excludes the
 * day too, or when no item, live or trashed, holds it any more.
 */
async function restoreDaysElsewhere(
  client: PoolClient,
  ids: CalendarSyncIds,
  daysElsewhere: readonly DayElsewhere[],
  states: readonly BoundRemoteEvent[],
): Promise<void> {
  const bySeries = new Map<string, Set<string>>();
  for (const { seriesId, day } of daysElsewhere) {
    bySeries.set(seriesId, (bySeries.get(seriesId) ?? new Set<string>()).add(day));
  }
  for (const [seriesId, days] of bySeries) {
    const excluded = new Set(
      states
        .filter((state) => state.spaceEventId === seriesId)
        .flatMap((state) => baseFieldsOf(snapshotFields(state.baseSnapshot)).exceptionDates ?? [])
        .map(dayOfStart),
    );
    // Locked, so a purge of one waits for this transaction and then finds the series to put the date back on.
    const { rows: items } = await client.query<{ properties: Record<string, unknown> }>(
      `SELECT properties FROM items
        WHERE tenant_id = app_tenant_default() AND database_id = $1 AND properties->>$2 = $3
        FOR UPDATE`,
      [ids.eventsDatabaseId, EVENT_SERIES_ID_PROPERTY_KEY, seriesId],
    );
    const held = new Set(items.map((item) => occurrenceDayOf(item.properties)));
    const { rows } = await client.query<{ properties: Record<string, unknown> }>(
      "SELECT properties FROM items WHERE tenant_id = app_tenant_default() AND id = $1 FOR UPDATE",
      [seriesId],
    );
    const dates = readExceptionDates(rows[0]?.properties[EVENT_EXCEPTION_DATES_PROPERTY_KEY]) ?? [];
    const returned = new Set([...days].filter((day) => held.has(day)));
    const kept = dates.filter((start) => !returned.has(dayOfStart(start)) || excluded.has(dayOfStart(start)));
    const { rowCount } = await client.query(
      `UPDATE items SET properties = properties || jsonb_build_object($2::text, $3::jsonb),
              version = version + 1, updated_at = now()
        WHERE tenant_id = app_tenant_default() AND id = $1`,
      [seriesId, EVENT_EXCEPTION_DATES_PROPERTY_KEY, JSON.stringify(kept)],
    );
    requireRowCount({ rowCount }, 1, "the return of a series with a day of another project");
  }
}

/** A companion that moved into the space is the page of its subscribed event again. */
async function restoreCompanionKeys(
  client: PoolClient,
  spaceId: string,
  only: readonly string[] | null,
): Promise<void> {
  const companions = await takeSharedCompanions(client, spaceId, only);
  const result = await client.query(
    `UPDATE items SET properties = properties || jsonb_build_object($3::text, c.key)
       FROM unnest($1::uuid[], $2::text[]) AS c(event_id, key)
      WHERE items.tenant_id = app_tenant_default() AND items.id = c.event_id`,
    [companions.map(({ eventId }) => eventId), companions.map(({ key }) => key), SUBSCRIBED_EVENT_KEY_PROPERTY_KEY],
  );
  // One purged in the space meanwhile gets no key back.
  const purged = companions.length - (result.rowCount ?? 0);
  if (purged > 0) logger.info({ spaceId, purged }, "A companion event was purged before its key was restored");
}

async function guardOwnAccounts(
  client: PoolClient,
  ids: CalendarSyncIds,
  bindings: ReadonlyMap<string, OwnBinding>,
): Promise<void> {
  const accounts = new Set<string>();
  for (const calendarItemId of new Set([...bindings.values()].map((binding) => binding.calendarItemId))) {
    const accountItemId = await getAccountOfCalendar(client, ids, calendarItemId);
    if (accountItemId !== null) accounts.add(accountItemId);
  }
  for (const accountItemId of [...accounts].sort()) await lockAccountOrWait(client, accountItemId);
}

async function accountNeedsSignIn(client: PoolClient, ids: CalendarSyncIds, calendarItemId: string): Promise<boolean> {
  const accountItemId = await getAccountOfCalendar(client, ids, calendarItemId);
  return accountItemId !== null && (await listSignInAccounts(client, [accountItemId])).length > 0;
}

/**
 * Gives each Event the remote event the owner's calendar holds for it, and returns the calendar of each that got one.
 * A state that is left over is dropped, and its calendar read in full by the next pass.
 */
async function followAgain(
  client: PoolClient,
  ids: CalendarSyncIds,
  events: readonly ReturnedEvent[],
  bindings: ReadonlyMap<string, OwnBinding>,
  states: readonly BoundRemoteEvent[],
): Promise<Map<string, string>> {
  const followed = new Map<string, string>();
  const used = new Set<BoundRemoteEvent>();
  for (const event of events) {
    const calendarItemId = bindings.get(event.masterId)?.calendarItemId;
    const state = states.find((held) => held.spaceEventId === event.id && held.calendarItemId === calendarItemId);
    if (!state) continue;
    // What the held deletion decides has to happen first: a personal Event carries no such mark.
    if (state.goneSince !== undefined) {
      // No pass of an account that needs a sign-in decides it.
      if (await accountNeedsSignIn(client, ids, state.calendarItemId)) {
        throw new TransferFailedError("calendar_sign_in_required");
      }
      throw new NotPreparedError("a deletion at the provider is being decided");
    }
    if (await insertReturnedEventRemoteState(client, event.id, state)) {
      followed.set(event.id, state.calendarItemId);
      used.add(state);
    }
  }
  // Without an ETag the state holds less than the provider has, which only a read in full brings again.
  for (const state of states) {
    if (!used.has(state) || state.etag === null) await clearCursorOfTrackedCalendar(client, state.calendarItemId);
  }
  return followed;
}

/**
 * An Event follows the calendar of its remote event. Any other stays in the calendar of the owner's own it was in
 * before the share, or goes to the owner's own default one, so none is created at a provider.
 */
async function placeInCalendars(
  client: PoolClient,
  ids: CalendarSyncIds,
  events: readonly ReturnedEvent[],
  followed: ReadonlyMap<string, string>,
): Promise<void> {
  if (events.length === 0) return;
  const { rows: calendars } = await client.query<{ id: string; kind: string | null; is_default: boolean }>(
    `SELECT id, properties->>'kind' AS kind, coalesce(properties->'isDefault' = 'true'::jsonb, false) AS is_default
       FROM items WHERE tenant_id = app_tenant_default() AND database_id = $1 AND deleted_at IS NULL ORDER BY id`,
    [ids.calendarsDatabaseId],
  );
  const own = calendars.filter((calendar) => isOwnCalendar(calendar.kind));
  const fallback = (own.find((calendar) => calendar.is_default) ?? own[0])?.id;
  if (fallback === undefined) throw new Error(`The tenant has no calendar of its own in ${CALENDARS_MODULE_ID}`);
  const ownIds = new Set(own.map((calendar) => calendar.id));

  const { rows: edges } = await client.query<{ event_id: string; calendar_id: string }>(
    `SELECT CASE WHEN item_a = ANY($2::uuid[]) THEN item_a ELSE item_b END AS event_id,
            CASE WHEN item_a = ANY($2::uuid[]) THEN item_b ELSE item_a END AS calendar_id
       FROM item_relations WHERE tenant_id = app_tenant_default() AND relation_definition_id = $1
        AND (item_a = ANY($2::uuid[]) OR item_b = ANY($2::uuid[]))`,
    [ids.calendarEventsRelationDefinitionId, events.map((event) => event.id)],
  );
  const current = new Map(edges.map((edge) => [edge.event_id, edge.calendar_id]));
  const moves: { eventId: string; calendarId: string }[] = [];
  for (const { id } of events) {
    const held = current.get(id);
    const calendarId = followed.get(id) ?? (held !== undefined && ownIds.has(held) ? held : fallback);
    if (held !== calendarId) moves.push({ eventId: id, calendarId });
  }
  const moved = moves.map((move) => move.eventId);
  await client.query(
    `DELETE FROM item_relations WHERE tenant_id = app_tenant_default() AND relation_definition_id = $1
        AND (item_a = ANY($2::uuid[]) OR item_b = ANY($2::uuid[]))`,
    [ids.calendarEventsRelationDefinitionId, moved],
  );
  const { side } = requireDefinition(await readSystemSchema(client), "events.calendar");
  await insertEdges(
    client,
    moves.map(({ eventId, calendarId }) => {
      const [itemA, itemB] = side === "a" ? [eventId, calendarId] : [calendarId, eventId];
      return { id: randomUUID(), definitionId: ids.calendarEventsRelationDefinitionId, itemA, itemB, metadata: "{}" };
    }),
  );
}

/** What the provider still needs of a series the owner's calendar was the source of goes on from that calendar. */
async function handOverPushes(
  client: PoolClient,
  events: readonly ReturnedEvent[],
  bindings: ReadonlyMap<string, OwnBinding>,
  pushes: readonly TakenBoundEventPush[],
): Promise<void> {
  const masterOf = new Map(events.map((event) => [event.id, event.masterId]));
  for (const push of pushes) {
    const masterId = masterOf.get(push.eventItemId);
    if (masterId === undefined || bindings.get(masterId)?.isSource !== true) continue;
    if (push.status === "pending") {
      const act = isRestoredDayCode(push.lastErrorCode) ? "restored" : null;
      await recordEventPushIntent(client, push.eventItemId, push.operation, act);
      await enqueueCalendarEventPush(client, push.eventItemId);
    } else if (push.status === "conflict" || push.status === "failed") {
      await insertSettledEventPush(client, push.eventItemId, {
        operation: push.operation,
        status: push.status,
        errorCode: push.lastErrorCode,
      });
    }
  }
}
