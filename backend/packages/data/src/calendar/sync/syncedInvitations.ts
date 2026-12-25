// The invitations of an internet account with Calendars on come from its synced calendars, not from iMIP mail: a
// synced Event in which one of the account's addresses is an attendee still to answer (NEEDS-ACTION) and someone else
// is the organizer gets an Invitations row linked to it, and the provider's deletion of the Event cancels it. Runs in
// the sync's apply transaction, after its Event writes. An answer given in the app to a meeting already answered
// elsewhere creates its row through `ensureSyncedInvitation`.
import type { PoolClient } from "pg";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { getItemById, lockItemById } from "../../chokePoint/itemsStore.js";
import { createItemWithClient, updateItemWithClient } from "../../chokePoint/itemWrites.js";
import { getPropertyByKey } from "../../chokePoint/propertiesStore.js";
import type { SystemRelationWriteContext } from "../../chokePoint/relationEdgeContext.js";
import { createRelationWithClient } from "../../chokePoint/relationOps.js";
import { getRelationDefinitionByPropertyId, listRelationsForItem, otherSide } from "../../chokePoint/relationsStore.js";
import { wallClockToInstant } from "../../calendarTime.js";
import { parseAddressListProperty } from "../../mail/addressListParsing.js";
import { getMailServerSettings } from "../../mail/mailServerSettingsStore.js";
import { normalizeEmailAddress } from "../../mail/personEmailIndexStore.js";
import { resolveNotificationsBySource } from "../../notifications/notificationsStore.js";
import { INVITATIONS_MODULE_ID } from "../../seed/invitationsKeys.js";
import { getSystemTimezone } from "../../systemSettings.js";
import { assertValidTimezone } from "../../timezone.js";
import type { ItemRow } from "../../types.js";
import { CALENDAR_MODULE_ID } from "../calendarModuleId.js";
import { lockInvitationOfUid, notifyInvitation } from "../invitationRows.js";
import { logger } from "../logger.js";
import { factsOfCopy, type EventCalendarFacts } from "../eventCalendarFactsStore.js";
import type { RemoteEvent, RemoteParticipant } from "./adapter.js";
import { getAccountOfCalendar, getCalendarRemoteState, type CalendarSyncIds } from "./calendarSyncStore.js";

const CALENDAR_RELATION_CONTEXT: SystemRelationWriteContext = { ownerProcess: CALENDAR_MODULE_ID };

/** The keys this module writes from the provider's Event; the ingest of an iMIP request writes the same ones. */
const FIELD_KEYS = [
  "title",
  "startsAt",
  "endsAt",
  "timeZone",
  "allDay",
  "place",
  "organizerName",
  "organizerEmail",
  "sequence",
] as const;
const CREATE_KEYS = [...FIELD_KEYS, "status", "kind", "uid"] as const;
const UPDATE_KEYS = [...FIELD_KEYS, "status", "respondedAt"] as const;

/** The account's own attendance, as the providers' values map onto it; any other value is no invitation. */
type SelfStatus = "needsAction" | "accepted" | "tentative" | "declined";

export type ParticipationStatus = SelfStatus;

const SELF_STATUSES: ReadonlyMap<string, SelfStatus> = new Map([
  // CalDAV `PARTSTAT`, Google `responseStatus`, Graph `responseStatus.response`, lower-cased.
  ["needs-action", "needsAction"],
  ["needsaction", "needsAction"],
  ["notresponded", "needsAction"],
  ["accepted", "accepted"],
  ["tentative", "tentative"],
  ["tentativelyaccepted", "tentative"],
  ["declined", "declined"],
]);

/**
 * A participant's status as the providers' values map onto the four; an absent status is NEEDS-ACTION, the iCalendar
 * default, and any other value (`DELEGATED`, Graph `none`, …) is `null`.
 */
export function participationStatusOf(status: string | null): ParticipationStatus | null {
  return status === null ? "needsAction" : (SELF_STATUSES.get(status.toLowerCase()) ?? null);
}

/** An Event the apply wrote, or whose provider snapshot changed, in this pass. */
export interface RestatedEvent {
  eventItemId: string;
  calendarItemId: string;
  event: RemoteEvent;
}

/**
 * The account's addresses: every line of `Mailboxes.addresses` and a password account's login name when it is an
 * address, normalized.
 */
export async function accountOwnAddresses(
  client: PoolClient,
  accountItemId: string,
  properties: Record<string, unknown>,
): Promise<string[]> {
  const addresses = parseAddressListProperty(properties.addresses);
  const username = (await getMailServerSettings(client, accountItemId))?.username;
  if (username !== undefined && username.includes("@")) addresses.push(username);
  return [...new Set(addresses.map(normalizeEmailAddress))];
}

/**
 * The provider's own report first (Google `self`, Graph `responseStatus`), else the attendee with one of the
 * account's addresses; an attendee without a status is NEEDS-ACTION, the iCalendar default. `null`: the account is
 * no attendee, or its status is none of the four (`DELEGATED`, Graph `none` or `organizer`).
 */
function selfStatusOf(event: RemoteEvent, ownAddresses: ReadonlySet<string>): SelfStatus | null {
  const reported = event.selfStatus ?? null;
  if (reported !== null) return SELF_STATUSES.get(reported.toLowerCase()) ?? null;
  const own = event.attendees.find(
    (attendee) => attendee.email !== null && ownAddresses.has(normalizeEmailAddress(attendee.email)),
  );
  if (own === undefined) return null;
  return participationStatusOf(own.status);
}

/** The invitation an Event stands for: a master or single Event with someone else as its organizer. */
export function invitationOf(event: RemoteEvent, ownAddresses: ReadonlySet<string>): SelfStatus | null {
  if (event.seriesRemoteId !== null) return null;
  const organizer = event.organizer?.email ?? null;
  if (organizer === null || ownAddresses.has(normalizeEmailAddress(organizer))) return null;
  return selfStatusOf(event, ownAddresses);
}

/**
 * What a copy of an Event in an account calendar is of a space Event it pairs with: `attendee` when the account attends
 * a meeting someone else organizes, else `observer`.
 */
export async function copyRoleOf(
  client: PoolClient,
  ids: CalendarSyncIds,
  calendarItemId: string,
  event: RemoteEvent,
): Promise<"attendee" | "observer"> {
  const accountItemId = await getAccountOfCalendar(client, ids, calendarItemId);
  const account = accountItemId === null ? null : await getItemById(client, ids.mailboxesDatabaseId, accountItemId);
  if (account === null) return "observer";
  const ownAddresses = new Set(await accountOwnAddresses(client, account.id, account.properties));
  return invitationOf(event, ownAddresses) === null ? "observer" : "attendee";
}

async function readAccountAddresses(
  client: PoolClient,
  ids: CalendarSyncIds,
  calendarItemId: string,
): Promise<string[] | null> {
  const accountItemId = await getAccountOfCalendar(client, ids, calendarItemId);
  const account = accountItemId === null ? null : await getItemById(client, ids.mailboxesDatabaseId, accountItemId);
  return account === null ? null : accountOwnAddresses(client, account.id, account.properties);
}

/**
 * The addresses a copy in the calendar stands for: its account's and the calendar's own id at the provider, which is
 * the organizer of the events of a calendar of its own.
 */
async function copyAddresses(
  client: PoolClient,
  ids: CalendarSyncIds,
  calendarItemId: string,
): Promise<string[] | null> {
  const own = await readAccountAddresses(client, ids, calendarItemId);
  if (own === null) return null;
  const remoteId = (await getCalendarRemoteState(client, calendarItemId))?.remoteId;
  return remoteId?.includes("@") ? [...own, normalizeEmailAddress(remoteId)] : own;
}

/** The meeting's organizer address when the copy's calendar is that organizer's own, else `null`. */
export async function ownOrganizerOf(
  client: PoolClient,
  ids: CalendarSyncIds,
  calendarItemId: string,
  organizer: RemoteParticipant | null,
): Promise<string | null> {
  if (organizer?.email == null) return null;
  const email = normalizeEmailAddress(organizer.email);
  return (await copyAddresses(client, ids, calendarItemId))?.includes(email) ? email : null;
}

/** What the copy in the calendar says of the meeting; `null` when the calendar is of no account. */
export async function readCopyFacts(
  client: PoolClient,
  ids: CalendarSyncIds,
  calendarItemId: string,
  event: Pick<RemoteEvent, "organizer" | "attendees">,
): Promise<EventCalendarFacts | null> {
  // The account's own addresses: in a colleague's calendar, the meeting the colleague organizes is one it only attends.
  const ownAddresses = await readAccountAddresses(client, ids, calendarItemId);
  const calendar = await getItemById(client, ids.calendarsDatabaseId, calendarItemId);
  if (ownAddresses === null || calendar === null) return null;
  const { organizer, attendees } = event;
  return factsOfCopy({ organizer, attendees, ownAddresses, readOnly: calendar.properties.readOnly === true });
}

/**
 * The Invitations properties of the Event, as the ingest of an iMIP request stores them: instants in UTC, an all-day
 * day as its midnight UTC and `endsAt` its last day (none for one day). The apply has validated the times.
 */
type InvitationFields = Record<Exclude<(typeof FIELD_KEYS)[number], "allDay" | "sequence">, string | null> & {
  allDay: boolean;
  sequence: number;
};

function invitationFields(event: RemoteEvent, tenantZone: string): InvitationFields {
  const { fields } = event;
  const zone = fields.timeZone ?? tenantZone;
  const allDay = fields.timeFrom === null;
  const lastDay = fields.endDate ?? fields.date;
  let startsAt: string | null;
  let endsAt: string | null;
  if (fields.timeFrom === null) {
    startsAt = `${fields.date}T00:00:00.000Z`;
    endsAt = lastDay === fields.date ? null : `${lastDay}T00:00:00.000Z`;
  } else {
    startsAt = wallClockToInstant(fields.date, fields.timeFrom, zone).toUTC().toISO();
    endsAt = fields.timeTo === null ? null : wallClockToInstant(lastDay, fields.timeTo, zone).toUTC().toISO();
  }
  return {
    title: fields.name,
    startsAt,
    endsAt,
    timeZone: zone,
    allDay,
    place: fields.place,
    organizerName: event.organizer?.name ?? null,
    organizerEmail: event.organizer?.email ?? null,
    sequence: event.sequence ?? 0,
  };
}

function sequenceOf(invitation: ItemRow): number {
  return typeof invitation.properties.sequence === "number" ? invitation.properties.sequence : 0;
}

interface InvitationsContext {
  databaseId: string;
  tenantZone: string;
  relationPropertyIds: Map<string, string>;
}

async function relationPropertyId(client: PoolClient, context: InvitationsContext, key: string): Promise<string> {
  const known = context.relationPropertyIds.get(key);
  if (known !== undefined) return known;
  const property = await getPropertyByKey(client, context.databaseId, key);
  if (!property) throw new Error(`The invitations database has no '${key}' relation`);
  context.relationPropertyIds.set(key, property.id);
  return property.id;
}

/** The ids on the other side of `key` edges of `itemId`, trashed ones included. */
async function relatedIds(
  client: PoolClient,
  context: InvitationsContext,
  key: string,
  itemId: string,
): Promise<string[]> {
  const definition = await getRelationDefinitionByPropertyId(client, await relationPropertyId(client, context, key));
  if (!definition) throw new Error(`The invitations '${key}' relation has no definition`);
  return (await listRelationsForItem(client, definition.id, itemId)).map((edge) => otherSide(edge, itemId));
}

async function link(
  client: PoolClient,
  context: InvitationsContext,
  invitationItemId: string,
  key: string,
  targetItemId: string,
): Promise<void> {
  await createRelationWithClient(
    client,
    {
      relationPropertyId: await relationPropertyId(client, context, key),
      callerItemId: invitationItemId,
      targetItemId,
    },
    CALENDAR_RELATION_CONTEXT,
  );
}

/** The live invitation linked to the Event, locked; the lowest id when several are. */
async function lockLinkedInvitation(
  client: PoolClient,
  context: InvitationsContext,
  eventItemId: string,
): Promise<ItemRow | null> {
  for (const id of (await relatedIds(client, context, "event", eventItemId)).sort()) {
    const invitation = await lockItemById(client, context.databaseId, id);
    if (invitation !== null && invitation.deletedAt === null) return invitation;
  }
  return null;
}

/** The live invitation linked to the Event, locked; `null` when the Event has none. */
export async function lockInvitationOfEvent(client: PoolClient, eventItemId: string): Promise<ItemRow | null> {
  return lockLinkedInvitation(client, await invitationsContext(client), eventItemId);
}

async function writeInvitation(
  client: PoolClient,
  context: InvitationsContext,
  invitationItemId: string,
  propertiesPatch: Record<string, unknown>,
): Promise<void> {
  await updateItemWithClient(
    client,
    { databaseId: context.databaseId, itemId: invitationItemId, propertiesPatch },
    { allowedSystemKeys: UPDATE_KEYS, systemOwnerProcess: CALENDAR_MODULE_ID },
  );
}

/** The fields that differ from what the invitation holds. */
function changedFields(invitation: ItemRow, fields: InvitationFields): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).filter(([key, value]) => (invitation.properties[key] ?? null) !== value),
  );
}

/**
 * Finds or creates the invitation of the Event. An invitation of the same `UID` without a linked Event (one an
 * e-mail delivered before) is adopted; one linked to another Event, or trashed, is left alone and nothing is
 * created, so one meeting keeps one invitation. A meeting the account already answered gets a new invitation only
 * with `createAnswered` (an answer given in the app), holding that answer. Returns the invitation and whether it was
 * created here.
 */
async function invitationForEvent(
  client: PoolClient,
  context: InvitationsContext,
  accountItemId: string,
  restated: RestatedEvent,
  status: SelfStatus,
  notify: boolean,
  createAnswered = false,
): Promise<{ invitation: ItemRow; created: boolean } | null> {
  const { event, eventItemId } = restated;
  const linked = await lockLinkedInvitation(client, context, eventItemId);
  if (linked !== null) return { invitation: linked, created: false };
  const uid = event.icalUid ?? event.remoteId;
  const existing = await lockInvitationOfUid(client, context.databaseId, uid);
  if (existing !== null) {
    if (existing.deletedAt !== null || (await relatedIds(client, context, "event", existing.id)).length > 0) {
      logger.info({ eventItemId, invitationItemId: existing.id }, "Synced invitation left to its existing row");
      return null;
    }
    await link(client, context, existing.id, "event", eventItemId);
    return { invitation: existing, created: false };
  }
  // An answered meeting new to this account is no invitation to answer, unless the account answers it again here.
  if (status !== "needsAction" && !createAnswered) return null;
  const fields = invitationFields(event, context.tenantZone);
  const initial = status === "needsAction" ? "pending" : status;
  const properties = Object.fromEntries(
    Object.entries({ ...fields, status: initial, kind: "invite", uid }).filter(([, value]) => value !== null),
  );
  const invitation = await createItemWithClient(
    client,
    { databaseId: context.databaseId, properties },
    { allowedSystemKeys: CREATE_KEYS, systemOwnerProcess: CALENDAR_MODULE_ID },
  );
  await link(client, context, invitation.id, "event", eventItemId);
  await link(client, context, invitation.id, "mailbox", accountItemId);
  await link(client, context, invitation.id, "suggestedCalendar", restated.calendarItemId);
  if (notify) await notifyOf(client, eventItemId, invitation.id, fields);
  logger.info({ eventItemId, invitationItemId: invitation.id }, "Synced invitation created");
  return { invitation, created: true };
}

/** One notification per invitation and `SEQUENCE`. */
async function notifyOf(
  client: PoolClient,
  eventItemId: string,
  invitationItemId: string,
  fields: InvitationFields,
): Promise<void> {
  await notifyInvitation(client, {
    logIds: { eventItemId },
    invitationItemId,
    organizerName: fields.organizerName,
    organizerEmail: fields.organizerEmail,
    title: fields.title,
    transitionInstance: `sequence:${fields.sequence}`,
  });
}

/**
 * Brings an existing invitation to the provider's version. Its fields follow the Event. NEEDS-ACTION at a higher
 * `SEQUENCE` (the organizer changed the meeting and the provider asks again) makes an answered or cancelled
 * invitation pending again and notifies it; a pending invitation the account answered at the provider takes that
 * answer. An invitation answered here that the provider still shows unanswered keeps its answer, which its job is
 * sending. Returns whether it was notified.
 */
async function updateInvitation(
  client: PoolClient,
  context: InvitationsContext,
  invitation: ItemRow,
  { event, eventItemId }: RestatedEvent,
  status: SelfStatus,
  notify: boolean,
): Promise<boolean> {
  const fields = invitationFields(event, context.tenantZone);
  const patch = changedFields(invitation, fields);
  const current = invitation.properties.status;
  const asked = status === "needsAction" && fields.sequence > sequenceOf(invitation);
  if (asked && current !== "pending") {
    patch.status = "pending";
    patch.respondedAt = null;
  } else if (current === "pending" && status !== "needsAction") {
    patch.status = status;
    patch.respondedAt = new Date().toISOString();
  }
  if (Object.keys(patch).length === 0) return false;
  await writeInvitation(client, context, invitation.id, patch);
  if (patch.status !== undefined && patch.status !== "pending") {
    await resolveNotificationsBySource(client, { sourceTable: "items", sourceId: invitation.id });
  }
  if (!asked || !notify) return false;
  await notifyOf(client, eventItemId, invitation.id, fields);
  return true;
}

async function invitationsContext(client: PoolClient): Promise<InvitationsContext> {
  const invitations = await getDatabaseByModuleId(client, INVITATIONS_MODULE_ID);
  if (!invitations) throw new Error("The tenant has no Invitations database");
  const tenantZone = await getSystemTimezone(client);
  assertValidTimezone(tenantZone);
  return { databaseId: invitations.id, tenantZone, relationPropertyIds: new Map() };
}

/**
 * The invitation of a synced master or single Event in which the account is invited, found or created (without a
 * notification) as the apply does, so the account can answer a meeting it already answered elsewhere; `null` when
 * the account is not invited to it or its `UID`'s invitation belongs to another Event. Takes the same locks as the
 * apply: the linked invitation's row, else the `UID` advisory lock and then the row.
 */
export async function ensureSyncedInvitation(
  client: PoolClient,
  input: { accountItemId: string; ownAddresses: readonly string[]; restated: RestatedEvent },
): Promise<ItemRow | null> {
  const status = invitationOf(input.restated.event, new Set(input.ownAddresses));
  if (status === null) return null;
  const context = await invitationsContext(client);
  const found = await invitationForEvent(client, context, input.accountItemId, input.restated, status, false, true);
  return found?.invitation ?? null;
}

/**
 * Runs in the apply's transaction after its Event writes, which hold the Events' rows; each invitation is then
 * locked (after the `UID`'s advisory lock when it may be created). Nothing is notified in the account's initial
 * sync, whose Events are not news. Returns the Events whose invitation was notified.
 */
export async function reconcileSyncedInvitations(
  client: PoolClient,
  input: {
    accountItemId: string;
    ownAddresses: readonly string[];
    initialSync: boolean;
    events: readonly RestatedEvent[];
    cancelledEventItemIds: readonly string[];
  },
): Promise<Set<string>> {
  const notified = new Set<string>();
  const own = new Set(input.ownAddresses);
  const invited = input.events.flatMap((restated) => {
    const status = invitationOf(restated.event, own);
    return status === null ? [] : [{ restated, status }];
  });
  if (invited.length === 0 && input.cancelledEventItemIds.length === 0) return notified;
  const context = await invitationsContext(client);
  const notify = !input.initialSync;

  for (const { restated, status } of invited) {
    const found = await invitationForEvent(client, context, input.accountItemId, restated, status, notify);
    if (found === null) continue;
    if (found.created) {
      if (notify) notified.add(restated.eventItemId);
      continue;
    }
    if (await updateInvitation(client, context, found.invitation, restated, status, notify)) {
      notified.add(restated.eventItemId);
    }
  }

  for (const eventItemId of input.cancelledEventItemIds) {
    const invitation = await lockLinkedInvitation(client, context, eventItemId);
    // A declined meeting may leave the account's calendar (Graph removes it): that is the answer, not a cancellation.
    if (invitation === null || !["pending", "accepted", "tentative"].includes(String(invitation.properties.status))) {
      continue;
    }
    await writeInvitation(client, context, invitation.id, { status: "cancelled" });
    await resolveNotificationsBySource(client, { sourceTable: "items", sourceId: invitation.id });
    logger.info({ eventItemId, invitationItemId: invitation.id }, "Synced invitation cancelled");
  }
  return notified;
}
