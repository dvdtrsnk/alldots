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
import { accountOwnAddresses } from "../../calendar/sync/syncedInvitations.js";
import { getItemById } from "../../chokePoint/itemsStore.js";
import { normalizeEmailAddress } from "../../mail/personEmailIndexStore.js";
import type { ItemRow } from "../../types.js";
import { requireDefinition, type SystemSchema } from "../systemSchema.js";
import { finds, type RefusedKind } from "./part.js";

export type EventKind =
  /** Lives in the database alone: moves without a binding. */
  | { kind: "local" }
  /** In a writable account calendar the owner organizes, without guests: moves and stays bound to it. */
  | { kind: "bound"; calendarItemId: string; accountItemId: string }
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
  if (master.properties[SUBSCRIBED_EVENT_KEY_PROPERTY_KEY] !== undefined) return refused("calendarEvents");
  const calendar = await readCalendarOf(context, master.id);
  if (calendar === null || isOwnCalendar(calendar.properties.kind)) return ownKind(context, [master, ...days]);
  if (!isAccountCalendar(calendar.properties.kind) || calendar.properties.readOnly === true) {
    return refused("calendarEvents");
  }
  const accountItemId = await getAccountOfCalendar(client, ids, calendar.id);
  const account = accountItemId === null ? null : await getItemById(client, ids.mailboxesDatabaseId, accountItemId);
  if (account === null) return refused("calendarEvents");
  const own = new Set(await accountOwnAddresses(client, account.id, account.properties));

  const remote = await getEventRemoteState(client, master.id);
  if (remote === null) {
    const push = await getEventPushState(client, master.id);
    if (push === null || push.status === "sent") return mailKind(context, [master, ...days]);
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
  for (const state of states) {
    const { organizer, attendees } = baseSnapshotSchema.parse(state.baseSnapshot);
    const isOwn = (email: string | null) => email !== null && own.has(normalizeEmailAddress(email));
    const organizerEmail = organizer?.email ?? null;
    if (organizerEmail !== null && !isOwn(organizerEmail)) return refused("calendarEvents");
    if (attendees.some((attendee) => !isOwn(attendee.email))) return refused("calendarEvents");
  }
  const mail = await mailKind(context, [master, ...days]);
  if (mail.kind === "refused") return mail;
  return { kind: "bound", calendarItemId: calendar.id, accountItemId: account.id };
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
  return mailKind(context, events);
}

/** `local`, unless one of the Events came from a mail invitation or has a guest who was invited by mail. */
async function mailKind({ client, schema }: EventKindContext, events: readonly ItemRow[]): Promise<EventKind> {
  const eventIds = events.map((event) => event.id);
  const invitations = schema.properties.get("invitations.event")?.definition;
  if (
    invitations &&
    (await finds(
      client,
      `SELECT 1 FROM item_relations WHERE tenant_id = app_tenant_default() AND relation_definition_id = $2
          AND (item_a = ANY($1::uuid[]) OR item_b = ANY($1::uuid[]))`,
      [eventIds, invitations.id],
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
