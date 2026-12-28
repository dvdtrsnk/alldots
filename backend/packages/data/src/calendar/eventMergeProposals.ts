// `event_merge_proposals`: a personal Event of an account calendar that looks like a live Event of one of the member's
// spaces but has another UID gets an `open` proposal and a notification in the member's personal tenant. Nothing merges on
// its own: the member accepts the proposal (`eventMergeProposalAccept.ts`), which removes the row with the personal Event,
// or dismisses it here, which keeps the row so the pair is not proposed again. This module is the table's only writer.
//
// Two triggers look for a match, each with no transaction open: the task `calendarMergeProposals`
// (`calendarMergeProposalsJob.ts`), queued by the calendar sync for the personal Events a batch created, and the pairing
// job of a space Event, for the member's personal Events. A personal Event in a calendar through which the member already
// follows the space Event cannot be merged (`sync/spaceEventPairingJob.ts`), so it is not proposed.
// Two Events look alike when they have the same name, date and start time and neither repeats, or both repeat on the same
// days. Names compare trimmed and ignoring case; the date and the start time (empty for an all-day Event) compare as
// stored. The `date` of a series is its first day, so by name, date and start alone it would look like a single Event of
// that day.
// An accept removes the personal series as a whole, so a day the space series lacks would be gone from the member's
// calendar. The days are compared (`eventSeriesDays.ts`) and not the rules, for one set of days is written in many ways,
// and they are read only for a pair that agrees in everything else.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { runDetachedAsSystem, runInSpace } from "@alldots/shared";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { withTransaction } from "../db/pool.js";
import { NotFoundError } from "../errors.js";
import { writeNotification } from "../notifications/notify.js";
import { resolveNotificationsBySource } from "../notifications/notificationsStore.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import {
  getActiveSpaceMembership,
  listActiveSpaceMemberships,
  type MembershipRole,
} from "../tenancy/membershipsStore.js";
import { getSpaceProfile } from "../tenancy/spaceProfilesStore.js";
import { inPersonalTenantOf } from "../tenancy/userTenants.js";
import { listActiveMemberBindings, memberBindingKey, type MemberBindingKey } from "./calendarBindingStore.js";
import { isEventSeriesRow } from "./eventSeries.js";
import { readSeriesCalendar, takesPlaceOnDaysOf, type SeriesCalendar } from "./eventSeriesDays.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "./eventOccurrenceId.js";
import { getEventRemoteState } from "./sync/calendarSyncStore.js";
import { EVENT_CANCELLED_PROPERTY_KEY } from "./syncedEventKeys.js";
import { logRekeyed } from "../projectTransfer/logger.js";

export const MERGE_PROPOSAL_SOURCE_TABLE = "event_merge_proposals";
const NAME_MAX_CHARACTERS = 120;

/** What identifies an Event as the same occasion, but for the days of a series: name, day, start and whether it repeats. */
interface EventSlot {
  name: string | null;
  date: string | null;
  timeFrom: string | null;
  /** It is the row of a series, with either kind of rule. */
  repeats: boolean;
}

/** A personal Event of an account calendar with the UID its provider gave it. */
interface PersonalEventSlot extends EventSlot {
  eventItemId: string;
  calendarItemId: string;
  uid: string | null;
}

/** A live space Event and a personal Event of the member that agree in all but the days of two series, not compared yet. */
interface MergeCandidate {
  spaceId: string;
  spaceName: string;
  spaceEventId: string;
  eventItemId: string;
  calendarItemId: string;
  eventName: string;
  /** Both are series. */
  repeats: boolean;
  /** The days of the space series; `null` for single Events, and when they are not known. */
  spaceSeries: SeriesCalendar | null;
}

const slotRow = z.object({
  id: z.uuid(),
  name: z.string().nullable(),
  date: z.string().nullable(),
  time_from: z.string().nullable(),
  uid: z.string().nullable(),
  properties: z.record(z.string(), z.unknown()),
});
const personalSlotRow = slotRow.extend({ calendar_item_id: z.uuid() });

function nameKey(name: string | null): string | null {
  const key = name?.trim().toLowerCase() ?? "";
  return key === "" ? null : key;
}

function agreesButForDays(personal: PersonalEventSlot, space: EventSlot & { uid: string | null }): boolean {
  const key = nameKey(personal.name);
  return (
    key !== null &&
    key === nameKey(space.name) &&
    personal.date !== null &&
    personal.date === space.date &&
    personal.timeFrom === space.timeFrom &&
    personal.repeats === space.repeats &&
    (personal.uid === null || personal.uid !== space.uid)
  );
}

/** Whether the two Events of the pair look alike: single Events do. Runs in the member's personal tenant. */
async function looksAlike(client: PoolClient, candidate: MergeCandidate): Promise<boolean> {
  return !candidate.repeats || takesPlaceOnDaysOf(client, candidate.eventItemId, candidate.spaceSeries);
}

/** A series master or single Event the sync created in an account calendar: it has a remote state and is no exception. */
const PERSONAL_SLOT_SELECT = `SELECT i.id, i.properties->>'name' AS name, i.properties->>'date' AS date,
         NULLIF(i.properties->>'timeFrom', '') AS time_from, s.base_snapshot->>'icalUid' AS uid,
         s.calendar_item_id, i.properties
    FROM items i
    JOIN event_remote_state s ON s.tenant_id = i.tenant_id AND s.event_item_id = i.id
   WHERE i.database_id = $1 AND i.deleted_at IS NULL
     AND i.properties->>'${EVENT_SERIES_ID_PROPERTY_KEY}' IS NULL
     AND COALESCE(i.properties->>'${EVENT_CANCELLED_PROPERTY_KEY}', 'false') <> 'true'
     AND s.base_snapshot->>'seriesRemoteId' IS NULL`;

function personalSlotsOf(rows: readonly unknown[]): PersonalEventSlot[] {
  return rows.map((raw) => {
    const row = personalSlotRow.parse(raw);
    return {
      eventItemId: row.id,
      calendarItemId: row.calendar_item_id,
      name: row.name,
      date: row.date,
      timeFrom: row.time_from,
      repeats: isEventSeriesRow(row.properties),
      uid: row.uid,
    };
  });
}

/** The live, not cancelled series masters and single Events of account calendars among the listed personal Events. */
async function readPersonalSlots(client: PoolClient, eventItemIds: readonly string[]): Promise<PersonalEventSlot[]> {
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (events === null) return [];
  const { rows } = await client.query<Record<string, unknown>>(
    `${PERSONAL_SLOT_SELECT} AND i.id = ANY($2::uuid[]) ORDER BY i.id`,
    [events.id, eventItemIds],
  );
  return personalSlotsOf(rows);
}

/** The UIDs of the series masters and single Events among the member's personal Events, each once. */
export async function listUidsOfPersonalEvents(client: PoolClient, eventItemIds: readonly string[]): Promise<string[]> {
  const slots = await readPersonalSlots(client, eventItemIds);
  return [...new Set(slots.flatMap(({ uid }) => (uid === null || uid.trim() === "" ? [] : [uid])))];
}

/** The live Events of the space on these days that are series masters or single Events. */
async function readSpaceSlots(
  client: PoolClient,
  dates: readonly string[],
): Promise<(EventSlot & { id: string; uid: string | null })[]> {
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (events === null) return [];
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT id, properties->>'name' AS name, properties->>'date' AS date, NULLIF(properties->>'timeFrom', '') AS time_from,
            properties->>'icalUid' AS uid, properties
       FROM items
      WHERE database_id = $1 AND deleted_at IS NULL AND properties->>'date' = ANY($2::text[])
        AND properties->>'${EVENT_SERIES_ID_PROPERTY_KEY}' IS NULL
        AND COALESCE(properties->>'${EVENT_CANCELLED_PROPERTY_KEY}', 'false') <> 'true'
      ORDER BY id`,
    [events.id, dates],
  );
  return rows.map((raw) => {
    const row = slotRow.parse(raw);
    return {
      id: row.id,
      name: row.name,
      date: row.date,
      timeFrom: row.time_from,
      repeats: isEventSeriesRow(row.properties),
      uid: row.uid,
    };
  });
}

async function readCandidates(
  client: PoolClient,
  spaceId: string,
  personal: readonly PersonalEventSlot[],
): Promise<MergeCandidate[]> {
  const dates = [...new Set(personal.flatMap((slot) => (slot.date === null ? [] : [slot.date])))];
  const spaceEvents = await readSpaceSlots(client, dates);
  const pairs = personal.flatMap((slot) =>
    spaceEvents.filter((spaceEvent) => agreesButForDays(slot, spaceEvent)).map((spaceEvent) => ({ slot, spaceEvent })),
  );
  if (pairs.length === 0) return [];
  const profile = await getSpaceProfile(client);
  if (profile === null) throw new Error("A space has no profile");
  const series = new Map<string, SeriesCalendar | null>();
  for (const { spaceEvent } of pairs) {
    if (!spaceEvent.repeats || series.has(spaceEvent.id)) continue;
    series.set(spaceEvent.id, await readSeriesCalendar(client, spaceEvent.id));
  }
  return pairs.map(({ slot, spaceEvent }) => ({
    spaceId,
    spaceName: profile.name,
    spaceEventId: spaceEvent.id,
    eventItemId: slot.eventItemId,
    calendarItemId: slot.calendarItemId,
    eventName: slot.name ?? "",
    repeats: slot.repeats,
    spaceSeries: series.get(spaceEvent.id) ?? null,
  }));
}

/**
 * The live space Events of each space the user is an active member of that agree with one of `personal` in all but the
 * days of two series, read in the space as the member. A space the user left while this ran has none. Call it with no
 * transaction open.
 */
async function findCandidates(
  pool: Pool,
  userId: string,
  personal: readonly PersonalEventSlot[],
): Promise<MergeCandidate[]> {
  if (personal.length === 0) return [];
  const memberships = await runDetachedAsSystem("calendar-merge-proposals", () =>
    listActiveSpaceMemberships(pool, userId),
  );
  const found: MergeCandidate[] = [];
  for (const membership of memberships) {
    try {
      found.push(
        ...(await runDetachedAsSystem("calendar-merge-proposals", () =>
          runInSpace(membership.tenantId, { userId, role: membership.role }, () =>
            withTransaction(pool, (client) => readCandidates(client, membership.tenantId, personal)),
          ),
        )),
      );
    } catch (error) {
      // A membership that ended after the list was read is a space the user no longer sees.
      if (!(error instanceof NotFoundError)) throw error;
    }
  }
  return found;
}

/** The id of the proposal a call inserted; `null` when the pair has one already or the Event is gone or trashed. */
async function insertOpenProposal(
  client: PoolClient,
  eventsDatabaseId: string,
  candidate: MergeCandidate,
): Promise<string | null> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO event_merge_proposals (event_item_id, space_tenant_id, space_event_id)
     SELECT i.id, $3::uuid, $4::uuid FROM items i
      WHERE i.database_id = $1 AND i.id = $2 AND i.deleted_at IS NULL
        FOR SHARE OF i
     ON CONFLICT (tenant_id, event_item_id, space_tenant_id, space_event_id) DO NOTHING
     RETURNING id`,
    [eventsDatabaseId, candidate.eventItemId, candidate.spaceId, candidate.spaceEventId],
  );
  return rows[0]?.id ?? null;
}

/** Tells of a pair whether the member already follows the space Event through the calendar, so nothing can be merged. */
async function readBoundPairs(
  client: PoolClient,
  userId: string,
  pairs: readonly MemberBindingKey[],
): Promise<(pair: MemberBindingKey) => boolean> {
  const bound = await listActiveMemberBindings(client, userId, pairs);
  return (pair) => bound.has(memberBindingKey(pair));
}

function bindingKeyOf(pair: Pick<MergeCandidate, "spaceId" | "spaceEventId" | "calendarItemId">): MemberBindingKey {
  return { spaceId: pair.spaceId, eventId: pair.spaceEventId, calendarItemId: pair.calendarItemId };
}

/**
 * One transaction of the member's personal tenant per space: the membership is read `FOR SHARE` (a space the member
 * left gets no proposal), each pair that looks alike and has no proposal row gets an `open` one and its notification, and a
 * pair that has one, whatever its state, or whose calendar the member already follows the space Event through, is left
 * alone.
 */
async function recordProposals(pool: Pool, userId: string, candidates: readonly MergeCandidate[]): Promise<void> {
  for (const spaceId of new Set(candidates.map((candidate) => candidate.spaceId))) {
    await inPersonalTenantOf(pool, userId, async (client) => {
      if ((await getActiveSpaceMembership(client, spaceId, userId, { lock: "share" })) === null) return;
      const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
      if (events === null) return;
      const inSpace = candidates.filter((candidate) => candidate.spaceId === spaceId);
      const isBound = await readBoundPairs(client, userId, inSpace.map(bindingKeyOf));
      for (const candidate of inSpace) {
        if (isBound(bindingKeyOf(candidate)) || !(await looksAlike(client, candidate))) continue;
        const proposalId = await insertOpenProposal(client, events.id, candidate);
        if (proposalId === null) continue;
        await writeNotification(client, {
          userId,
          kind: "calendar_merge_proposed",
          bodyKey: "notification.calendar_merge_proposed.body",
          bodyParams: {
            event: Array.from(candidate.eventName).slice(0, NAME_MAX_CHARACTERS).join(""),
            space: candidate.spaceName,
          },
          linkHref: `?page=event&id=${candidate.eventItemId}`,
          sourceTable: MERGE_PROPOSAL_SOURCE_TABLE,
          sourceId: proposalId,
          transitionInstance: "proposed",
          payload: { eventId: candidate.eventItemId },
        });
      }
    });
  }
}

/**
 * Proposes a merge of each of the personal Events with each live space Event of the user's spaces that looks like it.
 * Exceptions, trashed and cancelled Events are not proposed. A repeated call adds nothing. Call it with no transaction
 * open.
 */
export async function proposeMergesOfPersonalEvents(
  pool: Pool,
  userId: string,
  eventItemIds: readonly string[],
): Promise<void> {
  const personal = await inPersonalTenantOf(pool, userId, (client) => readPersonalSlots(client, eventItemIds));
  const proposable = personal.filter((slot) => nameKey(slot.name) !== null && slot.date !== null);
  await recordProposals(pool, userId, await findCandidates(pool, userId, proposable));
}

/** A live space Event the pairing job handles, with the space's name. */
export interface MergeTarget extends EventSlot {
  spaceId: string;
  spaceName: string;
  eventId: string;
  icalUid: string;
}

/**
 * The days of a space series read in the space as the member; `null` as `readSeriesCalendar` answers it, and
 * `NotFoundError` when the member left. Call it with no transaction open.
 */
export function readSpaceSeriesAsMember(
  pool: Pool,
  spaceId: string,
  member: { userId: string; role: MembershipRole },
  seriesId: string,
): Promise<SeriesCalendar | null> {
  return runDetachedAsSystem("calendar-merge-proposals", () =>
    runInSpace(spaceId, member, () => withTransaction(pool, (client) => readSeriesCalendar(client, seriesId))),
  );
}

/**
 * After the pairing job paired the member's copies of a space Event by UID: proposes a merge of each other personal Event
 * of the member that looks like it. Call it with no transaction open.
 */
export async function proposeMergesOfSpaceEvent(
  pool: Pool,
  member: { userId: string; role: MembershipRole },
  target: MergeTarget,
): Promise<void> {
  const { userId } = member;
  if (nameKey(target.name) === null || target.date === null) return;
  const slots = await inPersonalTenantOf(pool, userId, async (client) => {
    const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
    if (events === null) return [];
    const { rows } = await client.query<Record<string, unknown>>(
      `${PERSONAL_SLOT_SELECT} AND i.properties->>'date' = $2 ORDER BY i.id`,
      [events.id, target.date],
    );
    return personalSlotsOf(rows).filter((slot) => agreesButForDays(slot, { ...target, uid: target.icalUid }));
  });
  if (slots.length === 0) return;
  let spaceSeries: SeriesCalendar | null = null;
  try {
    if (target.repeats) spaceSeries = await readSpaceSeriesAsMember(pool, target.spaceId, member, target.eventId);
  } catch (error) {
    // The member left the space meanwhile.
    if (error instanceof NotFoundError) return;
    throw error;
  }
  const candidates = slots.map((slot): MergeCandidate => ({
    spaceId: target.spaceId,
    spaceName: target.spaceName,
    spaceEventId: target.eventId,
    eventItemId: slot.eventItemId,
    calendarItemId: slot.calendarItemId,
    eventName: slot.name ?? "",
    repeats: slot.repeats,
    spaceSeries,
  }));
  await recordProposals(pool, userId, candidates);
}

/** An open proposal of the member's personal tenant. */
export interface OpenMergeProposal {
  id: string;
  eventItemId: string;
  spaceId: string;
  spaceEventId: string;
}

const proposalRow = z.object({
  id: z.uuid(),
  event_item_id: z.uuid(),
  space_tenant_id: z.uuid(),
  space_event_id: z.uuid(),
});

function proposalOf(raw: unknown): OpenMergeProposal {
  const row = proposalRow.parse(raw);
  return {
    id: row.id,
    eventItemId: row.event_item_id,
    spaceId: row.space_tenant_id,
    spaceEventId: row.space_event_id,
  };
}

const PROPOSAL_COLUMNS = "id, event_item_id, space_tenant_id, space_event_id";

/** The open proposals of the Event, oldest first. */
async function listOpenProposalsOfEvent(client: PoolClient, eventItemId: string): Promise<OpenMergeProposal[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${PROPOSAL_COLUMNS} FROM event_merge_proposals
      WHERE event_item_id = $1 AND state = 'open' ORDER BY created_at, id`,
    [eventItemId],
  );
  return rows.map(proposalOf);
}

export async function getOpenProposal(client: PoolClient, proposalId: string): Promise<OpenMergeProposal | null> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${PROPOSAL_COLUMNS} FROM event_merge_proposals WHERE id = $1 AND state = 'open'`,
    [proposalId],
  );
  return rows[0] === undefined ? null : proposalOf(rows[0]);
}

/**
 * Decides an `open` proposal and resolves its notification: an accepted one is deleted, a dismissed one kept. A
 * proposal that is not open, because it was decided in the meantime, is a `NotFoundError`.
 */
export async function decideProposal(
  client: PoolClient,
  proposalId: string,
  decision: "accept" | "dismiss",
): Promise<void> {
  const { rowCount } = await client.query(
    decision === "accept"
      ? "DELETE FROM event_merge_proposals WHERE id = $1 AND state = 'open'"
      : "UPDATE event_merge_proposals SET state = 'dismissed', decided_at = now() WHERE id = $1 AND state = 'open'",
    [proposalId],
  );
  if (rowCount === 0) throw new NotFoundError("Not found");
  await resolveNotificationsBySource(client, { sourceTable: MERGE_PROPOSAL_SOURCE_TABLE, sourceId: proposalId });
}

/** Ends the proposals about personal Events that leave the tenant, with their notifications. */
export async function deleteProposalsOfEvents(client: PoolClient, eventItemIds: readonly string[]): Promise<void> {
  const { rows } = await client.query<{ id: string }>(
    "DELETE FROM event_merge_proposals WHERE event_item_id = ANY($1::uuid[]) RETURNING id",
    [eventItemIds],
  );
  for (const { id } of rows) {
    await resolveNotificationsBySource(client, { sourceTable: MERGE_PROPOSAL_SOURCE_TABLE, sourceId: id });
  }
}

/** What the member sees of an open proposal: the space and its Event by name. */
export interface MergeProposalView {
  id: string;
  spaceId: string;
  spaceName: string;
  spaceEventId: string;
  spaceEventName: string;
}

const nameRow = z.object({ id: z.uuid(), name: z.string().nullable() });

async function readSpaceNames(
  client: PoolClient,
  eventIds: readonly string[],
): Promise<{ spaceName: string; eventNames: Map<string, string | null> } | null> {
  const [events, profile] = [await getDatabaseByModuleId(client, EVENTS_MODULE_ID), await getSpaceProfile(client)];
  if (events === null || profile === null) return null;
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT id, properties->>'name' AS name FROM items
      WHERE database_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL
        AND COALESCE(properties->>'${EVENT_CANCELLED_PROPERTY_KEY}', 'false') <> 'true'`,
    [events.id, eventIds],
  );
  const parsed = rows.map((raw) => nameRow.parse(raw));
  return { spaceName: profile.name, eventNames: new Map(parsed.map((row) => [row.id, row.name])) };
}

/** The open proposals of the Event that can be accepted as far as the member's bindings go. */
async function readListedProposals(
  client: PoolClient,
  userId: string,
  eventItemId: string,
): Promise<OpenMergeProposal[]> {
  const proposals = await listOpenProposalsOfEvent(client, eventItemId);
  const calendarItemId = (await getEventRemoteState(client, eventItemId))?.calendarItemId;
  if (calendarItemId === undefined) return proposals;
  const keyOf = (proposal: OpenMergeProposal) => bindingKeyOf({ ...proposal, calendarItemId });
  const isBound = await readBoundPairs(client, userId, proposals.map(keyOf));
  return proposals.filter((proposal) => !isBound(keyOf(proposal)));
}

/**
 * The open proposals of a personal Event with the names read in each space as the member. A proposal whose space the
 * member left, whose space Event is gone or cancelled, or whose space Event the member has come to follow through the
 * calendar of the personal Event is not listed: the two cannot be merged.
 */
export async function listMergeProposals(
  pool: Pool,
  userId: string,
  eventItemId: string,
): Promise<MergeProposalView[]> {
  const proposals = await inPersonalTenantOf(pool, userId, (client) =>
    readListedProposals(client, userId, eventItemId),
  );
  const views = new Map<string, MergeProposalView>();
  for (const spaceId of new Set(proposals.map((proposal) => proposal.spaceId))) {
    const inSpace = proposals.filter((proposal) => proposal.spaceId === spaceId);
    const role = (
      await runDetachedAsSystem("calendar-merge-proposals", () => getActiveSpaceMembership(pool, spaceId, userId))
    )?.role;
    if (role === undefined) continue;
    let names: Awaited<ReturnType<typeof readSpaceNames>>;
    try {
      names = await runDetachedAsSystem("calendar-merge-proposals", () =>
        runInSpace(spaceId, { userId, role }, () =>
          withTransaction(pool, (client) =>
            readSpaceNames(
              client,
              inSpace.map((proposal) => proposal.spaceEventId),
            ),
          ),
        ),
      );
    } catch (error) {
      if (error instanceof NotFoundError) continue;
      throw error;
    }
    if (names === null) continue;
    for (const proposal of inSpace) {
      const eventName = names.eventNames.get(proposal.spaceEventId);
      if (eventName === undefined) continue;
      views.set(proposal.id, {
        id: proposal.id,
        spaceId,
        spaceName: names.spaceName,
        spaceEventId: proposal.spaceEventId,
        spaceEventName: eventName ?? "",
      });
    }
  }
  return proposals.flatMap((proposal) => views.get(proposal.id) ?? []);
}

/** Marks the member's open proposal `dismissed` and resolves its notification; 404 for one that is not open. */
export async function dismissMergeProposal(pool: Pool, userId: string, proposalId: string): Promise<void> {
  await inPersonalTenantOf(pool, userId, (client) => decideProposal(client, proposalId, "dismiss"));
}

/** The Events among `eventIds` of one space are in another one now. */
export async function rekeyMergeProposals(
  client: PoolClient,
  eventIds: readonly string[],
  fromSpaceId: string,
  toSpaceId: string,
): Promise<void> {
  const rekeyed = await client.query(
    `UPDATE event_merge_proposals SET space_tenant_id = $3
      WHERE tenant_id = app_tenant_default() AND space_tenant_id = $2 AND space_event_id = ANY($1::uuid[])`,
    [eventIds, fromSpaceId, toSpaceId],
  );
  logRekeyed(rekeyed.rowCount, "event_merge_proposals", toSpaceId);
}
