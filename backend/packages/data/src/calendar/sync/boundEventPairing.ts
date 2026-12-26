// Finds the space Event a member's calendar copy stands for: a remote event whose UID is the `icalUid` of a live series
// master or single Event in one of the member's spaces. The sync pairs such a copy to the Event (as an observer or
// attendee binding, `calendarSyncApply.ts`) instead of creating a personal Event of it. The lookup runs with no
// transaction of the apply open, one short read per space in the member's scope, in the order of their memberships. Of
// the Events several spaces hold under one UID it prefers the one the member's calendars are bound to already, their own
// source of truth first, so a copy they moved to another calendar follows the Event it followed before. The copy that is
// an Event's source of truth may have another UID than the Event: the sync finds the Event by that one too. A new copy
// goes before all others to an Event whose source is gone, which would be cancelled without it (`matchFor`).
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { runDetachedAsSystem, runInSpace } from "@alldots/shared";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { getItemById } from "../../chokePoint/itemsStore.js";
import { NotFoundError } from "../../errors.js";
import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { listActiveSpaceMemberships, type MembershipRole } from "../../tenancy/membershipsStore.js";
import { withTransaction } from "../../db/pool.js";
import { getSourceOfTruthBinding, listEventCancellations, listOwnBindingsOfEvents } from "../calendarBindingStore.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { EVENT_CANCELLED_PROPERTY_KEY } from "../syncedEventKeys.js";
import type { RemoteEvent } from "./adapter.js";
import { copyIn, type EventCopy } from "./boundEventCopy.js";
import { listWaitingDayTrashes, type WaitingDayTrash } from "./boundEventPushStore.js";
import { seriesRemoteIdOf } from "./boundEventSync.js";
import { listBoundEventRemoteStatesByIcalUids, type BoundRemoteEvent } from "./calendarSyncStore.js";
import { listEventsWithHeldDeletion, type SpaceEventCopy } from "./heldDeletionStore.js";

/** A UID to look up, with the starts its remote series overrides. */
export interface UidLookup {
  uid: string;
  recurrenceIds: readonly string[];
}

export interface SpaceEventMatch {
  spaceId: string;
  /** The space Event the UID stands for: a series master or a single Event. */
  eventId: string;
  /** The user's copy that is the Event's source of truth, when the UID is that one's and not the Event's; else `null`. */
  sourceCopy: EventCopy | null;
  /** Whether the UID is not the Event's own. */
  merged: boolean;
  /**
   * Set when the Event comes back with a copy that can be its source of truth (`boundEventReturn.ts`): the deletion of the
   * user's copy cancelled it. The calendar of that copy, and when it was cancelled.
   */
  returning: { calendarItemId: string; endedAt: Date } | null;
  /** The calendar of the user's copy that is the Event's source of truth when the provider has that copy no more. */
  lostFrom: string | null;
  /**
   * The trashed days of the series whose trash waits for its push; none are read without a requested start or an exception
   * of `sourceCopy`.
   */
  trashedDays: ReadonlyMap<string, WaitingDayTrash>;
}

const uidRow = z.object({ id: z.uuid(), uid: z.string() });
const occurrenceRow = z.object({ id: z.uuid(), recurrence_id: z.string() });

/** The live occurrence items of the series that have a `recurrenceId`, by it. */
export async function listSeriesOccurrences(
  client: PoolClient,
  eventsDatabaseId: string,
  seriesId: string,
): Promise<Map<string, string>> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT DISTINCT ON (properties->>'recurrenceId') id, properties->>'recurrenceId' AS recurrence_id
       FROM items
      WHERE database_id = $1 AND deleted_at IS NULL AND properties->>$2 = $3
        AND properties->>'recurrenceId' IS NOT NULL
      ORDER BY properties->>'recurrenceId', id`,
    [eventsDatabaseId, EVENT_SERIES_ID_PROPERTY_KEY, seriesId],
  );
  return new Map(
    rows.map((raw) => {
      const occurrence = occurrenceRow.parse(raw);
      return [occurrence.recurrence_id, occurrence.id];
    }),
  );
}

/**
 * The live series masters and single Events of the space in scope whose UID is one of `uids`, by UID and then id, without
 * the cancelled ones unless `includeCancelled`.
 */
export async function listSpaceEventsByUid(
  client: PoolClient,
  eventsDatabaseId: string,
  uids: readonly string[],
  { includeCancelled = false }: { includeCancelled?: boolean } = {},
): Promise<{ id: string; uid: string }[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT id, properties->>'icalUid' AS uid
       FROM items
      WHERE database_id = $1 AND deleted_at IS NULL AND properties->>'icalUid' = ANY($2::text[])
        AND properties->>$3 IS NULL AND ($5 OR COALESCE(properties->>$4, 'false') <> 'true')
      ORDER BY properties->>'icalUid', id`,
    [eventsDatabaseId, uids, EVENT_SERIES_ID_PROPERTY_KEY, EVENT_CANCELLED_PROPERTY_KEY, includeCancelled],
  );
  return rows.map((raw) => uidRow.parse(raw));
}

/**
 * Holds the space's attaches of these UIDs, and the returns of cancelled Events with them, back until the transaction
 * ends, so that one of them makes the space's live Event of a UID.
 */
export async function lockSpaceEventUids(client: PoolClient, spaceId: string, uids: readonly string[]): Promise<void> {
  for (const uid of [...new Set(uids)].sort()) {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
      `space-event-uid:${spaceId}:${uid}`,
    ]);
  }
}

/** How a space Event is preferred among those of one UID, the lowest first. */
const PREFERENCE = { source: 0, sourceWithOtherUid: 1, returning: 2, follower: 3, unbound: 4 } as const;

/** A space Event one of the looked up UIDs stands for, and by what. */
interface FoundEvent extends Pick<SpaceEventMatch, "merged" | "sourceCopy"> {
  id: string;
  uid: string;
  returning?: SpaceEventMatch["returning"];
}

/** A UID that is looked up, a space Event it stands for, and the `PREFERENCE` of that one. */
interface RankedMatch {
  uid: string;
  rank: number;
  match: SpaceEventMatch;
}

/**
 * The live, not cancelled Events of the space in scope that have another UID than their source of truth, by the UID of
 * that one, with it: the user's copy among `copies`.
 */
async function listEventsByUidOfSource(
  client: PoolClient,
  eventsDatabaseId: string,
  { spaceId, userId }: { spaceId: string; userId: string },
  copies: readonly BoundRemoteEvent[],
): Promise<FoundEvent[]> {
  const found: FoundEvent[] = [];
  for (const copy of copies) {
    const { spaceTenantId, spaceEventId: id, calendarItemId, baseSnapshot } = copy;
    const uid = baseSnapshot.icalUid;
    if (seriesRemoteIdOf(copy) !== null || spaceTenantId !== spaceId || typeof uid !== "string") continue;
    const source = await getSourceOfTruthBinding(client, spaceId, id);
    if (source?.userId !== userId || source.calendarItemId !== calendarItemId) continue;
    const event = await getItemById(client, eventsDatabaseId, id);
    if (event === null || event.deletedAt !== null) continue;
    if (event.properties[EVENT_CANCELLED_PROPERTY_KEY] === true || event.properties.icalUid === uid) continue;
    found.push({ id, uid, merged: true, sourceCopy: copyIn(copies, { calendarItemId, spaceId, eventId: id }) });
  }
  return found;
}

/**
 * The live Events of the space in scope that the deletion of a copy of the user's cancelled and that got no source of
 * truth since, by each of `uids` that is the Event's or that copy's: they are still cancelled, or a return stopped before
 * the copy was paired. None of a UID, of either, that another live, not cancelled Event of the space has.
 */
async function listReturningEvents(
  client: PoolClient,
  eventsDatabaseId: string,
  { spaceId, userId }: { spaceId: string; userId: string },
  uids: readonly string[],
): Promise<FoundEvent[]> {
  const named = await listSpaceEventsByUid(client, eventsDatabaseId, uids, { includeCancelled: true });
  const sources = await listEventCancellations(client, spaceId, userId, { eventIds: named.map(({ id }) => id), uids });
  const found: FoundEvent[] = [];
  for (const { eventId: id, calendarItemId, endedAt, cancellation } of sources) {
    const event = await getItemById(client, eventsDatabaseId, id);
    if (event === null || event.deletedAt !== null) continue;
    const ownUid = event.properties.icalUid;
    for (const uid of uids) {
      if (uid !== ownUid && uid !== cancellation.icalUid) continue;
      const known = [uid, ownUid].filter((each) => typeof each === "string");
      const live = await listSpaceEventsByUid(client, eventsDatabaseId, known);
      if (live.some((other) => other.id !== id)) continue;
      found.push({ id, uid, merged: uid !== ownUid, sourceCopy: null, returning: { calendarItemId, endedAt } });
    }
  }
  return found;
}

/** What the lookup knows of the user's own copies: those with one of the UIDs, and those the provider has no more. */
interface OwnCopies {
  states: readonly BoundRemoteEvent[];
  gone: readonly SpaceEventCopy[];
  /** Whether Events that a new copy brings back are looked for. */
  findsReturning: boolean;
}

/** The calendar of the user's copy that is the Event's source of truth, when it is one of `gone`. */
async function lostSourceCalendar(
  client: PoolClient,
  { spaceId, eventId, userId }: { spaceId: string; eventId: string; userId: string },
  gone: readonly SpaceEventCopy[],
): Promise<string | null> {
  const calendars = gone
    .filter((copy) => copy.spaceId === spaceId && copy.eventId === eventId)
    .map((copy) => copy.calendarItemId);
  if (calendars.length === 0) return null;
  const source = await getSourceOfTruthBinding(client, spaceId, eventId);
  return source?.userId === userId && calendars.includes(source.calendarItemId) ? source.calendarItemId : null;
}

/** The space's Events of each UID, the preferred first and then by id. */
async function readMatches(
  client: PoolClient,
  spaceId: string,
  { userId, role }: { userId: string; role: MembershipRole },
  lookups: readonly UidLookup[],
  { states: copies, gone, findsReturning }: OwnCopies,
): Promise<RankedMatch[]> {
  const matches: RankedMatch[] = [];
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (events === null) return matches;
  const uids = lookups.map((lookup) => lookup.uid);
  const found = await listSpaceEventsByUid(client, events.id, uids);
  const returning =
    findsReturning && role !== "viewer" ? await listReturningEvents(client, events.id, { spaceId, userId }, uids) : [];
  if (found.length === 0 && copies.length === 0 && returning.length === 0) return matches;
  const own = await listOwnBindingsOfEvents(
    client,
    spaceId,
    userId,
    found.map((row) => row.id),
  );
  const ofSource = await listEventsByUidOfSource(client, events.id, { spaceId, userId }, copies);
  const ranked: (FoundEvent & { rank: number })[] = [
    ...found.map((row) => ({
      ...row,
      merged: false,
      sourceCopy: null,
      rank: PREFERENCE[own.get(row.id) ?? "unbound"],
    })),
    ...ofSource.map((row) => ({ ...row, rank: PREFERENCE.sourceWithOtherUid })),
    ...returning.map((row) => ({ ...row, rank: PREFERENCE.returning })),
  ];
  for (const row of ranked.sort((a, b) => a.rank - b.rank)) {
    const lostFrom = await lostSourceCalendar(client, { spaceId, eventId: row.id, userId }, gone);
    const recurrenceIds = lookups.find((lookup) => lookup.uid === row.uid)?.recurrenceIds ?? [];
    const hasExceptions = recurrenceIds.length > 0 || (row.sourceCopy?.exceptions.length ?? 0) > 0;
    const trashedDays = !hasExceptions
      ? new Map<string, WaitingDayTrash>()
      : await listWaitingDayTrashes(client, row.id);
    matches.push({
      uid: row.uid,
      rank: row.rank,
      match: {
        spaceId,
        eventId: row.id,
        sourceCopy: row.sourceCopy,
        merged: row.merged,
        returning: row.returning ?? null,
        lostFrom,
        trashedDays,
      },
    });
  }
  return matches;
}

/** The space Events of each UID in one space of the user's; none in a space the user left after `membership` was read. */
async function readMatchesAsMember(
  pool: Pool,
  userId: string,
  membership: { tenantId: string; role: MembershipRole },
  lookups: readonly UidLookup[],
  copies: OwnCopies,
): Promise<RankedMatch[]> {
  try {
    return await runDetachedAsSystem("calendar-pairing", () =>
      runInSpace(membership.tenantId, { userId, role: membership.role }, () =>
        withTransaction(pool, (client) =>
          readMatches(client, membership.tenantId, { userId, role: membership.role }, lookups, copies),
        ),
      ),
    );
  } catch (error) {
    if (error instanceof NotFoundError) return [];
    throw error;
  }
}

const listMemberships = (pool: Pool, userId: string) =>
  runDetachedAsSystem("calendar-pairing", () => listActiveSpaceMemberships(pool, userId));

/** The matches of every space of the user's, the preferred first, those with equal preference in the memberships' order. */
async function readRankedMatches(
  pool: Pool,
  userId: string,
  lookups: readonly UidLookup[],
  copies: OwnCopies = { states: [], gone: [], findsReturning: false },
): Promise<RankedMatch[]> {
  if (lookups.length === 0) return [];
  const found: RankedMatch[] = [];
  for (const membership of await listMemberships(pool, userId)) {
    found.push(...(await readMatchesAsMember(pool, userId, membership, lookups, copies)));
  }
  return found.sort((a, b) => a.rank - b.rank);
}

/**
 * The space Events of each UID (a trashed, cancelled or occurrence item is none), the preferred first: those whose
 * active source of truth is the user's, then those whose source is a copy of the user's that has the UID although the
 * Event has another (`sourceCopy`), in any of their calendars, then the cancelled ones that come back with a copy of the
 * user's (`returning`), then those of which the user has another active binding, through any calendar, then the rest.
 * Equals are in the order of the user's memberships. `deleted` are the user's copies the caller found deleted at the
 * provider; those whose deletion is held are read here. A space the user left while this ran has no match. Call it in
 * the scope of the user's personal tenant, with no transaction open.
 */
export async function findSpaceEventsByUid(
  pool: Pool,
  userId: string,
  lookups: readonly UidLookup[],
  deleted: readonly SpaceEventCopy[],
): Promise<Map<string, SpaceEventMatch[]>> {
  const found = new Map<string, SpaceEventMatch[]>();
  if (lookups.length === 0) return found;
  const uids = lookups.map((lookup) => lookup.uid);
  const copies = await withTransaction(pool, async (client) => ({
    states: await listBoundEventRemoteStatesByIcalUids(client, uids),
    gone: [...deleted, ...(await listEventsWithHeldDeletion(client))],
    findsReturning: true,
  }));
  for (const { uid, match } of await readRankedMatches(pool, userId, lookups, copies)) {
    found.set(uid, [...(found.get(uid) ?? []), match]);
  }
  return found;
}

/** The space Event as a key of the Events a pass has given a new copy to (`matchFor`). */
export const spaceEventKey = ({ spaceId, eventId }: Pick<SpaceEventMatch, "spaceId" | "eventId">): string =>
  `${spaceId}:${eventId}`;

/**
 * The space Event a new copy in the calendar is paired with, among `matches` of its UID. One that can be a source of
 * truth (`isWritable`) goes to an Event whose source is gone and that got no other new copy in this pass (`given`), first
 * to one that was in the same calendar; any other goes to the preferred Event. Only one that can be a source brings a
 * cancelled Event back: of several first one that got no other new copy, then one it was in the calendar of, then the one
 * cancelled last.
 */
export function matchFor(
  matches: readonly SpaceEventMatch[] | undefined,
  { calendarItemId, isWritable }: { calendarItemId: string; isWritable: boolean },
  given: ReadonlySet<string>,
): SpaceEventMatch | undefined {
  const lost = isWritable
    ? (matches ?? []).filter((match) => match.lostFrom !== null && !given.has(spaceEventKey(match)))
    : [];
  const found = lost.find((match) => match.lostFrom === calendarItemId) ?? lost[0];
  if (found !== undefined) return found;
  const eligible = (matches ?? []).filter((match) => isWritable || match.returning === null);
  if (eligible[0] === undefined || eligible[0].returning === null) return eligible[0];
  const isGiven = (match: SpaceEventMatch) => Number(given.has(spaceEventKey(match)));
  const isElsewhere = (match: SpaceEventMatch) => Number(match.returning?.calendarItemId !== calendarItemId);
  const endedAt = (match: SpaceEventMatch) => match.returning?.endedAt.getTime() ?? 0;
  return eligible
    .filter((match) => match.returning !== null)
    .sort((a, b) => isGiven(a) - isGiven(b) || isElsewhere(a) - isElsewhere(b) || endedAt(b) - endedAt(a))[0];
}

/**
 * The space Event that has each UID itself, in every space of the user's memberships, those of one UID in the order in
 * which `findSpaceEventsByUid` prefers them: a copy the first one cannot take may be another space's. Call it with no
 * transaction open.
 */
export async function listSpaceEventsInEverySpace(
  pool: Pool,
  userId: string,
  uids: readonly string[],
): Promise<SpaceEventMatch[]> {
  const lookups = uids.map((uid) => ({ uid, recurrenceIds: [] }));
  return (await readRankedMatches(pool, userId, lookups)).map(({ match }) => match);
}

/** Whether the provider's SEQUENCE of the event is lower than the one of the snapshot stored with its binding. */
export function isOlderSequence(event: RemoteEvent, snapshot: Record<string, unknown>): boolean {
  const stored = snapshot.sequence;
  return typeof event.sequence === "number" && typeof stored === "number" && event.sequence < stored;
}

export function uidOf(event: RemoteEvent): string | null {
  return typeof event.icalUid === "string" && event.icalUid.trim() !== "" ? event.icalUid : null;
}

/**
 * The bound master or single Event among `deleted`, those deleted in the calendar of a new event with this UID, whose
 * place the event takes: the one bound to `match`, the space Event the new one is paired with, else the first with the
 * UID, unless the new one is to be the source of an Event that lost its own or was cancelled.
 */
export function replacedMaster<T extends BoundRemoteEvent>(
  deleted: readonly T[],
  uid: string | null,
  match: SpaceEventMatch | undefined,
): T | undefined {
  const bound = deleted.find((row) => row.spaceTenantId === match?.spaceId && row.spaceEventId === match.eventId);
  if (bound !== undefined || (match !== undefined && (match.lostFrom ?? match.returning) !== null)) return bound;
  return deleted.find((row) => row.baseSnapshot.icalUid === uid);
}

/** A remote event no state holds that may be a copy of a space Event: it carries a UID, with the overrides it has. */
export interface PairableEvent<T> {
  target: T;
  event: RemoteEvent;
  overrides: RemoteEvent[];
}

/** The masters and single Events among `upserts` that no state holds and that carry a UID, with their overrides. */
export function pairableEvents<T>(
  target: T,
  upserts: readonly RemoteEvent[],
  storedIds: ReadonlySet<string>,
): PairableEvent<T>[] {
  return upserts
    .filter((event) => event.seriesRemoteId === null && uidOf(event) !== null && !storedIds.has(event.remoteId))
    .map((event) => ({
      target,
      event,
      overrides: upserts.filter(
        (override) => override.seriesRemoteId === event.remoteId && !storedIds.has(override.remoteId),
      ),
    }));
}
