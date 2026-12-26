// The part `events` of a shared project. An Event the owner alone decides about moves: one that lives in the database,
// and one in a writable account calendar the owner organizes without guests, which stays bound to it. Every other kind
// refuses the project. An Event that only a task names stays behind a pointer.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { insertActiveSpaceEventBinding } from "../../calendar/calendarBindingStore.js";
import {
  exceptionDatesWithStarts,
  namesStart,
  occurrenceDayOf,
  readCancelledStarts,
} from "../../calendar/cancelledOccurrences.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../../calendar/eventOccurrenceId.js";
import { deleteProposalsOfEvents } from "../../calendar/eventMergeProposals.js";
import { isEventSeriesRow } from "../../calendar/eventSeries.js";
import { EVENT_TIME_ZONE_PROPERTY_KEY } from "../../calendar/syncedEventKeys.js";
import { hasWaitingAttendeesChange } from "../../calendar/sync/attendeesChangeJob.js";
import { insertSettledBoundEventPush, recordBoundEventPushIntent } from "../../calendar/sync/boundEventPushStore.js";
import {
  enqueueCalendarBoundEventPush,
  enqueueCalendarSpaceEventPairing,
} from "../../calendar/sync/calendarAccountSyncEnqueue.js";
import {
  bindEventRemoteStates,
  getEventRemoteState,
  resolveCalendarSyncIds,
  type CalendarSyncIds,
} from "../../calendar/sync/calendarSyncStore.js";
import { isRestoredDayCode, takeEventPushStates, type TakenEventPush } from "../../calendar/sync/eventPushStore.js";
import { EVENT_EXCEPTION_DATES_PROPERTY_KEY, readExceptionDates } from "../../calendar/syncedEventFields.js";
import { getItemsByIds } from "../../chokePoint/itemsStore.js";
import { CALENDARS_MODULE_ID, SUBSCRIBED_EVENTS_MODULE_ID } from "../../seed/calendarsKeys.js";
import { getSystemTimezone } from "../../systemSettings.js";
import type { ItemRow } from "../../types.js";
import type { TransferHalf } from "../moveBetweenOwnTenants.js";
import { requireRowCount } from "../movedRows.js";
import { parkTakenRows } from "../parkedRowsStore.js";
import type { ProjectSet } from "../projectSet.js";
import { requireDatabaseId, requireDefinition, type SystemSchema } from "../systemSchema.js";
import { NotPreparedError } from "../transferStorage.js";
import { insertEdges } from "./edges.js";
import { lockAccountOrWait } from "./eventAccounts.js";
import { takeEventsBack } from "./eventsReturn.js";
import { readEventKind, type EventKind } from "./eventKinds.js";
import { holdsItemsOf, projectNotShareable, type PartInsert, type TransferPart } from "./part.js";

const ACCOUNT_ROWS_STAY = { class: "stays" } as const;

/** A series master or single Event with the live days of the series that move with it. */
interface MovedSeries {
  master: ItemRow;
  days: ItemRow[];
  kind: EventKind;
}

async function readSeries(client: PoolClient, schema: SystemSchema, itemIds: readonly string[]) {
  const eventsDatabaseId = requireDatabaseId(schema, "events");
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND database_id = $2
      ORDER BY id`,
    [itemIds, eventsDatabaseId],
  );
  const items = await getItemsByIds(
    client,
    rows.map((row) => row.id),
  );
  const seriesOf = (item: ItemRow) => item.properties[EVENT_SERIES_ID_PROPERTY_KEY];
  return items
    .filter((item) => typeof seriesOf(item) !== "string")
    .map((master) => ({ master, days: items.filter((day) => seriesOf(day) === master.id) }));
}

async function classify(
  client: PoolClient,
  schema: SystemSchema,
  itemIds: readonly string[],
): Promise<{ ids: CalendarSyncIds; series: MovedSeries[] }> {
  const ids = await resolveCalendarSyncIds(client);
  if (ids === null) throw new Error("The tenant has no calendar databases");
  const series: MovedSeries[] = [];
  for (const { master, days } of await readSeries(client, schema, itemIds)) {
    series.push({ master, days, kind: await readEventKind({ client, ids, schema }, master, days) });
  }
  return { ids, series };
}

/** The live days of the series that do not move, for they are another project's. */
async function readDaysLeftBehind(client: PoolClient, master: ItemRow, moved: readonly ItemRow[]): Promise<string[]> {
  const { rows } = await client.query<{ properties: Record<string, unknown> }>(
    `SELECT properties FROM items
      WHERE tenant_id = app_tenant_default() AND database_id = $1 AND deleted_at IS NULL AND properties->>$2 = $3
        AND NOT (id = ANY($4::uuid[]))`,
    [master.databaseId, EVENT_SERIES_ID_PROPERTY_KEY, master.id, moved.map((day) => day.id)],
  );
  return rows.map((row) => occurrenceDayOf(row.properties)).filter((day) => day !== null);
}

/**
 * The Events of the projects among `itemIds`: a series whole, by the project of its master, but for the days that have
 * another project. A day alone brings nothing: its edge to the project becomes a pointer.
 */
async function relatedEvents(client: PoolClient, schema: SystemSchema, itemIds: readonly string[]): Promise<string[]> {
  const projectEvents = requireDefinition(schema, "projects.events").id;
  const { rows: masters } = await client.query<{ id: string }>(
    `SELECT DISTINCT event.id FROM item_relations edge
       JOIN items event ON event.tenant_id = edge.tenant_id AND event.id = edge.item_b AND event.deleted_at IS NULL
      WHERE edge.tenant_id = app_tenant_default() AND edge.relation_definition_id = $2 AND edge.item_a = ANY($1::uuid[])
        AND event.properties->>$3 IS NULL`,
    [itemIds, projectEvents, EVENT_SERIES_ID_PROPERTY_KEY],
  );
  if (masters.length === 0) return [];
  const { rows: days } = await client.query<{ id: string }>(
    `SELECT day.id FROM items day
      WHERE day.tenant_id = app_tenant_default() AND day.database_id = $3 AND day.deleted_at IS NULL
        AND day.properties->>$4 = ANY($1::text[])
        AND NOT EXISTS (SELECT 1 FROM item_relations own WHERE own.tenant_id = day.tenant_id
                          AND own.relation_definition_id = $2 AND own.item_b = day.id AND NOT (own.item_a = ANY($5::uuid[])))`,
    [
      masters.map((row) => row.id),
      projectEvents,
      requireDatabaseId(schema, "events"),
      EVENT_SERIES_ID_PROPERTY_KEY,
      itemIds,
    ],
  );
  const found = [...masters, ...days].map((row) => row.id);
  const { series } = await classify(client, schema, found);
  for (const { master, days: moving, kind } of series) {
    if (kind.kind === "refused") throw projectNotShareable(kind.part);
    // The provider keeps an exception for such a day, which the series in the space could only leave out by deleting it.
    if (kind.kind === "bound" && (await readDaysLeftBehind(client, master, moving)).length > 0) {
      throw projectNotShareable("calendarEvents");
    }
  }
  return found;
}

/** Holds the accounts whose calendars the Events are in, so no sync pass runs beside the move. */
async function guardAccounts(client: PoolClient, set: ProjectSet): Promise<void> {
  const { series } = await classify(client, set.schema, set.itemIds);
  const accounts = new Set<string>();
  for (const { kind } of series) {
    if (kind.kind === "bound" || kind.kind === "unsent") accounts.add(kind.accountItemId);
  }
  for (const accountItemId of [...accounts].sort()) {
    await lockAccountOrWait(client, accountItemId);
  }
}

interface TakenSeries {
  series: MovedSeries;
  /** The calendar of a bound series. */
  calendarItemId: string | null;
  pushes: readonly TakenEventPush[];
  /** Whether the series in the space leaves out a day the provider still has. */
  cancels: boolean;
}

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/**
 * The days the series in the space leaves out, and whether the provider of a bound one still has one of them: those
 * cancelled here, whose items stay with the owner, and those of the days that stay.
 */
async function readLeftOutDays(client: PoolClient, { master, days, kind }: MovedSeries) {
  if (!isEventSeriesRow(master.properties)) return { exceptionDates: null, cancels: false };
  const left = [
    ...(await readCancelledStarts(client, master.databaseId, master)),
    ...(await readDaysLeftBehind(client, master, days)),
  ];
  const exceptionDates = exceptionDatesWithStarts(master.properties, left);
  let cancels = false;
  if (kind.kind === "bound") {
    const remote = await getEventRemoteState(client, master.id);
    const fields = remote?.baseSnapshot.fields;
    const sent =
      readExceptionDates(
        typeof fields === "object" && fields !== null && "exceptionDates" in fields ? fields.exceptionDates : null,
      ) ?? [];
    cancels = exceptionDates.some((start) => !namesStart(sent, start));
  }
  return { exceptionDates, cancels };
}

async function takeEvents(
  { client, transfer }: TransferHalf,
  set: ProjectSet,
  target: SystemSchema,
): Promise<PartInsert> {
  const { ids, series } = await classify(client, set.schema, set.itemIds);
  if (series.length === 0) return () => Promise.resolve();
  const zone = await getSystemTimezone(client);
  const eventIds = series.flatMap(({ master, days }) => [master.id, ...days.map((day) => day.id)]);

  const taken: TakenSeries[] = [];
  const patches: { itemId: string; properties: Record<string, unknown>; snapshotZone: string | null }[] = [];
  const bound: { eventItemId: string; spaceEventId: string }[] = [];
  for (const moved of series) {
    const { master, days, kind } = moved;
    if (kind.kind === "refused") throw projectNotShareable(kind.part);
    if (kind.kind === "unsent") throw new NotPreparedError("an event waits to reach its provider");
    if (kind.kind === "bound" && (await hasWaitingAttendeesChange(client, master.id))) {
      throw new NotPreparedError("a change of guests waits");
    }
    const { exceptionDates, cancels } = await readLeftOutDays(client, moved);
    for (const item of [master, ...days]) {
      const properties: Record<string, unknown> = {};
      if (
        item === master &&
        exceptionDates !== null &&
        !isDeepStrictEqual(exceptionDates, master.properties[EVENT_EXCEPTION_DATES_PROPERTY_KEY] ?? [])
      ) {
        properties[EVENT_EXCEPTION_DATES_PROPERTY_KEY] = exceptionDates;
      }
      const remote = kind.kind === "bound" ? await getEventRemoteState(client, item.id) : null;
      if (remote !== null) bound.push({ eventItemId: item.id, spaceEventId: item.id });
      const fields = remote?.baseSnapshot.fields;
      const snapshotZone =
        typeof fields === "object" && fields !== null && "timeZone" in fields ? text(fields.timeZone) : null;
      patches.push({ itemId: item.id, properties, snapshotZone });
    }
    const itemIds = [master.id, ...days.map((day) => day.id)];
    if (kind.kind === "bound") itemIds.push(...(await listTrashedDays(client, master)));
    const pushes = await takeEventPushStates(client, itemIds);
    if (pushes.some((push) => push.leased)) throw new NotPreparedError("a calendar push runs");
    taken.push({ series: moved, calendarItemId: kind.kind === "bound" ? kind.calendarItemId : null, pushes, cancels });
  }

  const moved = await bindEventRemoteStates(client, transfer.spaceTenantId, bound);
  requireRowCount({ rowCount: moved }, bound.length, "the binding of event remote states");
  await parkTakenRows(
    client,
    transfer.spaceTenantId,
    "item_relations",
    null,
    "x.relation_definition_id = $1 AND (x.item_a = ANY($2::uuid[]) OR x.item_b = ANY($2::uuid[]))",
    [ids.calendarEventsRelationDefinitionId, eventIds],
  );
  await deleteProposalsOfEvents(client, eventIds);

  return async (half) => {
    await placeInCalendar(half.client, target, eventIds);
    await applyPatches(half.client, patches, zone);
    await bindInSpace(half, taken);
  };
}

/** The trashed occurrence items of the series, which stay with the owner. */
async function listTrashedDays(client: PoolClient, master: ItemRow): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items WHERE tenant_id = app_tenant_default() AND database_id = $1 AND deleted_at IS NOT NULL
        AND properties->>$2 = $3`,
    [master.databaseId, EVENT_SERIES_ID_PROPERTY_KEY, master.id],
  );
  return rows.map((row) => row.id);
}

/** Every Event of the space is in its default calendar. */
async function placeInCalendar(client: PoolClient, target: SystemSchema, eventIds: readonly string[]): Promise<void> {
  const calendar = await client.query<{ id: string }>(
    `SELECT id FROM items WHERE tenant_id = app_tenant_default() AND database_id = $1 AND deleted_at IS NULL
        AND properties->'isDefault' = 'true'::jsonb
      ORDER BY id LIMIT 1 FOR SHARE`,
    [requireDatabaseId(target, CALENDARS_MODULE_ID)],
  );
  const calendarId = calendar.rows[0]?.id;
  if (calendarId === undefined) throw new Error("The space has no default calendar");
  const definition = requireDefinition(target, "events.calendar");
  await insertEdges(
    client,
    eventIds.map((eventId) => {
      const [itemA, itemB] = definition.side === "a" ? [eventId, calendarId] : [calendarId, eventId];
      return { id: randomUUID(), definitionId: definition.id, itemA, itemB, metadata: "{}" };
    }),
  );
}

/** A timed Event without a zone of its own keeps the one it was read in. */
async function applyPatches(
  client: PoolClient,
  patches: readonly { itemId: string; properties: Record<string, unknown>; snapshotZone: string | null }[],
  sourceZone: string,
): Promise<void> {
  const zonesDiffer = (await getSystemTimezone(client)) !== sourceZone;
  for (const { itemId, properties, snapshotZone } of patches) {
    const result = await client.query(
      `UPDATE items
          SET properties = properties || $2::jsonb
                || CASE WHEN $3::text IS NOT NULL AND coalesce(properties->>'timeFrom', '') <> ''
                             AND coalesce(properties->>$4, '') = ''
                        THEN jsonb_build_object($4::text, $3::text) ELSE '{}'::jsonb END,
              version = version + 1, updated_at = now()
        WHERE tenant_id = app_tenant_default() AND id = $1`,
      [
        itemId,
        JSON.stringify(properties),
        zonesDiffer ? (snapshotZone ?? sourceZone) : null,
        EVENT_TIME_ZONE_PROPERTY_KEY,
      ],
    );
    requireRowCount(result, 1, "the update of a moved event");
  }
}

/** Binds each bound series to the owner's calendar, with the changes its provider still needs. */
async function bindInSpace({ client, transfer }: TransferHalf, taken: readonly TakenSeries[]): Promise<void> {
  const spaceId = transfer.spaceTenantId;
  for (const { series, calendarItemId, pushes, cancels } of taken) {
    if (calendarItemId === null) continue;
    const masterId = series.master.id;
    const binding = await insertActiveSpaceEventBinding(client, {
      spaceId,
      eventId: masterId,
      userId: transfer.ownerUserId,
      role: "sourceOfTruth",
      calendarItemId,
      writable: true,
      privateDetails: false,
      merged: false,
    });
    const moving = new Set([masterId, ...series.days.map((day) => day.id)]);
    let masterPush: TakenEventPush["status"] | null = null;
    for (const push of pushes) {
      if (!moving.has(push.eventItemId) || push.status === "sent") continue;
      if (push.eventItemId === masterId) masterPush = push.status;
      if (push.status === "pending") {
        await recordBoundEventPushIntent(client, push.eventItemId, "update", binding.id, {
          restoresDay: isRestoredDayCode(push.lastErrorCode),
        });
        await enqueueCalendarBoundEventPush(client, push.eventItemId);
      } else {
        await insertSettledBoundEventPush(client, push.eventItemId, binding.id, {
          status: push.status,
          errorCode: push.lastErrorCode,
        });
      }
    }
    // A cancellation that waits is sent also beside a push of the series that is held in conflict or failed.
    const cancellationWaits = pushes.some((push) => !moving.has(push.eventItemId) && push.status === "pending");
    if (cancels && masterPush !== "pending" && (cancellationWaits || masterPush === null)) {
      await recordBoundEventPushIntent(client, masterId, "update", binding.id);
      await enqueueCalendarBoundEventPush(client, masterId);
    }
    await enqueueCalendarSpaceEventPairing(client, spaceId, { eventId: masterId });
  }
}

export const eventsPart: TransferPart = {
  name: "events",
  classes: {
    tables: {
      calendar_event_push_state: { class: "rebuilt", columns: { event_item_id: "item", lease_id: [] } },
      event_remote_state: {
        class: "rebuilt",
        columns: { event_item_id: "item", calendar_item_id: "item", base_snapshot: [] },
      },
      bound_event_push_state: {
        class: "rebuilt",
        columns: { event_item_id: "item", source_binding_id: [], lease_id: [] },
      },
      bound_event_remote_state: {
        class: "rebuilt",
        columns: {
          calendar_item_id: "item",
          base_snapshot: [],
          space_tenant_id: { holds: ["tenant"], never: "names the space the event already is in" },
          space_event_id: { holds: ["item"], never: "names an event of a space" },
        },
      },
      bound_event_kept_days: {
        class: "refused",
        columns: {
          account_item_id: { holds: ["item"], never: "names a calendar account, which never moves" },
          space_tenant_id: { holds: ["tenant"], never: "names the space of the bound series" },
          space_event_id: { holds: ["item"], never: "names an event of a space" },
          kept: [],
          base: [],
          trashed: [],
        },
      },
      bound_event_sync_records: {
        class: "refused",
        columns: { event_item_id: "item", binding_id: [], fingerprint: [], replaced_values: [] },
      },
      event_merge_proposals: {
        class: "rebuilt",
        columns: {
          id: "row",
          event_item_id: "item",
          space_tenant_id: { holds: ["tenant"], never: "names the space of the proposed event" },
          space_event_id: { holds: ["item"], never: "names an event of a space" },
        },
      },
      calendar_account_sync_state: { ...ACCOUNT_ROWS_STAY, columns: { account_item_id: "item", apply_pass_id: [] } },
      calendar_feed_state: { ...ACCOUNT_ROWS_STAY, columns: { calendar_item_id: "item" } },
      calendar_push_channels: {
        ...ACCOUNT_ROWS_STAY,
        columns: { account_item_id: "item", calendar_item_id: "item" },
      },
      calendar_remote_state: { ...ACCOUNT_ROWS_STAY, columns: { calendar_item_id: "item" } },
    },
    properties: {
      "events.seriesId": {
        holds: ["item"],
        writer: "calendar/materializeEventOccurrence.ts#materializeEventOccurrence",
      },
      "events.recurrence": [],
      "events.exceptionDates": [],
      "events.recurrenceId": [],
    },
    tasks: {
      [CORE_TASK_NAMES.CALENDAR_SUBSCRIPTION_SWEEP]: "none",
      [CORE_TASK_NAMES.CALENDAR_ACCOUNT_SYNC]: "stays",
      [CORE_TASK_NAMES.CALENDAR_ACCOUNT_SYNC_SWEEP]: "none",
      [CORE_TASK_NAMES.CALENDAR_ACCOUNT_CLEANUP]: "stays",
      [CORE_TASK_NAMES.CALENDAR_EVENT_PUSH]: "part",
      [CORE_TASK_NAMES.CALENDAR_BOUND_EVENT_PUSH]: "part",
      [CORE_TASK_NAMES.CALENDAR_SPACE_EVENT_PAIRING]: "part",
      [CORE_TASK_NAMES.CALENDAR_MERGE_PROPOSALS]: "part",
      [CORE_TASK_NAMES.CALENDAR_BOUND_EVENT_REPLY]: "part",
      [CORE_TASK_NAMES.CALENDAR_INVITATION_RESPOND]: "part",
      [CORE_TASK_NAMES.CALENDAR_ATTENDEES_CHANGE]: "part",
      [CORE_TASK_NAMES.CALENDAR_PUSH_CHANNELS]: "stays",
      [CORE_TASK_NAMES.CALENDAR_PUSH_CHANNELS_SWEEP]: "none",
    },
  },
  related: (client, { itemIds, schema }) => relatedEvents(client, schema, itemIds),
  guard: guardAccounts,
  take: takeEvents,
  takeBack: takeEventsBack,
  heldBySpace: async (client, schema) =>
    (await holdsItemsOf(client, schema, CALENDARS_MODULE_ID)) ||
    (await holdsItemsOf(client, schema, SUBSCRIBED_EVENTS_MODULE_ID)),
};
