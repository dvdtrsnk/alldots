// Finds the space Event a member's calendar copy stands for: a remote event whose UID is the `icalUid` of a live series
// master or single Event in one of the member's spaces. The sync pairs such a copy to the Event (as an observer or
// attendee binding, `calendarSyncApply.ts`) instead of creating a personal Event of it. The lookup runs with no
// transaction of the apply open, one short read per space in the member's scope, in the order of their memberships.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { runDetachedAsSystem, runInSpace } from "@alldots/shared";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { NotFoundError } from "../../errors.js";
import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { listActiveSpaceMemberships, type MembershipRole } from "../../tenancy/membershipsStore.js";
import { withTransaction } from "../../db/pool.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { EVENT_CANCELLED_PROPERTY_KEY } from "../syncedEventKeys.js";
import type { RemoteEvent } from "./adapter.js";
import { listWaitingDayTrashes, type WaitingDayTrash } from "./boundEventPushStore.js";
import type { BoundRemoteEvent } from "./calendarSyncStore.js";

/** A UID to look up, with the starts its remote series overrides, which pair with the series' occurrence items. */
export interface UidLookup {
  uid: string;
  recurrenceIds: readonly string[];
}

export interface SpaceEventMatch {
  spaceId: string;
  /** The space Event that has the UID: a series master or a single Event. */
  eventId: string;
  /** The occurrence item of the series that replaces each requested start; a start with no item is absent. */
  occurrences: ReadonlyMap<string, string>;
  /** The trashed days of the series whose trash waits for its push; none are read without a requested start. */
  trashedDays: ReadonlyMap<string, WaitingDayTrash>;
}

const uidRow = z.object({ id: z.uuid(), uid: z.string() });
const occurrenceRow = z.object({ id: z.uuid(), recurrence_id: z.string() });

/** The live occurrence items of the series that have a `recurrenceId`, by it; `recurrenceIds` limits them to those starts. */
export async function listSeriesOccurrences(
  client: PoolClient,
  eventsDatabaseId: string,
  seriesId: string,
  recurrenceIds: readonly string[] | null,
): Promise<Map<string, string>> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT DISTINCT ON (properties->>'recurrenceId') id, properties->>'recurrenceId' AS recurrence_id
       FROM items
      WHERE database_id = $1 AND deleted_at IS NULL AND properties->>$2 = $3
        AND properties->>'recurrenceId' IS NOT NULL
        AND ($4::text[] IS NULL OR properties->>'recurrenceId' = ANY($4::text[]))
      ORDER BY properties->>'recurrenceId', id`,
    [eventsDatabaseId, EVENT_SERIES_ID_PROPERTY_KEY, seriesId, recurrenceIds],
  );
  return new Map(
    rows.map((raw) => {
      const occurrence = occurrenceRow.parse(raw);
      return [occurrence.recurrence_id, occurrence.id];
    }),
  );
}

/**
 * The live, not cancelled series masters and single Events of the space in scope whose UID is one of `uids`, by UID and
 * then id.
 */
export async function listSpaceEventsByUid(
  client: PoolClient,
  eventsDatabaseId: string,
  uids: readonly string[],
): Promise<{ id: string; uid: string }[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT id, properties->>'icalUid' AS uid
       FROM items
      WHERE database_id = $1 AND deleted_at IS NULL AND properties->>'icalUid' = ANY($2::text[])
        AND properties->>$3 IS NULL AND COALESCE(properties->>$4, 'false') <> 'true'
      ORDER BY properties->>'icalUid', id`,
    [eventsDatabaseId, uids, EVENT_SERIES_ID_PROPERTY_KEY, EVENT_CANCELLED_PROPERTY_KEY],
  );
  return rows.map((raw) => uidRow.parse(raw));
}

async function readMatches(
  client: PoolClient,
  spaceId: string,
  lookups: readonly UidLookup[],
): Promise<Map<string, SpaceEventMatch>> {
  const matches = new Map<string, SpaceEventMatch>();
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (events === null) return matches;
  const found = await listSpaceEventsByUid(
    client,
    events.id,
    lookups.map((lookup) => lookup.uid),
  );
  for (const row of found) {
    if (matches.has(row.uid)) continue;
    const recurrenceIds = lookups.find((lookup) => lookup.uid === row.uid)?.recurrenceIds ?? [];
    const occurrences =
      recurrenceIds.length === 0
        ? new Map<string, string>()
        : await listSeriesOccurrences(client, events.id, row.id, recurrenceIds);
    const trashedDays =
      recurrenceIds.length === 0 ? new Map<string, WaitingDayTrash>() : await listWaitingDayTrashes(client, row.id);
    matches.set(row.uid, { spaceId, eventId: row.id, occurrences, trashedDays });
  }
  return matches;
}

/** The space Event of each UID in one space of the user's; none in a space the user left after `membership` was read. */
async function readMatchesAsMember(
  pool: Pool,
  userId: string,
  membership: { tenantId: string; role: MembershipRole },
  lookups: readonly UidLookup[],
): Promise<Map<string, SpaceEventMatch>> {
  try {
    return await runDetachedAsSystem("calendar-pairing", () =>
      runInSpace(membership.tenantId, { userId, role: membership.role }, () =>
        withTransaction(pool, (client) => readMatches(client, membership.tenantId, lookups)),
      ),
    );
  } catch (error) {
    if (error instanceof NotFoundError) return new Map();
    throw error;
  }
}

const listMemberships = (pool: Pool, userId: string) =>
  runDetachedAsSystem("calendar-pairing", () => listActiveSpaceMemberships(pool, userId));

/**
 * The space Event of each UID, from the first space of the user's memberships that holds one (a trashed, cancelled or
 * occurrence item is none). A space the user left while this ran has no match. Call it with no transaction open.
 */
export async function findSpaceEventsByUid(
  pool: Pool,
  userId: string,
  lookups: readonly UidLookup[],
): Promise<Map<string, SpaceEventMatch>> {
  const found = new Map<string, SpaceEventMatch>();
  if (lookups.length === 0) return found;
  for (const membership of await listMemberships(pool, userId)) {
    const remaining = lookups.filter((lookup) => !found.has(lookup.uid));
    if (remaining.length === 0) break;
    for (const [uid, match] of await readMatchesAsMember(pool, userId, membership, remaining)) found.set(uid, match);
  }
  return found;
}

/**
 * The space Event of each UID in every space of the user's memberships, in their order: a copy the first space's Event
 * cannot take may be another space's. Call it with no transaction open.
 */
export async function listSpaceEventsInEverySpace(
  pool: Pool,
  userId: string,
  uids: readonly string[],
): Promise<SpaceEventMatch[]> {
  if (uids.length === 0) return [];
  const lookups = uids.map((uid) => ({ uid, recurrenceIds: [] }));
  const found: SpaceEventMatch[] = [];
  for (const membership of await listMemberships(pool, userId)) {
    found.push(...(await readMatchesAsMember(pool, userId, membership, lookups)).values());
  }
  return found;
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
 * Whether an event with this UID takes the place of the bound master or single Event `row` that is deleted in the same
 * calendar: it has its UID, or `match`, the space Event with the UID, is the one `row` is bound to.
 */
export function takesPlaceOf(row: BoundRemoteEvent, uid: string | null, match: SpaceEventMatch | undefined): boolean {
  return (
    (row.spaceTenantId === match?.spaceId && row.spaceEventId === match.eventId) || row.baseSnapshot.icalUid === uid
  );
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
