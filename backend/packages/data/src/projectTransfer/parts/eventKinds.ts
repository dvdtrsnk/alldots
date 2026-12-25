// What an Event is to the move of its project, read from its calendar, its remote state and who it involves.
import type { PoolClient } from "pg";
import { isAccountCalendar, isOwnCalendar } from "../../calendar/calendarRowHooks.js";
import { readEventParticipantMetadata } from "../../calendar/eventParticipantEdgeHook.js";
import { SUBSCRIBED_EVENT_KEY_PROPERTY_KEY } from "../../calendar/eventOccurrenceId.js";
import { baseSnapshotSchema } from "../../calendar/sync/calendarSyncSchemas.js";
import {
  getAccountOfCalendar,
  getEventRemoteState,
  type CalendarSyncIds,
} from "../../calendar/sync/calendarSyncStore.js";
import { getEventPushState } from "../../calendar/sync/eventPushStore.js";
import { ownOrganizerOf, readCopyFacts } from "../../calendar/sync/syncedInvitations.js";
import { CALENDAR_LOCKS, type EventCalendarFacts } from "../../calendar/eventCalendarFactsStore.js";
import { getItemById } from "../../chokePoint/itemsStore.js";
import type { ItemRow } from "../../types.js";
import { requireDefinition, type SystemSchema } from "../systemSchema.js";
import type { RefusedKind } from "./part.js";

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
      ownOrganizer: string | null;
      writable: boolean;
    }
  /** Guests invited by mail from the owner's mailbox, which stays: moves with the guests told to the space. */
  | { kind: "mailOrganizer" }
  /** A meeting that came as a mail invitation: moves, while the Invitations item stays with the owner. */
  | { kind: "mailGuest"; invitationItemId: string; mailboxItemId: string | null; meetingUid: string }
  /** The companion of a subscribed event: moves as an ordinary Event that nobody changes. */
  | { kind: "companion"; key: string }
  /** Waits to reach the provider, or to move there, and is told apart only after that. */
  | { kind: "unsent"; accountItemId: string }
  | { kind: "refused"; part: RefusedKind };

const refused = (part: RefusedKind): EventKind => ({ kind: "refused", part });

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
    return mail.kind === "local" ? { kind: "companion", key: companionKey } : refused("mailEvents");
  }
  const calendar = await readCalendarOf(context, master.id);
  if (calendar === null || isOwnCalendar(calendar.properties.kind)) return ownKind(context, master, events);
  if (!isAccountCalendar(calendar.properties.kind)) return refused("calendarEvents");
  const accountItemId = await getAccountOfCalendar(client, ids, calendar.id);
  const account = accountItemId === null ? null : await getItemById(client, ids.mailboxesDatabaseId, accountItemId);
  if (account === null) return refused("calendarEvents");

  const remote = await getEventRemoteState(client, master.id);
  if (remote === null) {
    const push = await getEventPushState(client, master.id);
    if (push === null || push.status === "sent") return localOnly(await mailKind(context, master, events, account.id));
    return push.status === "pending" ? { kind: "unsent", accountItemId: account.id } : refused("calendarEvents");
  }
  if (remote.calendarItemId !== calendar.id) {
    const push = await getEventPushState(client, master.id);
    return push?.status === "pending" ? { kind: "unsent", accountItemId: account.id } : refused("calendarEvents");
  }
  const states = [remote];
  for (const day of days) {
    const state = await getEventRemoteState(client, day.id);
    if (state === null) continue;
    if (state.calendarItemId !== calendar.id) return refused("calendarEvents");
    states.push(state);
  }
  const mail = localOnly(await mailKind(context, master, events, account.id));
  if (mail.kind === "refused") return mail;

  const snapshots = states.map((state) => baseSnapshotSchema.parse(state.baseSnapshot));
  const copies: EventCalendarFacts[] = [];
  for (const snapshot of snapshots) {
    const copy = await readCopyFacts(client, ids, calendar.id, snapshot);
    if (copy === null) return refused("calendarEvents");
    copies.push(copy);
  }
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
    ownOrganizer: await ownOrganizerOf(client, ids, calendar.id, first.organizer),
    writable: calendar.properties.readOnly !== true,
  };
}

/**
 * An Event of no account calendar is local once the provider has let go of it: until a move out of an account calendar
 * is sent, it still has its remote event.
 */
async function ownKind(context: EventKindContext, master: ItemRow, events: readonly ItemRow[]): Promise<EventKind> {
  const { client, ids } = context;
  for (const event of events) {
    const remote = await getEventRemoteState(client, event.id);
    if (remote === null) continue;
    const push = await getEventPushState(client, event.id);
    const accountItemId = await getAccountOfCalendar(client, ids, remote.calendarItemId);
    return push?.status === "pending" && accountItemId !== null
      ? { kind: "unsent", accountItemId }
      : refused("calendarEvents");
  }
  return mailKind(context, master, events, null);
}

/** An Event in an account calendar that mail reaches too is not one of the kinds that move. */
function localOnly(kind: EventKind): EventKind {
  return kind.kind === "local" ? kind : refused("mailEvents");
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
    return onMaster && typeof uid === "string" && uid !== "" ? { kind: "mailOrganizer" } : refused("mailEvents");
  }
  const [invitation, ...others] = invitations;
  if (invitation === undefined || others.length > 0 || invited.length > 0 || invitation.eventId !== master.id) {
    return refused("mailEvents");
  }
  const { uid } = invitation;
  if (uid === null || uid === "") return refused("mailEvents");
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
