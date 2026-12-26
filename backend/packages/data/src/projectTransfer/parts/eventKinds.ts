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
import { isOrganizerCalendar, readCopyFacts } from "../../calendar/sync/syncedInvitations.js";
import { CALENDAR_LOCKS, type EventCalendarFacts } from "../../calendar/eventCalendarFactsStore.js";
import { getItemById } from "../../chokePoint/itemsStore.js";
import type { ItemRow } from "../../types.js";
import { requireDefinition, type SystemSchema } from "../systemSchema.js";
import { finds, type RefusedKind } from "./part.js";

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
      organizerCalendar: boolean;
      writable: boolean;
    }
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
    const mail = await mailKind(context, events, null);
    return mail.kind === "refused" ? mail : { kind: "companion", key: companionKey };
  }
  const calendar = await readCalendarOf(context, master.id);
  if (calendar === null || isOwnCalendar(calendar.properties.kind)) return ownKind(context, events);
  if (!isAccountCalendar(calendar.properties.kind)) return refused("calendarEvents");
  const accountItemId = await getAccountOfCalendar(client, ids, calendar.id);
  const account = accountItemId === null ? null : await getItemById(client, ids.mailboxesDatabaseId, accountItemId);
  if (account === null) return refused("calendarEvents");

  const remote = await getEventRemoteState(client, master.id);
  if (remote === null) {
    const push = await getEventPushState(client, master.id);
    if (push === null || push.status === "sent") return mailKind(context, events, account.id);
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
  const mail = await mailKind(context, events, account.id);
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
    organizerCalendar: await isOrganizerCalendar(client, ids, calendar.id, first.organizer),
    writable: calendar.properties.readOnly !== true,
  };
}

/**
 * An Event of no account calendar is local once the provider has let go of it: until a move out of an account calendar
 * is sent, it still has its remote event.
 */
async function ownKind(context: EventKindContext, events: readonly ItemRow[]): Promise<EventKind> {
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
  return mailKind(context, events, null);
}

/**
 * `local`, unless one of the Events came from a mail invitation or has a guest who was invited by mail. An invitation
 * that the calendar sync of `accountItemId` made is that account's meeting, not mail.
 */
async function mailKind(
  { client, schema }: EventKindContext,
  events: readonly ItemRow[],
  accountItemId: string | null,
): Promise<EventKind> {
  const eventIds = events.map((event) => event.id);
  const invitations = schema.properties.get("invitations.event")?.definition;
  const mailboxes = schema.properties.get("invitations.mailbox")?.definition;
  if (
    invitations &&
    (await finds(
      client,
      `SELECT 1 FROM item_relations edge
        WHERE edge.tenant_id = app_tenant_default() AND edge.relation_definition_id = $2
          AND (edge.item_a = ANY($1::uuid[]) OR edge.item_b = ANY($1::uuid[]))
          AND NOT EXISTS (SELECT 1 FROM item_relations box
                           WHERE box.tenant_id = edge.tenant_id AND box.relation_definition_id = $3
                             AND (box.item_a = $4 AND box.item_b IN (edge.item_a, edge.item_b)
                               OR box.item_b = $4 AND box.item_a IN (edge.item_a, edge.item_b)))`,
      [eventIds, invitations.id, mailboxes?.id ?? null, accountItemId],
    ))
  ) {
    return refused("mailEvents");
  }
  const { rows } = await client.query<{ metadata: Record<string, unknown> }>(
    `SELECT metadata FROM item_relations WHERE tenant_id = app_tenant_default() AND relation_definition_id = $2
        AND (item_a = ANY($1::uuid[]) OR item_b = ANY($1::uuid[]))`,
    [eventIds, requireDefinition(schema, "events.people").id],
  );
  if (rows.some((row) => readEventParticipantMetadata(row.metadata).invitation !== null)) return refused("mailEvents");
  return { kind: "local" };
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
