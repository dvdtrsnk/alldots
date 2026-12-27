// What an Event is to the move of its project, read from its calendar, its remote state and who it involves.
import type { PoolClient } from "pg";
import { occurrenceDayOf } from "../../calendar/cancelledOccurrences.js";
import { EVENT_SERIES_ID_PROPERTY_KEY, SUBSCRIBED_EVENT_KEY_PROPERTY_KEY } from "../../calendar/eventOccurrenceId.js";
import { parseAddressListProperty } from "../../mail/addressListParsing.js";
import { isAccountCalendar, isOwnCalendar } from "../../calendar/calendarRowHooks.js";
import { readEventParticipantMetadata } from "../../calendar/eventParticipantEdgeHook.js";
import { baseSnapshotSchema } from "../../calendar/sync/calendarSyncSchemas.js";
import {
  getAccountOfCalendar,
  getEventRemoteState,
  resolveCalendarSyncIds,
  type CalendarSyncIds,
} from "../../calendar/sync/calendarSyncStore.js";
import { ACCOUNT_PUSH_ERROR_CODES, getEventPushState } from "../../calendar/sync/eventPushStore.js";
import { calendarAddressesOf, readCopyFacts } from "../../calendar/sync/syncedInvitations.js";
import { CALENDAR_LOCKS, type EventCalendarFacts } from "../../calendar/eventCalendarFactsStore.js";
import { getItemById, getItemsByIds } from "../../chokePoint/itemsStore.js";
import type { ItemRow } from "../../types.js";
import { requireDatabaseId, requireDefinition, type SystemSchema } from "../systemSchema.js";
import { mailUidOf } from "./eventMail.js";
import type { RefusedKind } from "./part.js";

export interface WaitingPush {
  eventItemId: string;
  accountItemId: string;
}

export type EventKind =
  /** Lives in the database alone: moves without a binding. */
  | { kind: "local" }
  /**
   * In an account calendar: moves and stays bound to it, as `sourceOfTruth` when the owner may write it and as `mirror`
   * when the calendar decides about it. `facts` is what the space keeps of the meeting, `null` for an open Event.
   */
  | {
      kind: "bound";
      calendarItemId: string;
      accountItemId: string;
      role: "sourceOfTruth" | "mirror";
      facts: EventCalendarFacts | null;
      calendarAddresses: string[];
      writable: boolean;
    }
  /** Guests invited by mail from the owner's mailbox, which stays: moves with the guests told to the space. */
  | { kind: "mailOrganizer" }
  /** A meeting that came as a mail invitation: moves, while the Invitations item stays with the owner. */
  | { kind: "mailGuest"; invitationItemId: string; mailboxItemId: string | null; meetingUid: string }
  /** The companion of a subscribed event: moves as an ordinary Event that nobody changes. */
  | { kind: "companion"; key: string }
  /**
   * Waits to reach the provider, or to move there, and is told apart only after that. `waiting` are the Events whose
   * push waits.
   */
  | { kind: "unsent"; waiting: readonly WaitingPush[] }
  /** `eventItemIds` are all the Events that are the reason, the changed days of a series when the days are. */
  | { kind: "refused"; eventItemIds: readonly string[]; accountItemId: string | null; part: RefusedKind };

const refused = (
  part: RefusedKind,
  eventItemIds: string | readonly string[],
  accountItemId: string | null = null,
): EventKind => ({
  kind: "refused",
  eventItemIds: typeof eventItemIds === "string" ? [eventItemIds] : eventItemIds,
  accountItemId,
  part,
});

export interface EventKindContext {
  client: PoolClient;
  ids: CalendarSyncIds;
  schema: SystemSchema;
}

/**
 * The kind of a series master or single Event, with the live days of the series that move with it, which may each
 * refuse it.
 */
export async function readEventKind(
  context: EventKindContext,
  master: ItemRow,
  days: readonly ItemRow[],
): Promise<EventKind> {
  const { client, ids } = context;
  const events = [master, ...days];
  const companionKey = master.properties[SUBSCRIBED_EVENT_KEY_PROPERTY_KEY];
  if (typeof companionKey === "string") {
    const mail = await mailKind(context, master, events, null);
    return mail.kind === "local" ? { kind: "companion", key: companionKey } : refused("mailEvents", master.id);
  }
  const calendar = await readCalendarOf(context, master.id);
  if (calendar === null || isOwnCalendar(calendar.properties.kind)) return ownKind(context, master, events);
  if (!isAccountCalendar(calendar.properties.kind)) return refused("calendarEvents", master.id);
  const accountItemId = await getAccountOfCalendar(client, ids, calendar.id);
  const account = accountItemId === null ? null : await getItemById(client, ids.mailboxesDatabaseId, accountItemId);
  if (account === null) return refused("calendarEvents", master.id);

  const remote = await getEventRemoteState(client, master.id);
  if (remote === null) {
    const push = await getEventPushState(client, master.id);
    if (push === null || push.status === "sent")
      return localOnly(await mailKind(context, master, events, account.id), master.id);
    return push.status === "pending"
      ? { kind: "unsent", waiting: [{ eventItemId: master.id, accountItemId: account.id }] }
      : refused("calendarEvents", master.id, account.id);
  }
  if (remote.calendarItemId !== calendar.id) {
    const push = await getEventPushState(client, master.id);
    return push?.status === "pending"
      ? { kind: "unsent", waiting: [{ eventItemId: master.id, accountItemId: account.id }] }
      : refused("calendarEvents", master.id, account.id);
  }
  const states = [remote];
  const stateEventIds = [master.id];
  const refusedDays: string[] = [];
  for (const day of days) {
    // A day moved to another calendar whose push was given up is in no calendar as the owner has it.
    const dayCalendar = await readCalendarOf(context, day.id);
    if (dayCalendar !== null && dayCalendar.id !== calendar.id) {
      const push = await getEventPushState(client, day.id);
      if (push?.status === "failed" || push?.status === "conflict") {
        refusedDays.push(day.id);
        continue;
      }
    }
    const state = await getEventRemoteState(client, day.id);
    if (state === null) continue;
    if (state.calendarItemId !== calendar.id) {
      refusedDays.push(day.id);
      continue;
    }
    states.push(state);
    stateEventIds.push(day.id);
  }
  const mail = localOnly(await mailKind(context, master, events, account.id), master.id);
  if (mail.kind === "refused") return mail;

  const snapshots = states.map((state) => baseSnapshotSchema.parse(state.baseSnapshot));
  const copies: EventCalendarFacts[] = [];
  const uncopied: string[] = [];
  for (const [index, snapshot] of snapshots.entries()) {
    const copy = await readCopyFacts(client, ids, calendar.id, snapshot);
    if (copy === null) uncopied.push(stateEventIds[index] ?? master.id);
    else copies.push(copy);
  }
  const refusedIds = [...refusedDays, ...uncopied];
  if (refusedIds.length > 0) return refused("calendarEvents", refusedIds, account.id);
  // The master says who the meeting is; a day with another organizer's or guests of its own locks the series too.
  const lock = CALENDAR_LOCKS.find((candidate) => copies.some((copy) => copy.lock === candidate)) ?? null;
  const [own] = copies;
  const [first] = snapshots;
  if (own === undefined || first === undefined) throw new Error("The Event has no snapshot of its calendar");
  return {
    kind: "bound",
    calendarItemId: calendar.id,
    accountItemId: account.id,
    role: lock === "organizedByOthers" || calendar.properties.readOnly === true ? "mirror" : "sourceOfTruth",
    facts: lock === null ? null : { ...own, lock },
    calendarAddresses: await calendarAddressesOf(client, ids, calendar.id),
    writable: calendar.properties.readOnly !== true,
  };
}

/**
 * An Event of no account calendar is local once the provider has let go of it: until a move out of an account calendar
 * is sent, it still has its remote event.
 */
async function ownKind(context: EventKindContext, master: ItemRow, events: readonly ItemRow[]): Promise<EventKind> {
  const { client, ids } = context;
  const waiting: WaitingPush[] = [];
  const held: string[] = [];
  let heldAccountItemId: string | null = null;
  for (const event of events) {
    const remote = await getEventRemoteState(client, event.id);
    if (remote === null) continue;
    const push = await getEventPushState(client, event.id);
    const accountItemId = await getAccountOfCalendar(client, ids, remote.calendarItemId);
    if (push?.status === "pending" && accountItemId !== null) {
      waiting.push({ eventItemId: event.id, accountItemId });
    } else {
      held.push(event.id);
      heldAccountItemId ??= accountItemId;
    }
  }
  if (held.length > 0) return refused("calendarEvents", held, heldAccountItemId);
  return waiting.length > 0 ? { kind: "unsent", waiting } : mailKind(context, master, events, null);
}

/** An Event in an account calendar that mail reaches too is not one of the kinds that move. */
function localOnly(kind: EventKind, eventItemId: string): EventKind {
  return kind.kind === "local" ? kind : refused("mailEvents", eventItemId);
}

/**
 * `local`, unless one of the Events came from a mail invitation or has a guest who was invited by mail. An invitation
 * that the calendar sync of `accountItemId` made is that account's meeting, not mail. A meeting reached by mail is one
 * series master or single Event with either an invitation or guests; anything else reached by mail is refused.
 */
async function mailKind(
  { client, schema }: EventKindContext,
  master: ItemRow,
  events: readonly ItemRow[],
  accountItemId: string | null,
): Promise<EventKind> {
  const eventIds = events.map((event) => event.id);
  const invitations = await readMailInvitations(client, schema, eventIds, accountItemId);
  const { rows } = await client.query<{ item_a: string; item_b: string; metadata: Record<string, unknown> }>(
    `SELECT item_a, item_b, metadata FROM item_relations WHERE tenant_id = app_tenant_default()
        AND relation_definition_id = $2 AND (item_a = ANY($1::uuid[]) OR item_b = ANY($1::uuid[]))`,
    [eventIds, requireDefinition(schema, "events.people").id],
  );
  const invited = rows.filter((row) => readEventParticipantMetadata(row.metadata).invitation !== null);
  if (invitations.length === 0 && invited.length === 0) return { kind: "local" };
  if (invitations.length === 0) {
    const onMaster = invited.every((row) => row.item_a === master.id || row.item_b === master.id);
    const uid = master.properties.icalUid;
    return onMaster && typeof uid === "string" && uid !== ""
      ? { kind: "mailOrganizer" }
      : refused("mailEvents", master.id);
  }
  const [invitation, ...others] = invitations;
  if (invitation === undefined || others.length > 0 || invited.length > 0 || invitation.eventId !== master.id) {
    return refused("mailEvents", master.id);
  }
  const { uid } = invitation;
  if (uid === null || uid === "") return refused("mailEvents", master.id);
  return {
    kind: "mailGuest",
    invitationItemId: invitation.invitationItemId,
    mailboxItemId: invitation.mailboxItemId,
    meetingUid: uid,
  };
}

/** The mail invitations of the Events: not those of the calendar sync of `accountItemId`. */
async function readMailInvitations(
  client: PoolClient,
  schema: SystemSchema,
  eventIds: readonly string[],
  accountItemId: string | null,
): Promise<{ eventId: string; invitationItemId: string; mailboxItemId: string | null; uid: string | null }[]> {
  const invitations = schema.properties.get("invitations.event")?.definition;
  if (!invitations) return [];
  const mailboxes = schema.properties.get("invitations.mailbox")?.definition;
  const { rows } = await client.query<{
    event_id: string;
    invitation_id: string;
    mailbox_id: string | null;
    uid: string | null;
  }>(
    `SELECT e.event_id, e.invitation_id, box.mailbox_id, item.properties->>'uid' AS uid
       FROM (SELECT CASE WHEN edge.item_a = ANY($1::uuid[]) THEN edge.item_a ELSE edge.item_b END AS event_id,
                    CASE WHEN edge.item_a = ANY($1::uuid[]) THEN edge.item_b ELSE edge.item_a END AS invitation_id,
                    edge.tenant_id
               FROM item_relations edge
              WHERE edge.tenant_id = app_tenant_default() AND edge.relation_definition_id = $2
                AND (edge.item_a = ANY($1::uuid[]) OR edge.item_b = ANY($1::uuid[]))) e
       JOIN items item ON item.tenant_id = e.tenant_id AND item.id = e.invitation_id
       LEFT JOIN LATERAL (
         SELECT CASE WHEN b.item_a = e.invitation_id THEN b.item_b ELSE b.item_a END AS mailbox_id
           FROM item_relations b
          WHERE b.tenant_id = e.tenant_id AND b.relation_definition_id = $3
            AND (b.item_a = e.invitation_id OR b.item_b = e.invitation_id)
          LIMIT 1
       ) box ON true
      WHERE box.mailbox_id IS DISTINCT FROM $4::uuid OR $4::uuid IS NULL
      ORDER BY e.event_id, e.invitation_id`,
    [eventIds, invitations.id, mailboxes?.id ?? null, accountItemId],
  );
  return rows.map((row) => ({
    eventId: row.event_id,
    invitationItemId: row.invitation_id,
    mailboxItemId: row.mailbox_id,
    uid: row.uid,
  }));
}

/** The live calendar of the Event, `null` without one. */
async function readCalendarOf({ client, ids }: EventKindContext, eventItemId: string): Promise<ItemRow | null> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT calendar.id FROM item_relations edge
       JOIN items calendar ON calendar.tenant_id = edge.tenant_id
        AND calendar.id = CASE WHEN edge.item_a = $1 THEN edge.item_b ELSE edge.item_a END
        AND calendar.database_id = $3 AND calendar.deleted_at IS NULL
      WHERE edge.tenant_id = app_tenant_default() AND edge.relation_definition_id = $2
        AND (edge.item_a = $1 OR edge.item_b = $1)
      ORDER BY calendar.id LIMIT 1`,
    [eventItemId, ids.calendarEventsRelationDefinitionId, ids.calendarsDatabaseId],
  );
  const id = rows[0]?.id;
  return id === undefined ? null : getItemById(client, ids.calendarsDatabaseId, id);
}

/** A series master or single Event with the live days of the series that move with it. */
export interface MovedSeries {
  master: ItemRow;
  days: ItemRow[];
  kind: EventKind;
}

/**
 * The Events among `itemIds`, classified, each series with its days. An Event of nothing but the database, the most of
 * them, is told apart with one query for all.
 */
export async function classifyEvents(
  client: PoolClient,
  schema: SystemSchema,
  itemIds: readonly string[],
): Promise<{ ids: CalendarSyncIds; series: MovedSeries[] }> {
  const ids = await resolveCalendarSyncIds(client);
  if (ids === null) throw new Error("The tenant has no calendar databases");
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND database_id = $2
      ORDER BY id`,
    [itemIds, requireDatabaseId(schema, "events")],
  );
  const items = await getItemsByIds(
    client,
    rows.map((row) => row.id),
  );
  const special = await listEventsBeyondTheDatabase(client, ids, schema, items);
  const seriesOf = (item: ItemRow) => item.properties[EVENT_SERIES_ID_PROPERTY_KEY];
  const series: MovedSeries[] = [];
  for (const master of items.filter((item) => typeof seriesOf(item) !== "string")) {
    const days = items.filter((day) => seriesOf(day) === master.id);
    const plain = [master, ...days].every((event) => !special.has(event.id));
    const kind: EventKind = plain ? { kind: "local" } : await readEventKind({ client, ids, schema }, master, days);
    series.push({ master, days, kind });
  }
  return { ids, series };
}

/** The Events that a calendar, a provider, mail or a subscription has a part in; every other one is `local`. */
async function listEventsBeyondTheDatabase(
  client: PoolClient,
  ids: CalendarSyncIds,
  schema: SystemSchema,
  events: readonly ItemRow[],
): Promise<Set<string>> {
  const eventIds = events.map((event) => event.id);
  const mailEdges = [requireDefinition(schema, "events.people").id];
  const invitations = schema.properties.get("invitations.event")?.definition;
  if (invitations) mailEdges.push(invitations.id);
  const { rows } = await client.query<{ id: string }>(
    `SELECT event_item_id AS id FROM event_remote_state
      WHERE tenant_id = app_tenant_default() AND event_item_id = ANY($1::uuid[])
     UNION
     SELECT event_item_id FROM calendar_event_push_state
      WHERE tenant_id = app_tenant_default() AND event_item_id = ANY($1::uuid[])
     UNION
     SELECT CASE WHEN item_a = ANY($1::uuid[]) THEN item_a ELSE item_b END FROM item_relations
      WHERE tenant_id = app_tenant_default() AND relation_definition_id = ANY($2::uuid[])
        AND (item_a = ANY($1::uuid[]) OR item_b = ANY($1::uuid[]))
     UNION
     SELECT CASE WHEN edge.item_a = ANY($1::uuid[]) THEN edge.item_a ELSE edge.item_b END
       FROM item_relations edge
       JOIN items calendar ON calendar.tenant_id = edge.tenant_id AND calendar.database_id = $4
        AND calendar.id = CASE WHEN edge.item_a = ANY($1::uuid[]) THEN edge.item_b ELSE edge.item_a END
      WHERE edge.tenant_id = app_tenant_default() AND edge.relation_definition_id = $3
        AND (edge.item_a = ANY($1::uuid[]) OR edge.item_b = ANY($1::uuid[]))
        AND calendar.properties ->> 'kind' IS DISTINCT FROM 'own'`,
    [eventIds, mailEdges, ids.calendarEventsRelationDefinitionId, ids.calendarsDatabaseId],
  );
  const found = new Set(rows.map((row) => row.id));
  for (const event of events) {
    if (typeof event.properties[SUBSCRIBED_EVENT_KEY_PROPERTY_KEY] === "string") found.add(event.id);
  }
  return found;
}

/** Why a project cannot move for one of its Events. */
export type EventBlockReason = "eventsNotSaved" | "calendarSignIn";

/** One Event that stands in the way, as a person is told: `account` is the address of the calendar's account. */
export interface EventInTheWay {
  id: string;
  name: string | null;
  date: string | null;
  account: string | null;
}

export interface EventsInTheWay {
  reason: EventBlockReason;
  events: readonly [EventInTheWay, ...EventInTheWay[]];
}

/**
 * Every Event among `itemIds` that keeps the project from moving, by date and then by name; `null` without one.
 * `eventsNotSaved` are those no part can move, because their calendar does not have them; `calendarSignIn` those that
 * wait for an account only a new sign-in lets reach. With both, the first ones are told.
 */
export async function readEventsInTheWay(
  client: PoolClient,
  schema: SystemSchema,
  itemIds: readonly string[],
): Promise<EventsInTheWay | null> {
  return eventsInTheWayOf(client, await classifyEvents(client, schema, itemIds));
}

/** `readEventsInTheWay` for a caller that needs the kinds too and has classified the Events. */
export async function eventsInTheWayOf(
  client: PoolClient,
  { ids, series }: Awaited<ReturnType<typeof classifyEvents>>,
): Promise<EventsInTheWay | null> {
  const notSaved: EventInTheWay[] = [];
  const signIn: EventInTheWay[] = [];
  const meetings = new Map<string, MovedSeries[]>();
  const tell = async (
    { master, days }: MovedSeries,
    eventItemId: string,
    accountItemId: string | null,
    into: EventInTheWay[],
  ): Promise<void> => {
    const event = [master, ...days].find((item) => item.id === eventItemId) ?? master;
    const { name, date } = event.properties;
    into.push({
      id: event.id,
      name: typeof name === "string" && name !== "" ? name : null,
      date: (event === master ? null : occurrenceDayOf(event.properties)) ?? (typeof date === "string" ? date : null),
      account: await readAccountAddress(client, ids, accountItemId),
    });
  };
  for (const moved of series) {
    const { master, days, kind } = moved;
    if (kind.kind === "mailOrganizer" || kind.kind === "mailGuest") {
      const uid = mailUidOf({ master, kind });
      if (uid !== null) meetings.set(uid, [...(meetings.get(uid) ?? []), moved]);
    }
    // A mirror has no push state, so a change that was given up could be shown nowhere in the space.
    if (kind.kind === "bound" && kind.facts !== null && kind.role === "mirror") {
      for (const event of [master, ...days]) {
        const push = await getEventPushState(client, event.id);
        if (push?.status === "conflict" || push?.status === "failed") {
          await tell(moved, event.id, kind.accountItemId, notSaved);
        }
      }
    }
    if (kind.kind === "refused") {
      for (const eventItemId of kind.eventItemIds) await tell(moved, eventItemId, kind.accountItemId, notSaved);
    }
    if (kind.kind !== "unsent") continue;
    for (const { eventItemId, accountItemId } of kind.waiting) {
      const code = (await getEventPushState(client, eventItemId))?.lastErrorCode;
      if (ACCOUNT_PUSH_ERROR_CODES.some((candidate) => candidate === code)) {
        await tell(moved, eventItemId, accountItemId, signIn);
      }
    }
  }
  // The answers that mail brings name one Event of the space by the UID.
  for (const sharing of meetings.values()) {
    if (sharing.length < 2) continue;
    for (const moved of sharing) await tell(moved, moved.master.id, null, notSaved);
  }
  return eventsInTheWay(notSaved, signIn);
}

/** The answer for the Events of each kind, those not saved first, by date and then by name; `null` without any. */
export function eventsInTheWay(
  notSaved: readonly EventInTheWay[],
  signIn: readonly EventInTheWay[],
): EventsInTheWay | null {
  const byDate = (a: EventInTheWay, b: EventInTheWay): number =>
    (a.date ?? "").localeCompare(b.date ?? "") ||
    (a.name ?? "").localeCompare(b.name ?? "") ||
    a.id.localeCompare(b.id);
  for (const [reason, found] of [
    ["eventsNotSaved", notSaved],
    ["calendarSignIn", signIn],
  ] as const) {
    const [first, ...rest] = [...found].sort(byDate);
    if (first !== undefined) return { reason, events: [first, ...rest] };
  }
  return null;
}

async function readAccountAddress(
  client: PoolClient,
  ids: CalendarSyncIds,
  accountItemId: string | null,
): Promise<string | null> {
  if (accountItemId === null) return null;
  const account = await getItemById(client, ids.mailboxesDatabaseId, accountItemId);
  return parseAddressListProperty(account?.properties.addresses)[0] ?? null;
}
