// Pairs the personal copies members already had of a space Event (task `calendarSpaceEventPairing`). The sync only sees
// remote events that changed, so a copy that existed before the space held the Event, or before the member
// joined it, would stay a personal Event beside the space Event. The job runs in the space: `{ eventId }` pairs the
// copies of one Event that has a source of truth or lost its own, for every active member but the one whose calendar is
// the source; `{ userId }` pairs one member's copies of every such Event. After a member's copies are handled, an Event
// without a source of truth gets the successor that qualifies, and one that ended meanwhile loses the bindings made
// for it (`calendarSourceTakeover.ts`).
//
// Before it pairs anyone, `{ eventId }` ends a source whose member has no bound state of the Event left, which a
// restore that meets the deletion at the provider leaves, and hands over a source that ended: the ending only queues
// this job, for its transaction may run outside the space. So does the end of a membership with `{ userId }`, which
// deletes the addresses of the former member's calendars.
//
// Each member is handled in sequence, in three transactions: the member's personal tenant plans the pairing, the space
// takes the member's answer to an invitation as their `response` on the Event and the alert and travel time of the copies
// as their own values (`writeMemberValues`), and the personal tenant pairs the copies.
// The last one pairs as the sync does: under the membership's share lock it writes the binding, moves the remote states
// to `bound_event_remote_state` and removes the personal Events and the invitation, none of which reaches the provider. A
// retry after a failure between the transactions finds the same plan, writes the same answer and pairs once. The stored
// days of a series that hold nothing of their own (`seriesDays.ts`) are removed with it and pair with nothing. An exception
// whose item in the space has only what the series gives that day is held back, for the next pass to apply.
//
// A copy is left as it is, with its remote state, when it cannot be paired as a whole: the Event or one of its
// exceptions or stored days has a transcript, action items, hosted or completed tasks, files or page content, the Event
// or an exception has guests invited by e-mail, its invitation has page content, a stored day holds something the
// calendar does not have or an edge the series does not have, or an exception has no occurrence of the space series
// with its `recurrenceId`. So is a copy in a calendar through which the member follows the Event already, whatever the
// binding's role: under one binding the deletion of the second copy would count as the deletion of the Event.
//
// So is a copy the provider has not got everything of, which would be lost with the personal Event: a change of the
// Event or of an exception that waits for its push or whose push ended as a conflict or a failure, an answer to its
// invitation, sent through the provider or by e-mail, or a change of its guests whose job is on its way. The push, once
// it settles as sent, queues a lookup of the UID that pairs the copy (`enqueueCalendarCopyLookup`); a copy that waits
// only for a job is looked up again until the job ended.
//
// After the copies of a UID are paired, the member's other personal Events that look like the space Event get a merge
// proposal (`eventMergeProposals.ts`); the member's acceptance pairs one of them the same way (`pairMember` with the
// Event as its source).
import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { handleSharedCompanionPayload } from "../sharedCompanionJob.js";
import { handleSharedMailPayload } from "../sharedEventMailJob.js";
import { currentTenantScope, runDetachedAsSystem, runInSpace } from "@alldots/shared";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { getItemById, getItemsByIds, lockItemById, lockItemForShare } from "../../chokePoint/itemsStore.js";
import { setPersonalValuesWithClient } from "../../chokePoint/personalValueOps.js";
import { CALENDAR_BINDING_WRITER } from "../../chokePoint/writerKind.js";
import { lockTrashPurge } from "../../chokePoint/itemTrash.js";
import { listPropertiesByDatabase } from "../../chokePoint/propertiesStore.js";
import { withTransaction } from "../../db/pool.js";
import { hasPageContent } from "../../docs/pageContent.js";
import { ConflictError, NotFoundError } from "../../errors.js";
import { resolveNotificationsBySource } from "../../notifications/notificationsStore.js";
import { listCopiedMemberValues, listMemberValues } from "../../personalValues/memberPropertyValuesStore.js";
import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { getActiveSpaceMembership, listSpaceMembers, type MembershipRole } from "../../tenancy/membershipsStore.js";
import { getSpaceProfile } from "../../tenancy/spaceProfilesStore.js";
import { inPersonalTenantOf } from "../../tenancy/userTenants.js";
import {
  insertActiveSpaceEventBinding,
  listActiveMemberBindings,
  deleteCalendarAddressesOfFormerMember,
  isSourceRole,
  listEventBindings,
  listEventIdsToPairFor,
  endSpaceEventBindingsById,
  getSourceOfTruthBinding,
  lockActiveEventBindings,
  type BindingRole,
} from "../calendarBindingStore.js";
import { removePersonalItems } from "../calendarBinding.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { isEventSeriesRow } from "../eventSeries.js";
import { hasWaitingInvitationReply } from "../invitationReplyJob.js";
import { takeOverSpaceEventSource } from "../calendarSourceTakeover.js";
import { proposeMergesOfSpaceEvent } from "../eventMergeProposals.js";
import {
  hasLinkedContent,
  listLiveOccurrenceIds,
  lockEventsForRemoval,
  readSeriesDays,
  REMINDER_KEYS,
} from "../seriesDays.js";
import { EVENT_CANCELLED_PROPERTY_KEY } from "../syncedEventKeys.js";
import { hasWaitingAttendeesChange } from "./attendeesChangeJob.js";
import { listSeriesOccurrences } from "./boundEventPairing.js";
import { ownTenantId } from "./boundEventReplacement.js";
import { fieldsOf } from "./boundEventCopy.js";
import { isPlainDay, newDayBase, ownSeriesFieldsOn, withDayBase, type DayBase } from "./boundEventDay.js";
import { hasOnlySeriesContent } from "./boundEventPatch.js";
import { seriesRemoteIdOf } from "./boundEventSync.js";
import { enqueueCalendarCopyLookup } from "./calendarAccountSyncEnqueue.js";
import {
  bindEventRemoteStates,
  getBoundEventRemoteStateOfSpaceEvent,
  getEventAccountCalendar,
  listBoundEventRemoteStates,
  listEventRemoteStatesByIcalUid,
  resolveCalendarSyncIds,
  updateBoundEventRemoteState,
  type CalendarSyncIds,
} from "./calendarSyncStore.js";
import { baseSnapshotSchema } from "./calendarSyncSchemas.js";
import { hasUnsentSeriesPush } from "./eventPushStore.js";
import { hasWaitingInvitationRespond } from "./invitationRespondJob.js";
import { heldBackSnapshot } from "./remoteEventPatch.js";
import { storeCalendarAddresses } from "./memberCalendarAddresses.js";
import { copyRoleOf, lockInvitationOfEvent, calendarAddressesOf } from "./syncedInvitations.js";

const payloadSchema = z.union([z.strictObject({ eventId: z.uuid() }), z.strictObject({ userId: z.uuid() })]);

/** The answers of an invitation that become the member's `response` on the space Event. */
const ANSWERS = ["accepted", "tentative", "declined"] as const;
const RESPONSE_PROPERTY_KEY = "response";

type ReminderValues = Record<(typeof REMINDER_KEYS)[number], number | null>;

/** A live, not cancelled series master or single Event of a space that has a UID, as the space shows it. */
export interface SpaceEventTarget {
  eventId: string;
  icalUid: string;
  name: string | null;
  date: string | null;
  timeFrom: string | null;
  /** It is a series master, with either kind of rule. */
  repeats: boolean;
  /** The live occurrence items of its series, by `recurrenceId`. */
  occurrences: ReadonlyMap<string, string>;
  /** Those of the occurrence items that have only what the series gives their day and that no provider holds. */
  unchangedIds: ReadonlySet<string>;
  /** Those that have only what the series gives their day, whether a provider holds them or not. */
  plainIds: ReadonlySet<string>;
}

export interface Member {
  userId: string;
  role: MembershipRole;
}

interface PairingWork {
  event: SpaceEventTarget;
  members: Member[];
}

/** The space Event to pair with and the member whose copies are looked for. */
export interface PairingTarget {
  spaceId: string;
  userId: string;
  event: SpaceEventTarget;
}

/** The calendar of a copy got a binding of the Event from another pairing, so this one paired nothing. */
export class CalendarAlreadyBoundError extends ConflictError {
  constructor() {
    super("The calendar of the copy follows the space event already");
  }
}

/**
 * Why a personal Event stays personal: `linkedContent` is a transcript, task, file or page content of it or of a
 * stored occurrence, a guest of it or of an exception invited by e-mail, an edge of a stored day that the series does not
 * have, or page content of its invitation.
 * `notPairable` is every other reason, something the provider has not got yet included.
 */
export type CopyRefusal = "linkedContent" | "notPairable";

/** Where a member's copies of the Event come from: the personal Events with its UID, or one personal Event. */
export type CopySource = (client: PoolClient, ids: CalendarSyncIds) => Promise<PersonalCopy[]>;

/** An exception of a copy, and what its space Event has beside it, `null` when the exception is held back. */
interface PairedException {
  remoteId: string;
  namedBeside: DayBase["namedBeside"];
}

/** A copy of the space Event in one account calendar of a member: the Events to pair and what pairs with them. */
export interface PersonalCopy {
  calendarItemId: string;
  role: Exclude<BindingRole, "sourceOfTruth" | "mirror">;
  calendarAddresses: string[];
  writable: boolean;
  /**
   * The master or single Event first, then its exceptions in id order, each with the space Event it pairs with. An
   * exception is held back when that Event has only its series' content and no provider holds it.
   */
  events: { eventItemId: string; spaceEventId: string; reminders: ReminderValues; exception: PairedException | null }[];
  /** The stored days that go with the series, in id order: removed, paired with nothing. */
  plainDays: { eventItemId: string; version: string }[];
  invitation: { itemId: string; databaseId: string; answer: (typeof ANSWERS)[number] | null } | null;
}

function icalUidOf(properties: Record<string, unknown>): string | null {
  const uid = properties.icalUid;
  return typeof uid === "string" && uid.trim() !== "" ? uid : null;
}

function textOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function remindersOf(properties: Record<string, unknown>): ReminderValues {
  const numberOf = (value: unknown): number | null => (typeof value === "number" ? value : null);
  return { alertMinutes: numberOf(properties.alertMinutes), travelMinutes: numberOf(properties.travelMinutes) };
}

/** The live, not cancelled series master or single Event of the space with a UID; `null` for any other id. */
async function readSpaceEvent(client: PoolClient, eventId: string): Promise<SpaceEventTarget | null> {
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (events === null) return null;
  const item = await getItemById(client, events.id, eventId);
  if (item === null || item.deletedAt !== null) return null;
  const icalUid = icalUidOf(item.properties);
  if (
    icalUid === null ||
    item.properties[EVENT_SERIES_ID_PROPERTY_KEY] !== undefined ||
    item.properties[EVENT_CANCELLED_PROPERTY_KEY] === true
  ) {
    return null;
  }
  const occurrences = await listSeriesOccurrences(client, events.id, eventId);
  const days = await getItemsByIds(client, [...occurrences.values()]);
  const unchanged = days.filter((day) => hasOnlySeriesContent(day.properties, item.properties, true));
  const plain = days.filter((day) =>
    isPlainDay({ item: day.properties, series: item.properties, privateDetails: true }),
  );
  return {
    eventId,
    icalUid,
    name: textOf(item.properties.name),
    date: textOf(item.properties.date),
    timeFrom: textOf(item.properties.timeFrom),
    repeats: isEventSeriesRow(item.properties),
    occurrences,
    unchangedIds: new Set(unchanged.map(({ id }) => id)),
    plainIds: new Set(plain.map(({ id }) => id)),
  };
}

/** The Event as the member sees it in the space; `null` when it is gone, and `NotFoundError` when the member left. */
export function readSpaceEventAsMember(
  pool: Pool,
  spaceId: string,
  member: Member,
  eventId: string,
): Promise<SpaceEventTarget | null> {
  return runDetachedAsSystem("calendar-space-event-pairing", () =>
    runInSpace(spaceId, member, () => withTransaction(pool, (client) => readSpaceEvent(client, eventId))),
  );
}

/** What the job pairs: the space Events and the members to pair each for. */
async function readWork(
  client: PoolClient,
  spaceId: string,
  input: z.infer<typeof payloadSchema>,
): Promise<PairingWork[]> {
  if ("eventId" in input) {
    const sources = (await listEventBindings(client, spaceId, input.eventId)).filter((binding) =>
      isSourceRole(binding.role),
    );
    const event = sources.length === 0 ? null : await readSpaceEvent(client, input.eventId);
    if (event === null) return [];
    const sourceUserId = sources.find((binding) => binding.state === "active")?.userId;
    const members = (await listSpaceMembers(client, spaceId))
      .filter((member) => member.state === "active" && member.userId !== sourceUserId)
      .map(({ userId, role }) => ({ userId, role }));
    return members.length === 0 ? [] : [{ event, members }];
  }
  const membership = await getActiveSpaceMembership(client, spaceId, input.userId);
  if (membership === null) return [];
  const work: PairingWork[] = [];
  for (const eventId of await listEventIdsToPairFor(client, spaceId, input.userId)) {
    const event = await readSpaceEvent(client, eventId);
    if (event !== null) work.push({ event, members: [{ userId: input.userId, role: membership.role }] });
  }
  return work;
}

function answerOf(status: unknown): NonNullable<PersonalCopy["invitation"]>["answer"] {
  return ANSWERS.find((answer) => answer === status) ?? null;
}

/**
 * The copy a state stands for, or why it stays personal; `jobOnItsWay` when nothing but a waiting or running answer to
 * its invitation or change of its guests keeps it so. The invitation's row is locked after the Events'.
 */
async function judgeCopy(
  client: PoolClient,
  ids: CalendarSyncIds,
  { spaceId, userId, event: target }: PairingTarget,
  state: Awaited<ReturnType<typeof listEventRemoteStatesByIcalUid>>[number],
): Promise<PersonalCopy | CopyRefusal | "jobOnItsWay"> {
  const calendar = await getEventAccountCalendar(client, ids, state.eventItemId);
  const snapshot = baseSnapshotSchema.safeParse(state.baseSnapshot);
  if (state.deleted || calendar?.calendarItemId !== state.calendarItemId || !snapshot.success) return "notPairable";
  if (snapshot.data.seriesRemoteId !== null) return "notPairable";
  const key = { spaceId, eventId: target.eventId, calendarItemId: state.calendarItemId };
  if ((await listActiveMemberBindings(client, userId, [key])).size > 0) return "notPairable";
  const master = await getItemById(client, ids.eventsDatabaseId, state.eventItemId);
  const days = await readSeriesDays(client, ids, state.eventItemId, state.calendarItemId);
  if (master === null || days === null) return "notPairable";
  if (await hasUnsentSeriesPush(client, master.id)) return "notPairable";
  if (await hasLinkedContent(client, ids, master.id, days)) return "linkedContent";
  const reminders = remindersOf(master.properties);
  const events: PersonalCopy["events"] = [
    { eventItemId: master.id, spaceEventId: target.eventId, reminders, exception: null },
  ];
  for (const { item, remote } of days.exceptions) {
    const exceptionSnapshot = baseSnapshotSchema.safeParse(remote.baseSnapshot);
    if (!exceptionSnapshot.success) return "notPairable";
    const recurrenceId = exceptionSnapshot.data.fields.recurrenceId;
    const occurrenceId = recurrenceId === null ? undefined : target.occurrences.get(recurrenceId);
    if (occurrenceId === undefined) return "notPairable";
    const beside = target.plainIds.has(occurrenceId) ? "series" : "content";
    const namedBeside = target.unchangedIds.has(occurrenceId) ? null : beside;
    events.push({
      eventItemId: item.id,
      spaceEventId: occurrenceId,
      reminders: remindersOf(item.properties),
      exception: { remoteId: remote.remoteId, namedBeside },
    });
  }
  const invitation = await lockInvitationOfEvent(client, state.eventItemId);
  if (invitation !== null && (await hasPageContent(client, [invitation.id]))) return "linkedContent";
  if (invitation !== null && (await hasWaitingInvitationRespond(client, invitation.id))) return "jobOnItsWay";
  if (invitation !== null && (await hasWaitingInvitationReply(client, invitation.id))) return "jobOnItsWay";
  if (await hasWaitingAttendeesChange(client, master.id)) return "jobOnItsWay";
  return {
    calendarItemId: state.calendarItemId,
    calendarAddresses: await calendarAddressesOf(client, ids, state.calendarItemId),
    role: await copyRoleOf(client, ids, state.calendarItemId, {
      ...snapshot.data,
      remoteId: state.remoteId,
      href: state.href,
      etag: state.etag,
    }),
    writable: !calendar.readOnly,
    events,
    plainDays: days.plainDays.map((day) => ({ eventItemId: day.id, version: day.version })),
    invitation:
      invitation === null
        ? null
        : { itemId: invitation.id, databaseId: invitation.databaseId, answer: answerOf(invitation.properties.status) },
  };
}

/** The copy a state stands for, or why it stays personal; see `judgeCopy`. */
export async function readCopy(
  client: PoolClient,
  ids: CalendarSyncIds,
  target: PairingTarget,
  state: Awaited<ReturnType<typeof listEventRemoteStatesByIcalUid>>[number],
): Promise<PersonalCopy | CopyRefusal> {
  const copy = await judgeCopy(client, ids, target, state);
  return copy === "jobOnItsWay" ? "notPairable" : copy;
}

/**
 * The personal copies that have the Event's UID, one per calendar; a copy that stays personal is left out, and so is a
 * second one of a calendar. One that only waits for a job is looked up again later.
 */
function copiesOfUid(target: PairingTarget): CopySource {
  return async (client, ids) => {
    const copies: PersonalCopy[] = [];
    for (const state of await listEventRemoteStatesByIcalUid(client, target.event.icalUid)) {
      if (copies.some((copy) => copy.calendarItemId === state.calendarItemId)) continue;
      const copy = await judgeCopy(client, ids, target, state);
      if (copy === "jobOnItsWay") await enqueueCalendarCopyLookup(client, state.eventItemId, { later: true });
      if (typeof copy !== "string") copies.push(copy);
    }
    return copies;
  };
}

/** The reminders the copies give a space Event and, for each value, the personal Event it comes from. */
interface GivenReminders {
  values: ReminderValues;
  from: Partial<Record<keyof ReminderValues, string>>;
}

/** The reminders the copies give each space Event: of two copies, the first one that has a value. */
function remindersBySpaceEvent(copies: readonly PersonalCopy[]): Map<string, GivenReminders> {
  const given = new Map<string, GivenReminders>();
  for (const { eventItemId, spaceEventId, reminders } of copies.flatMap((copy) => copy.events)) {
    const earlier = given.get(spaceEventId) ?? { values: { alertMinutes: null, travelMinutes: null }, from: {} };
    for (const key of REMINDER_KEYS) {
      if (earlier.values[key] !== null || reminders[key] === null) continue;
      earlier.values[key] = reminders[key];
      earlier.from[key] = eventItemId;
    }
    given.set(spaceEventId, earlier);
  }
  return given;
}

/**
 * Writes what the copies keep for the member as the member's own values in the space, for every role: the answer to an
 * invitation as their `response` on the Event, and the alert and travel time of the Event and its paired exceptions where
 * the member has none or one that an earlier run of this pairing wrote (`copied_from` names one of these copies' Events),
 * which then follows the copy, also when the value is gone there. The series is written first, which its live occurrence items follow
 * (`seriesOccurrenceFollowPersonalWriteHook`), then each paired exception gets the value of its copy, an empty one
 * included. The Event and its live occurrence items are locked before the member's values are read, in the order a
 * write of the series takes them, so a value the member sets meanwhile is kept or comes after. With something the
 * copies keep, answers `false` for a member who left or an Event that is gone, and writes nothing.
 */
async function writeMemberValues(
  pool: Pool,
  spaceId: string,
  eventId: string,
  member: Member,
  copies: readonly PersonalCopy[],
): Promise<boolean> {
  const [answer] = copies.flatMap((copy) => copy.invitation?.answer ?? []);
  const reminders = remindersBySpaceEvent(copies);
  const hasReminder = [...reminders.values()].some(({ values }) => REMINDER_KEYS.some((key) => values[key] !== null));
  const isEmpty = answer === undefined && !hasReminder;
  const copied = new Set(copies.flatMap((copy) => copy.events.map(({ eventItemId }) => eventItemId)));
  const write = async (client: PoolClient): Promise<boolean> => {
    // With nothing kept and nothing an earlier run wrote, no row is locked: a write of the Event is not waited for.
    if (isEmpty) {
      const written = await listCopiedMemberValues(client, member.userId, [...reminders.keys()]);
      if (!written.some((row) => copied.has(row.copiedFrom))) return true;
    }
    const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
    if (events === null) return isEmpty;
    await lockItemById(client, events.id, eventId);
    if ((await readSpaceEvent(client, eventId)) === null) return isEmpty;
    const occurrenceIds = await listLiveOccurrenceIds(client, events.id, eventId);
    for (const id of occurrenceIds) await lockItemById(client, events.id, id);
    const properties = (await listPropertiesByDatabase(client, events.id)).filter((property) =>
      REMINDER_KEYS.some((key) => key === property.key),
    );
    const ids = [...reminders.keys()];
    const own = await listMemberValues(
      client,
      member.userId,
      ids,
      properties.map((property) => property.id),
    );
    const marked = await listCopiedMemberValues(client, member.userId, ids);
    for (const itemId of [eventId, ...occurrenceIds]) {
      const values: Record<string, unknown> =
        itemId === eventId && answer !== undefined ? { [RESPONSE_PROPERTY_KEY]: answer } : {};
      const copiedFrom: Record<string, string> = {};
      for (const key of REMINDER_KEYS) {
        const given = reminders.get(itemId);
        const property = properties.find((candidate) => candidate.key === key);
        if (given === undefined || property === undefined) continue;
        const isRow = (row: { itemId: string; propertyId: string }): boolean =>
          row.itemId === itemId && row.propertyId === property.id;
        const mark = marked.find(isRow);
        const isFromCopy = mark !== undefined && copied.has(mark.copiedFrom);
        if (!isFromCopy && own.some(isRow)) continue;
        const value = given.values[key];
        // The occurrence items follow only a value the series gets; an empty one is written over their followed value.
        if (value === null && !isFromCopy && (itemId === eventId || !hasReminder)) continue;
        values[key] = value;
        const from = given.from[key];
        if (from !== undefined) copiedFrom[key] = from;
      }
      if (Object.keys(values).length === 0) continue;
      await setPersonalValuesWithClient(
        client,
        { itemId, values },
        { writer: CALENDAR_BINDING_WRITER, actingUserId: member.userId, copiedFrom },
      );
    }
    return true;
  };
  try {
    return await runDetachedAsSystem("calendar-space-event-pairing", () =>
      runInSpace(spaceId, member, () => withTransaction(pool, write)),
    );
  } catch (error) {
    // A membership that ended after it was listed leaves nothing to write.
    if (error instanceof NotFoundError) return isEmpty;
    throw error;
  }
}

/** The calendar databases of the personal tenant in scope; a tenant that was never set up is an unexpected error. */
async function requireCalendarSyncIds(client: PoolClient): Promise<CalendarSyncIds> {
  const ids = await resolveCalendarSyncIds(client);
  if (ids === null) throw new Error("The member's tenant has no calendar databases");
  return ids;
}

function changedWhilePairing(): ConflictError {
  return new ConflictError("A calendar copy changed while it was being paired");
}

/** Gives the state of each exception of the copy the base of its day, and holds back those that name no item. */
async function markUnsettledDays(client: PoolClient, { calendarItemId, events }: PersonalCopy): Promise<void> {
  const exceptions = new Map(
    events.flatMap(({ exception }) => (exception === null ? [] : [[exception.remoteId, exception]])),
  );
  const rows = await listBoundEventRemoteStates(client, [calendarItemId]);
  for (const row of rows) {
    const exception = exceptions.get(row.remoteId);
    if (exception === undefined) continue;
    const master = rows.find(({ remoteId }) => remoteId === seriesRemoteIdOf(row));
    const { recurrenceId } = fieldsOf(row);
    if (master === undefined || recurrenceId === null) throw new Error("A paired exception has no series");
    const base = newDayBase([ownSeriesFieldsOn(fieldsOf(master), recurrenceId)], exception.namedBeside);
    const marked = withDayBase(row.baseSnapshot, base);
    const baseSnapshot = exception.namedBeside === null ? heldBackSnapshot(marked) : marked;
    await updateBoundEventRemoteState(client, { ...row, baseSnapshot }, { keepsNonce: true });
  }
}

/**
 * The member's personal transaction: the calendars are locked, then the membership `FOR SHARE`, then the Events the plan
 * pairs or removes, every series before the occurrence items, as a sync pass locks them; a plan that no longer holds,
 * page content found as an item is removed, or a binding another pairing made for one of the calendars
 * (`CalendarAlreadyBoundError`), is a conflict that pairs nothing and that the queue retries. `false` when the
 * membership ended, which pairs nothing. `beforePairing` runs once the plan holds, in the transaction, and a failure of
 * it pairs nothing.
 */
async function pairCopies(
  client: PoolClient,
  input: {
    spaceId: string;
    userId: string;
    target: SpaceEventTarget;
    source: CopySource;
    merged: boolean;
    beforePairing: ((client: PoolClient) => Promise<void>) | undefined;
  },
  planned: PersonalCopy[],
): Promise<boolean> {
  const { spaceId, userId, target, source, merged } = input;
  const ids = await requireCalendarSyncIds(client);
  // Before any row, the order a purge of the trash takes them in: the copies are purged below.
  await lockTrashPurge(client);
  for (const calendarItemId of [...new Set(planned.map((copy) => copy.calendarItemId))].sort()) {
    await lockItemForShare(client, ids.calendarsDatabaseId, calendarItemId);
  }
  if ((await getActiveSpaceMembership(client, spaceId, userId, { lock: "share" })) === null) return false;
  const seriesIds = planned.flatMap((copy) => copy.events.slice(0, 1).map((event) => event.eventItemId)).sort();
  const occurrenceIds = planned
    .flatMap((copy) => [...copy.events.slice(1), ...copy.plainDays].map((occurrence) => occurrence.eventItemId))
    .sort();
  await lockEventsForRemoval(client, ids.eventsDatabaseId, [...seriesIds, ...occurrenceIds]);
  const current = await source(client, ids);
  if (!isDeepStrictEqual(current, planned)) throw changedWhilePairing();
  await input.beforePairing?.(client);
  for (const copy of current) {
    const { inserted } = await insertActiveSpaceEventBinding(client, {
      spaceId,
      eventId: target.eventId,
      userId,
      role: copy.role,
      calendarItemId: copy.calendarItemId,
      writable: copy.writable,
      // A paired copy keeps its description and link to the member. A copy that becomes the source takes over the choice
      // of the source before it, unless it is `merged`.
      privateDetails: true,
      merged,
    });
    if (!inserted) throw new CalendarAlreadyBoundError();
    const held = copy.events.filter(({ exception }) => exception !== null && exception.namedBeside === null);
    const named = copy.events.filter((event) => !held.includes(event));
    const moved =
      (await bindEventRemoteStates(client, spaceId, named)) +
      (await bindEventRemoteStates(
        client,
        ownTenantId(),
        held.map(({ eventItemId }) => ({ eventItemId, spaceEventId: target.eventId })),
      ));
    if (moved !== copy.events.length) throw changedWhilePairing();
    await markUnsettledDays(client, copy);
    if (copy.invitation !== null) {
      await removePersonalItems(client, copy.invitation.databaseId, [copy.invitation.itemId], changedWhilePairing);
      await resolveNotificationsBySource(client, { sourceTable: "items", sourceId: copy.invitation.itemId });
    }
    // The series last.
    await removePersonalItems(
      client,
      ids.eventsDatabaseId,
      [...copy.plainDays, ...[...copy.events].reverse()].map((item) => item.eventItemId),
      changedWhilePairing,
    );
  }
  return true;
}

/**
 * Pairs the member's copies of the Event that `source` names, in the three transactions above; `false` when nothing was
 * paired because the plan is empty, the Event is gone or the member left the space. `merged` says that the copies are
 * other events than the space Event, which the member merged into it. `beforePairing` runs in the last transaction, once
 * the plan holds.
 */
export async function pairMember(
  pool: Pool,
  spaceId: string,
  target: SpaceEventTarget,
  member: Member,
  options: { source?: CopySource; merged?: boolean; beforePairing?: (client: PoolClient) => Promise<void> } = {},
): Promise<boolean> {
  const { merged = false, beforePairing } = options;
  const source = options.source ?? copiesOfUid({ spaceId, userId: member.userId, event: target });
  const planned = await inPersonalTenantOf(pool, member.userId, async (client) =>
    source(client, await requireCalendarSyncIds(client)),
  );
  if (planned.length === 0) return false;
  if (!(await writeMemberValues(pool, spaceId, target.eventId, member, planned))) return false;
  await storeCalendarAddresses(pool, spaceId, member.userId, planned);
  return inPersonalTenantOf(pool, member.userId, (client) =>
    pairCopies(client, { spaceId, userId: member.userId, target, source, merged, beforePairing }, planned),
  );
}

/** Under the Event's binding locks; the look into the member's tenant takes none. */
async function endSourceWithoutBoundState(pool: Pool, spaceId: string, eventId: string): Promise<void> {
  await withTransaction(pool, async (client) => {
    await lockActiveEventBindings(client, spaceId, eventId);
    const source = await getSourceOfTruthBinding(client, spaceId, eventId);
    if (source?.userId == null) return;
    const state = await inPersonalTenantOf(pool, source.userId, (personal) =>
      getBoundEventRemoteStateOfSpaceEvent(personal, spaceId, eventId, source.calendarItemId),
    );
    if (state === null) await endSpaceEventBindingsById(client, spaceId, [source.id]);
  });
}

async function readSpaceName(pool: Pool): Promise<string> {
  const profile = await withTransaction(pool, (client) => getSpaceProfile(client));
  if (profile === null) throw new Error("A space has no profile");
  return profile.name;
}

/**
 * Runs in the space's scope as a job of the space, but for the jobs of a shared companion event and of a meeting reached
 * by mail, some of which its owner's tenant queues.
 */
export async function handleCalendarSpaceEventPairingTask(pool: Pool, payload: unknown): Promise<void> {
  if (await handleSharedCompanionPayload(pool, payload)) return;
  if (await handleSharedMailPayload(pool, payload)) return;
  const input = payloadSchema.parse(payload);
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") throw new Error("The space event pairing runs in the scope of a space");
  const spaceId = scope.tenantId;
  if ("eventId" in input) {
    await endSourceWithoutBoundState(pool, spaceId, input.eventId);
    // Also with nobody to pair, or an Event in the trash: an ending of the source leaves its successor to this job.
    await takeOverSpaceEventSource(pool, spaceId, input.eventId);
  }
  if ("userId" in input) {
    await withTransaction(pool, (client) => deleteCalendarAddressesOfFormerMember(client, spaceId, input.userId));
  }
  const work = await withTransaction(pool, (client) => readWork(client, spaceId, input));
  let spaceName: string | undefined;
  for (const { event, members } of work) {
    for (const member of members) {
      await pairMember(pool, spaceId, event, member);
      // Also when this run paired nothing: a retry finds the copies of the failed run paired already.
      await takeOverSpaceEventSource(pool, spaceId, event.eventId);
      spaceName ??= await readSpaceName(pool);
      await proposeMergesOfSpaceEvent(pool, member, { ...event, spaceId, spaceName });
    }
  }
}
