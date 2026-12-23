// Pairs the personal copies members already had of a space Event (task `calendarSpaceEventPairing`). The sync only sees
// remote events that changed, so a copy that existed before the Event was attached to the space, or before the member
// joined it, would stay a personal Event beside the space Event. The job runs in the space: `{ eventId }` pairs the
// copies of one Event that has a source of truth or lost its own, for every active member but the one whose calendar is
// the source; `{ userId }` pairs one member's copies of every such Event. After a member's copies are handled, an Event
// without a source of truth gets the successor that qualifies, and one that ended meanwhile loses the bindings made
// for it (`calendarSourceTakeover.ts`).
//
// Before it pairs anyone, `{ eventId }` finishes or undoes the attach a request left half done
// (`settleSpaceEventAttach`), so no copy is paired with an Event whose source has no provider event behind it.
//
// Each member is handled in sequence, in three transactions: the member's personal tenant plans the pairing, the space
// takes the member's answer to an invitation as their `response` on the Event, and the personal tenant pairs the copies.
// The last one pairs as the sync does: under the membership's share lock it writes the binding, moves the remote states
// to `bound_event_remote_state` and removes the personal Events and the invitation, none of which reaches the provider. A
// retry after a failure between the transactions finds the same plan, writes the same answer and pairs once.
//
// A copy is left as it is, with its remote state, when it cannot be paired as a whole: the Event or one of its exceptions
// has a transcript, action items, hosted or completed tasks, files or page content, its invitation has page content, or
// an exception has no state of the same calendar or no occurrence of the space series with its `recurrenceId`. So is a
// copy in a calendar through which the member follows the Event already, whatever the binding's role: under one binding
// the deletion of the second copy would count as the deletion of the Event. The pairing at the sync does not ask this.
//
// After the copies of a UID are paired, the member's other personal Events that look like the space Event get a merge
// proposal (`eventMergeProposals.ts`); the member's acceptance pairs one of them the same way (`pairMember` with the
// Event as its source).
import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { currentTenantScope, runDetachedAsSystem, runInSpace } from "@alldots/shared";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { getItemById, lockItemById, lockItemForShare } from "../../chokePoint/itemsStore.js";
import { setPersonalValuesWithClient } from "../../chokePoint/personalValueOps.js";
import { CALENDAR_BINDING_WRITER } from "../../chokePoint/writerKind.js";
import { lockTrashPurge } from "../../chokePoint/itemTrash.js";
import { withTransaction } from "../../db/pool.js";
import { hasPageContent } from "../../docs/pageContent.js";
import { ConflictError, NotFoundError } from "../../errors.js";
import { resolveNotificationsBySource } from "../../notifications/notificationsStore.js";
import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { getActiveSpaceMembership, listSpaceMembers, type MembershipRole } from "../../tenancy/membershipsStore.js";
import { getSpaceProfile } from "../../tenancy/spaceProfilesStore.js";
import { inPersonalTenantOf } from "../../tenancy/userTenants.js";
import {
  eventKeepsDetailsPrivate,
  insertActiveSpaceEventBinding,
  listActiveMemberBindings,
  listEventBindings,
  listEventIdsToPairFor,
  type BindingRole,
} from "../calendarBindingStore.js";
import {
  hasLinkedContent,
  listLiveExceptionIds,
  removePersonalItems,
  settleSpaceEventAttach,
} from "../calendarBinding.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { takeOverSpaceEventSource } from "../calendarSourceTakeover.js";
import { proposeMergesOfSpaceEvent } from "../eventMergeProposals.js";
import { EVENT_CANCELLED_PROPERTY_KEY } from "../syncedEventKeys.js";
import { listSeriesOccurrences } from "./boundEventPairing.js";
import {
  bindEventRemoteStates,
  getEventAccountCalendar,
  getEventRemoteState,
  listEventRemoteStatesByIcalUid,
  resolveCalendarSyncIds,
  type CalendarSyncIds,
} from "./calendarSyncStore.js";
import { baseSnapshotSchema } from "./calendarSyncSchemas.js";
import { copyRoleOf, lockInvitationOfEvent } from "./syncedInvitations.js";

const payloadSchema = z.union([z.strictObject({ eventId: z.uuid() }), z.strictObject({ userId: z.uuid() })]);

/** The answers of an invitation that become the member's `response` on the space Event. */
const ANSWERS = ["accepted", "tentative", "declined"] as const;
const RESPONSE_PROPERTY_KEY = "response";

/** A live, not cancelled series master or single Event of a space that has a UID, as the space shows it. */
export interface SpaceEventTarget {
  eventId: string;
  icalUid: string;
  name: string | null;
  date: string | null;
  timeFrom: string | null;
  /** The live occurrence items of its series, by `recurrenceId`. */
  occurrences: ReadonlyMap<string, string>;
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
 * Why a personal Event stays personal: `linkedContent` is a transcript, task, file or page content of it or its
 * exceptions, or page content of its invitation.
 */
export type CopyRefusal = "linkedContent" | "notPairable";

/** Where a member's copies of the Event come from: the personal Events with its UID, or one personal Event. */
export type CopySource = (client: PoolClient, ids: CalendarSyncIds) => Promise<PersonalCopy[]>;

/** A copy of the space Event in one account calendar of a member: the Events to pair and what pairs with them. */
export interface PersonalCopy {
  calendarItemId: string;
  role: Exclude<BindingRole, "sourceOfTruth">;
  writable: boolean;
  /** The master or single Event first, then its exceptions in id order, each with the space Event it pairs with. */
  events: { eventItemId: string; spaceEventId: string }[];
  invitation: { itemId: string; databaseId: string; answer: (typeof ANSWERS)[number] | null } | null;
}

function icalUidOf(properties: Record<string, unknown>): string | null {
  const uid = properties.icalUid;
  return typeof uid === "string" && uid.trim() !== "" ? uid : null;
}

function textOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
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
  return {
    eventId,
    icalUid,
    name: textOf(item.properties.name),
    date: textOf(item.properties.date),
    timeFrom: textOf(item.properties.timeFrom),
    occurrences: await listSeriesOccurrences(client, events.id, eventId, null),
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
    const sources = (await listEventBindings(client, spaceId, input.eventId)).filter(
      (binding) => binding.role === "sourceOfTruth",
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

/** The copy a state stands for, or why it stays personal. The invitation's row is locked after the Events'. */
export async function readCopy(
  client: PoolClient,
  ids: CalendarSyncIds,
  { spaceId, userId, event: target }: PairingTarget,
  state: Awaited<ReturnType<typeof listEventRemoteStatesByIcalUid>>[number],
): Promise<PersonalCopy | CopyRefusal> {
  const calendar = await getEventAccountCalendar(client, ids, state.eventItemId);
  const snapshot = baseSnapshotSchema.safeParse(state.baseSnapshot);
  if (state.deleted || calendar?.calendarItemId !== state.calendarItemId || !snapshot.success) return "notPairable";
  if (snapshot.data.seriesRemoteId !== null) return "notPairable";
  const key = { spaceId, eventId: target.eventId, calendarItemId: state.calendarItemId };
  if ((await listActiveMemberBindings(client, userId, [key])).size > 0) return "notPairable";
  const exceptionIds = await listLiveExceptionIds(client, ids.eventsDatabaseId, state.eventItemId);
  if (await hasLinkedContent(client, ids.eventsDatabaseId, [state.eventItemId, ...exceptionIds]))
    return "linkedContent";
  const events = [{ eventItemId: state.eventItemId, spaceEventId: target.eventId }];
  for (const exceptionId of exceptionIds) {
    const exception = await getEventRemoteState(client, exceptionId);
    const exceptionSnapshot = baseSnapshotSchema.safeParse(exception?.baseSnapshot);
    if (exception?.calendarItemId !== state.calendarItemId || !exceptionSnapshot.success) return "notPairable";
    const recurrenceId = exceptionSnapshot.data.fields.recurrenceId;
    const occurrenceId = recurrenceId === null ? undefined : target.occurrences.get(recurrenceId);
    if (occurrenceId === undefined) return "notPairable";
    events.push({ eventItemId: exceptionId, spaceEventId: occurrenceId });
  }
  const invitation = await lockInvitationOfEvent(client, state.eventItemId);
  if (invitation !== null && (await hasPageContent(client, [invitation.id]))) return "linkedContent";
  return {
    calendarItemId: state.calendarItemId,
    role: await copyRoleOf(client, ids, state.calendarItemId, {
      ...snapshot.data,
      remoteId: state.remoteId,
      href: state.href,
      etag: state.etag,
    }),
    writable: !calendar.readOnly,
    events,
    invitation:
      invitation === null
        ? null
        : { itemId: invitation.id, databaseId: invitation.databaseId, answer: answerOf(invitation.properties.status) },
  };
}

/**
 * The personal copies that have the Event's UID, one per calendar; a copy that stays personal is left out, and so is a
 * second one of a calendar.
 */
function copiesOfUid(target: PairingTarget): CopySource {
  return async (client, ids) => {
    const copies: PersonalCopy[] = [];
    for (const state of await listEventRemoteStatesByIcalUid(client, target.event.icalUid)) {
      if (copies.some((copy) => copy.calendarItemId === state.calendarItemId)) continue;
      const copy = await readCopy(client, ids, target, state);
      if (typeof copy !== "string") copies.push(copy);
    }
    return copies;
  };
}

/**
 * Takes the member's answer to an invitation as their `response` on the Event, in the space as the member. A member
 * who left, or an Event that is gone, is left alone.
 */
async function writeResponse(
  pool: Pool,
  spaceId: string,
  eventId: string,
  member: Member,
  answer: NonNullable<NonNullable<PersonalCopy["invitation"]>["answer"]>,
): Promise<boolean> {
  try {
    return await runDetachedAsSystem("calendar-space-event-pairing", () =>
      runInSpace(spaceId, member, () =>
        withTransaction(pool, async (client) => {
          const event = await readSpaceEvent(client, eventId);
          if (event === null) return false;
          await setPersonalValuesWithClient(
            client,
            { itemId: eventId, values: { [RESPONSE_PROPERTY_KEY]: answer } },
            { writer: CALENDAR_BINDING_WRITER, actingUserId: member.userId },
          );
          return true;
        }),
      ),
    );
  } catch (error) {
    // A membership that ended after it was listed, or an Event trashed since it was read, leaves nothing to answer.
    if (error instanceof NotFoundError) return false;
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

/**
 * The member's personal transaction: the calendars are locked, then the membership `FOR SHARE`, then the Events the plan
 * pairs, every series before the exceptions, as a sync pass locks them; a plan that no longer holds, page content found
 * as an item is removed, or a binding another pairing made for one of the calendars (`CalendarAlreadyBoundError`), is a
 * conflict that pairs nothing and that the queue retries. `false` when the membership ended, which pairs nothing.
 * `beforePairing` runs once the plan holds, in the transaction, and a failure of it pairs nothing.
 */
async function pairCopies(
  client: PoolClient,
  input: {
    spaceId: string;
    userId: string;
    target: SpaceEventTarget;
    source: CopySource;
    beforePairing: ((client: PoolClient) => Promise<void>) | undefined;
  },
  planned: PersonalCopy[],
): Promise<boolean> {
  const { spaceId, userId, target, source } = input;
  const ids = await requireCalendarSyncIds(client);
  // Before any row, the order a purge of the trash takes them in: the copies are purged below.
  await lockTrashPurge(client);
  for (const calendarItemId of [...new Set(planned.map((copy) => copy.calendarItemId))].sort()) {
    await lockItemForShare(client, ids.calendarsDatabaseId, calendarItemId);
  }
  if ((await getActiveSpaceMembership(client, spaceId, userId, { lock: "share" })) === null) return false;
  const idsOf = (events: PersonalCopy["events"]) => events.map((event) => event.eventItemId);
  const seriesIds = planned.flatMap((copy) => idsOf(copy.events.slice(0, 1))).sort();
  const exceptionIds = planned.flatMap((copy) => idsOf(copy.events.slice(1))).sort();
  for (const eventId of [...seriesIds, ...exceptionIds]) await lockItemById(client, ids.eventsDatabaseId, eventId);
  const current = await source(client, ids);
  if (!isDeepStrictEqual(current, planned)) throw changedWhilePairing();
  await input.beforePairing?.(client);
  const privateDetails = await eventKeepsDetailsPrivate(client, spaceId, target.eventId);
  for (const copy of current) {
    const { inserted } = await insertActiveSpaceEventBinding(client, {
      spaceId,
      eventId: target.eventId,
      userId,
      role: copy.role,
      calendarItemId: copy.calendarItemId,
      writable: copy.writable,
      privateDetails,
    });
    if (!inserted) throw new CalendarAlreadyBoundError();
    const moved = await bindEventRemoteStates(client, spaceId, copy.events);
    if (moved !== copy.events.length) throw changedWhilePairing();
    if (copy.invitation !== null) {
      await removePersonalItems(client, copy.invitation.databaseId, [copy.invitation.itemId], changedWhilePairing);
      await resolveNotificationsBySource(client, { sourceTable: "items", sourceId: copy.invitation.itemId });
    }
    // Exceptions before their series.
    await removePersonalItems(
      client,
      ids.eventsDatabaseId,
      copy.events.map((event) => event.eventItemId).reverse(),
      changedWhilePairing,
    );
  }
  return true;
}

/**
 * Pairs the member's copies of the Event that `source` names, in the three transactions above; `false` when nothing was
 * paired because the plan is empty, the Event is gone or the member left the space. `beforePairing` runs in the last
 * transaction, once the plan holds.
 */
export async function pairMember(
  pool: Pool,
  spaceId: string,
  target: SpaceEventTarget,
  member: Member,
  options: { source?: CopySource; beforePairing?: (client: PoolClient) => Promise<void> } = {},
): Promise<boolean> {
  const source = options.source ?? copiesOfUid({ spaceId, userId: member.userId, event: target });
  const planned = await inPersonalTenantOf(pool, member.userId, async (client) =>
    source(client, await requireCalendarSyncIds(client)),
  );
  if (planned.length === 0) return false;
  const [answer] = planned.flatMap((copy) => copy.invitation?.answer ?? []);
  if (answer !== undefined && !(await writeResponse(pool, spaceId, target.eventId, member, answer))) return false;
  return inPersonalTenantOf(pool, member.userId, (client) =>
    pairCopies(
      client,
      { spaceId, userId: member.userId, target, source, beforePairing: options.beforePairing },
      planned,
    ),
  );
}

async function readSpaceName(pool: Pool): Promise<string> {
  const profile = await withTransaction(pool, (client) => getSpaceProfile(client));
  if (profile === null) throw new Error("A space has no profile");
  return profile.name;
}

/** Runs in the space's scope as a job of the space. */
export async function handleCalendarSpaceEventPairingTask(pool: Pool, payload: unknown): Promise<void> {
  const input = payloadSchema.parse(payload);
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") throw new Error("The space event pairing runs in the scope of a space");
  const spaceId = scope.tenantId;
  if ("eventId" in input) await settleSpaceEventAttach(pool, spaceId, input.eventId);
  const work = await withTransaction(pool, (client) => readWork(client, spaceId, input));
  let spaceName: string | undefined;
  for (const { event, members } of work) {
    for (const member of members) {
      await pairMember(pool, spaceId, event, member);
      // Also when this run paired nothing: a retry finds the copies of the failed run paired already.
      await takeOverSpaceEventSource(pool, spaceId, event.eventId);
      spaceName ??= await readSpaceName(pool);
      await proposeMergesOfSpaceEvent(pool, member.userId, { ...event, spaceId, spaceName });
    }
  }
}
