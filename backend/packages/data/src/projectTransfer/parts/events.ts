// The part `events` of a shared project. An Event moves when it lives in the database, when it is in an account
// calendar, which it stays bound to (as `mirror` when the calendar decides about it), when it is the companion of a
// subscribed event, or when it is reached by mail alone, whose mail stays with the owner (`eventMail.ts`). An Event
// that only a task names stays behind a pointer. No write, mail or invitation goes to a provider because of the move.
import { insertDaysElsewhere } from "../../calendar/eventDaysElsewhereStore.js";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { insertActiveSpaceEventBinding, putCalendarAddresses } from "../../calendar/calendarBindingStore.js";
import {
  exceptionDatesWithStarts,
  namesStart,
  occurrenceDayOf,
  readCancelledStarts,
} from "../../calendar/cancelledOccurrences.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../../calendar/eventOccurrenceId.js";
import { deleteProposalsOfEvents } from "../../calendar/eventMergeProposals.js";
import { putEventCalendarFacts } from "../../calendar/eventCalendarFactsStore.js";
import { hasWaitingInvitationReply } from "../../calendar/invitationReplyJob.js";
import { hasWaitingInvitationRespond } from "../../calendar/sync/invitationRespondJob.js";
import { lockInvitationOfEvent } from "../../calendar/sync/syncedInvitations.js";
import { SUBSCRIBED_EVENT_KEY_PROPERTY_KEY } from "../../calendar/eventOccurrenceId.js";
import { insertSharedCompanions } from "../../calendar/sharedCompanionEvents.js";
import { BOUND_EVENT_RESPONSE_PROPERTY_KEY } from "../../calendar/sync/boundEventReplyHooks.js";
import { upsertMemberValue } from "../../personalValues/memberPropertyValuesStore.js";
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
import { insertMailMeetings, mailUidOf, takeMailMeetings, tryLockMeetingUid } from "./eventMail.js";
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
  const uids: string[] = [];
  for (const { master, kind } of series) {
    if (kind.kind === "refused") throw projectNotShareable(kind.part);
    const uid = kind.kind === "mailOrganizer" || kind.kind === "mailGuest" ? mailUidOf({ master, kind }) : null;
    if (uid !== null) uids.push(uid);
  }
  // The answers that mail brings name one Event of the space by the UID.
  if (new Set(uids).size < uids.length) throw projectNotShareable("mailEvents");
  return found;
}

/** Holds the accounts whose calendars the Events are in, so no sync pass runs beside the move. */
async function guardAccounts(client: PoolClient, set: ProjectSet): Promise<void> {
  const { series } = await classify(client, set.schema, set.itemIds);
  const accounts = new Set<string>();
  for (const { master, kind } of series) {
    if (kind.kind === "bound" || kind.kind === "unsent") accounts.add(kind.accountItemId);
    if (kind.kind === "mailOrganizer" || kind.kind === "mailGuest") {
      const uid = mailUidOf({ master, kind });
      if (uid !== null) await tryLockMeetingUid(client, uid);
    }
  }
  for (const accountItemId of [...accounts].sort()) {
    await lockAccountOrWait(client, accountItemId);
  }
}

interface TakenSeries {
  series: MovedSeries;
  /** The days whose items are in another project, which the series in the space leaves out. */
  daysElsewhere: string[];
  pushes: readonly TakenEventPush[];
  /** Whether the series in the space leaves out a day the provider still has. */
  cancels: boolean;
}

const isGivenUp = (push: TakenEventPush): boolean => push.status === "conflict" || push.status === "failed";

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/**
 * The days the series in the space leaves out: those cancelled here, whose items stay with the owner, and those of the
 * items that are in another project. `cancels` says whether the provider of a bound series still has a cancelled one;
 * a day of another project is deleted nowhere.
 */
async function readLeftOutDays(client: PoolClient, { master, days, kind }: MovedSeries) {
  if (!isEventSeriesRow(master.properties)) return { exceptionDates: null, cancels: false, daysElsewhere: [] };
  const cancelled = await readCancelledStarts(client, master.databaseId, master);
  const elsewhere = await readDaysLeftBehind(client, master, days);
  const exceptionDates = exceptionDatesWithStarts(master.properties, [...cancelled, ...elsewhere]);
  let cancels = false;
  if (kind.kind === "bound") {
    const remote = await getEventRemoteState(client, master.id);
    const fields = remote?.baseSnapshot.fields;
    const sent =
      readExceptionDates(
        typeof fields === "object" && fields !== null && "exceptionDates" in fields ? fields.exceptionDates : null,
      ) ?? [];
    cancels = exceptionDatesWithStarts(master.properties, cancelled).some((start) => !namesStart(sent, start));
  }
  return { exceptionDates, cancels, daysElsewhere: elsewhere };
}

async function takeEvents(half: TransferHalf, set: ProjectSet, target: SystemSchema): Promise<PartInsert> {
  const { client, transfer } = half;
  const { ids, series } = await classify(client, set.schema, set.itemIds);
  if (series.length === 0) return () => Promise.resolve();
  const zone = await getSystemTimezone(client);
  const eventIds = series.flatMap(({ master, days }) => [master.id, ...days.map((day) => day.id)]);

  const taken: TakenSeries[] = [];
  const companions: { key: string; eventId: string }[] = [];
  const responses: { eventId: string; response: string }[] = [];
  const patches: { itemId: string; properties: Record<string, unknown>; snapshotZone: string | null }[] = [];
  const bound: { eventItemId: string; spaceEventId: string }[] = [];
  for (const moved of series) {
    const { master, days, kind } = moved;
    if (kind.kind === "refused") throw projectNotShareable(kind.part);
    if (kind.kind === "unsent") throw new NotPreparedError("an event waits to reach its provider");
    if (kind.kind === "bound" && (await hasWaitingAttendeesChange(client, master.id))) {
      throw new NotPreparedError("a change of guests waits");
    }
    const { exceptionDates, cancels, daysElsewhere } = await readLeftOutDays(client, moved);
    if (kind.kind === "companion") companions.push({ key: kind.key, eventId: master.id });
    const response = kind.kind === "bound" ? await readOwnResponse(client, master.id) : null;
    if (response !== null) responses.push({ eventId: master.id, response });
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
    // A locked series records no change for its source at the move, so what waits has to reach the provider first.
    if (kind.kind === "bound" && kind.facts !== null && pushes.some((push) => push.status === "pending")) {
      throw new NotPreparedError("an event waits to reach its provider");
    }
    // A mirror has no push state, so a change that was given up could be shown nowhere in the space.
    if (kind.kind === "bound" && kind.facts !== null && kind.role === "mirror" && pushes.some(isGivenUp)) {
      throw projectNotShareable("calendarEvents");
    }
    taken.push({ series: moved, pushes, cancels, daysElsewhere });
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
  await insertSharedCompanions(client, transfer.spaceTenantId, companions);
  const meetings = series.flatMap(({ master, kind }) =>
    kind.kind === "mailOrganizer" || kind.kind === "mailGuest" ? [{ master, kind }] : [],
  );
  const mail = await takeMailMeetings(half, set.schema, meetings, zone, responses);

  return async (half) => {
    await placeInCalendar(half.client, target, eventIds);
    await applyPatches(half.client, patches, zone);
    await removeCompanionKeys(half.client, companions);
    await insertFacts(half.client, taken);
    await insertMailMeetings(half.client, target, mail);
    for (const { series: moved, daysElsewhere } of taken) {
      if (daysElsewhere.length > 0) await insertDaysElsewhere(half.client, moved.master.id, daysElsewhere);
    }
    await insertOwnResponses(half, target, responses);
    await bindInSpace(half, taken);
  };
}

/** A companion in the space is an ordinary Event: its key stays with the owner, in `shared_companion_events`. */
async function removeCompanionKeys(client: PoolClient, companions: readonly { eventId: string }[]): Promise<void> {
  const { rowCount } = await client.query(
    `UPDATE items SET properties = properties - $2::text
      WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])`,
    [companions.map(({ eventId }) => eventId), SUBSCRIBED_EVENT_KEY_PROPERTY_KEY],
  );
  requireRowCount({ rowCount }, companions.length, "the move of companion events");
}

async function insertFacts(client: PoolClient, taken: readonly TakenSeries[]): Promise<void> {
  for (const { series } of taken) {
    const { master, kind } = series;
    if (kind.kind === "companion") {
      await putEventCalendarFacts(client, master.id, { lock: "readOnlyCalendar", organizer: null, attendees: [] });
    } else if (kind.kind === "bound" && kind.facts !== null) {
      await putEventCalendarFacts(client, master.id, kind.facts);
    }
  }
}

/**
 * The answer the owner gave the meeting's invitation, which stays with them; `null` without one. The move waits for an
 * answer that is still on its way.
 */
async function readOwnResponse(client: PoolClient, eventItemId: string): Promise<string | null> {
  const invitation = await lockInvitationOfEvent(client, eventItemId);
  if (invitation === null) return null;
  if (
    (await hasWaitingInvitationRespond(client, invitation.id)) ||
    (await hasWaitingInvitationReply(client, invitation.id))
  ) {
    throw new NotPreparedError("an answer to an invitation waits");
  }
  const { status } = invitation.properties;
  return status === "accepted" || status === "tentative" || status === "declined" ? status : null;
}

/** The owner's answer to a meeting, as their own value: no hook runs, so no reply goes out. */
async function insertOwnResponses(
  { client, transfer }: TransferHalf,
  target: SystemSchema,
  responses: readonly { eventId: string; response: string }[],
): Promise<void> {
  const propertyId = target.properties.get(`events.${BOUND_EVENT_RESPONSE_PROPERTY_KEY}`)?.id;
  for (const { eventId, response } of responses) {
    if (propertyId === undefined) throw new Error("The space has no response property");
    await upsertMemberValue(client, { userId: transfer.ownerUserId, itemId: eventId, propertyId, value: response });
  }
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
  for (const { series, pushes, cancels } of taken) {
    const { kind } = series;
    if (kind.kind !== "bound") continue;
    const masterId = series.master.id;
    const binding = await insertActiveSpaceEventBinding(client, {
      spaceId,
      eventId: masterId,
      userId: transfer.ownerUserId,
      role: kind.role,
      calendarItemId: kind.calendarItemId,
      writable: kind.writable,
      privateDetails: false,
      merged: false,
    });
    await putCalendarAddresses(client, transfer.ownerUserId, kind.calendarItemId, kind.calendarAddresses);
    // A locked series sends nothing at the move: not to a mirror, and nothing its guests would be told of. A push that
    // was given up stays shown on the source.
    const locked = kind.facts !== null;
    if (locked && kind.role === "mirror") {
      await enqueueCalendarSpaceEventPairing(client, spaceId, { eventId: masterId });
      continue;
    }
    const moving = new Set([masterId, ...series.days.map((day) => day.id)]);
    let masterPush: TakenEventPush["status"] | null = null;
    for (const push of pushes) {
      if (!moving.has(push.eventItemId) || push.status === "sent") continue;
      if (push.eventItemId === masterId) masterPush = push.status;
      if (push.status !== "pending") {
        await insertSettledBoundEventPush(client, push.eventItemId, binding.id, {
          status: push.status,
          errorCode: push.lastErrorCode,
        });
      } else if (!locked) {
        await recordBoundEventPushIntent(client, push.eventItemId, "update", binding.id, {
          restoresDay: isRestoredDayCode(push.lastErrorCode),
        });
        await enqueueCalendarBoundEventPush(client, push.eventItemId);
      }
    }
    // A cancellation that waits is sent also beside a push of the series that is held in conflict or failed.
    const cancellationWaits = pushes.some((push) => !moving.has(push.eventItemId) && push.status === "pending");
    if (!locked && cancels && masterPush !== "pending" && (cancellationWaits || masterPush === null)) {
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
      event_days_elsewhere: {
        class: "rebuilt",
        columns: {
          series_id: "item",
          item_series_id: { holds: ["item"], never: "names the series the day's item names, which keeps its id" },
        },
      },
      member_calendar_addresses: {
        class: "rebuilt",
        columns: {
          user_id: "user",
          calendar_item_id: { holds: ["item"], never: "a calendar never moves" },
          addresses: [],
        },
      },
      event_calendar_facts: {
        class: "rebuilt",
        columns: {
          event_id: "item",
          organizer: [],
          attendees: [],
          invited_by: { holds: ["user"], never: "names the owner, who stays a user" },
        },
      },
      shared_event_mail: {
        class: "rebuilt",
        columns: {
          space_tenant_id: { holds: ["tenant"], never: "names the space the event is in" },
          event_id: { holds: ["item"], never: "names an event of a space" },
          mailbox_item_id: { holds: ["item"], never: "names the owner's mailbox, which stays" },
          invitation_item_id: { holds: ["item"], never: "names the owner's Invitations item, which stays" },
          guests: { holds: ["item"], never: "names the owner's people, which stay" },
          adopted: [],
        },
      },
      shared_companion_events: {
        class: "rebuilt",
        columns: {
          companion_key: { holds: ["item"], never: "names the feed's calendar, which stays" },
          space_tenant_id: { holds: ["tenant"], never: "names the space the event is in" },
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
