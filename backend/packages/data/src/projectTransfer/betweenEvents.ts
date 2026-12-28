// The Events of an item that goes from one space into another: what the space it leaves gives up, what the person's own
// tenant re-keys, and what the space it comes to gets. The bindings of the person who moves them go along, those of
// other members end as at the return.
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { z } from "zod";
import { insertDaysElsewhere, takeDaysElsewhere, type DayElsewhere } from "../calendar/eventDaysElsewhereStore.js";
import {
  insertMailCalendarFacts,
  takeEventCalendarFacts,
  type TakenCalendarFacts,
} from "../calendar/eventCalendarFactsStore.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../calendar/eventOccurrenceId.js";
import { isEventSeriesRow } from "../calendar/eventSeries.js";
import { EVENT_EXCEPTION_DATES_PROPERTY_KEY } from "../calendar/syncedEventFields.js";
import { getSystemTimezone } from "../systemSettings.js";
import {
  endBindingsOfSpace,
  getCalendarAddresses,
  isSourceRole,
  type BindingRole,
  lockSourceRows,
} from "../calendar/calendarBindingStore.js";
import { rekeyMergeProposals } from "../calendar/eventMergeProposals.js";
import { insertSharedCompanions, takeSharedCompanions } from "../calendar/sharedCompanionEvents.js";
import { listSharedEventMailOfSpace, rekeySharedEventMail } from "../calendar/sharedEventMailStore.js";
import { hasWaitingBoundAttendeesChange } from "../calendar/sync/boundAttendeesChangeQueue.js";
import { rekeyKeptDays } from "../calendar/sync/boundEventKeptDayStore.js";
import { takeBoundEventPushes, type TakenBoundEventPush } from "../calendar/sync/boundEventPushStore.js";
import { deleteSyncRecordsOfItems } from "../calendar/sync/boundEventSyncRecordStore.js";
import { rekeyBoundStates } from "../calendar/sync/calendarSyncStore.js";
import { listStuckPushes, readEventNames, type StuckPush } from "./betweenEventsInTheWay.js";
import type { TransferHalf } from "./moveBetweenOwnTenants.js";
import { tryLockMeetingUid, requireNoWaitingMail } from "./parts/eventMail.js";
import { applyPatches, bindInSpace, placeInCalendar, readSeriesExceptions, type TakenSeries } from "./parts/events.js";
import type { SystemSchema } from "./systemSchema.js";
import { NotPreparedError } from "./transferStorage.js";

interface OwnBinding {
  role: BindingRole;
  calendarItemId: string;
  writable: boolean;
  calendarAddresses: string[];
  privateDetails: boolean;
  merged: boolean;
}

export interface TakenEventsBetween {
  events: readonly { id: string; masterId: string }[];
  /** The trashed days of the series, whose cancellations may still wait for their push. */
  trashedDays: readonly { id: string; masterId: string }[];
  /** The bindings of the person who moves, by series master or single Event. */
  bindings: ReadonlyMap<string, OwnBinding>;
  pushes: readonly TakenBoundEventPush[];
  daysElsewhere: readonly DayElsewhere[];
  /** What each Event is told in the space it comes to: the days its series leaves out. */
  patches: readonly { itemId: string; properties: Record<string, unknown>; snapshotZone: null }[];
  /** The time zone of the space the Events leave. */
  sourceZone: string;
  facts: readonly TakenCalendarFacts[];
  stuck: readonly StuckPush[];
  names: ReadonlyMap<string, { name: string | null; date: string | null }>;
}

const eventRow = z.object({ id: z.uuid(), master_id: z.uuid() });

/**
 * Takes what the space in scope holds about the calendars and mail of the Events among `itemIds`, before their rows
 * leave. The owner's answer to an invitation is their own value and goes with the other values.
 */
export async function takeEventsBetween(
  { client, transfer }: TransferHalf,
  itemIds: readonly string[],
  space: SystemSchema,
): Promise<TakenEventsBetween> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT id, coalesce(properties->>$3, id::text) AS master_id FROM items
      WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND database_id = $2 ORDER BY id`,
    [itemIds, space.databases.get("events") ?? null, EVENT_SERIES_ID_PROPERTY_KEY],
  );
  const eventOf = (raw: Record<string, unknown>) => {
    const row = eventRow.parse(raw);
    return { id: row.id, masterId: row.master_id };
  };
  const events = rows.map(eventOf);
  const eventIds = events.map((event) => event.id);
  await requireNoWaitingMail(client, transfer.spaceTenantId, eventIds);
  const stuck = await listStuckPushes(client, transfer.ownerUserId, eventIds);
  const names = await readEventNames(client, eventIds);
  const trashed = await client.query<Record<string, unknown>>(
    `SELECT id, properties->>$2 AS master_id FROM items
      WHERE tenant_id = app_tenant_default() AND deleted_at IS NOT NULL
        AND database_id = $1 AND properties->>$2 = ANY($3::text[])`,
    [space.databases.get("events") ?? null, EVENT_SERIES_ID_PROPERTY_KEY, eventIds],
  );
  const trashedDays = trashed.rows.map(eventOf);
  const pushes = await takeBoundEventPushes(client, [...eventIds, ...trashedDays.map((day) => day.id)]);
  if (pushes.some((push) => push.leased)) throw new NotPreparedError("a calendar push runs");
  const daysElsewhere = await takeDaysElsewhere(client, eventIds);
  const facts = await takeEventCalendarFacts(client, eventIds);
  // A request that changes guests holds the source rows while it queues its job, so the job is looked for under them.
  const masterIds = [...new Set(events.map((event) => event.masterId))];
  await lockSourceRows(client, transfer.spaceTenantId, masterIds);
  for (const masterId of masterIds) {
    if (await hasWaitingBoundAttendeesChange(client, masterId)) throw new NotPreparedError("a change of guests waits");
  }
  await deleteSyncRecordsOfItems(client, eventIds);
  const bindings = new Map<string, OwnBinding>();
  for (const binding of await endBindingsOfSpace(client, transfer.spaceTenantId, eventIds)) {
    if (binding.userId !== transfer.ownerUserId) continue;
    // Else the mirror, whose copy the Event took its values from.
    if (isSourceRole(binding.role) || !bindings.has(binding.eventId)) {
      bindings.set(binding.eventId, {
        role: binding.role,
        calendarItemId: binding.calendarItemId,
        writable: binding.writable,
        privateDetails: binding.privateDetails,
        merged: binding.merged,
        calendarAddresses: await getCalendarAddresses(client, transfer.ownerUserId, binding.calendarItemId),
      });
    }
  }
  const cancelled = new Set(trashedDays.map((day) => day.id));
  const live = events.filter((event) => !cancelled.has(event.id));
  const patches = await readPatches(client, live, space.databases.get("events") ?? null);
  const sourceZone = await getSystemTimezone(client);
  return { events, trashedDays, bindings, pushes, daysElsewhere, patches, sourceZone, facts, stuck, names };
}

const seriesRow = z.object({ id: z.uuid(), properties: z.record(z.string(), z.unknown()) });

/** A day the space keeps, cancelled or of another project, is one the series leaves out where it goes. */
async function readPatches(
  client: PoolClient,
  events: readonly { id: string; masterId: string }[],
  databaseId: string | null,
): Promise<TakenEventsBetween["patches"]> {
  if (databaseId === null || events.length === 0) return [];
  const { rows } = await client.query<Record<string, unknown>>(
    "SELECT id, properties FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])",
    [events.map((event) => event.id)],
  );
  const itemsById = new Map(rows.map((row) => seriesRow.parse(row)).map((row) => [row.id, row]));
  const patches: { itemId: string; properties: Record<string, unknown>; snapshotZone: null }[] = [];
  for (const { id, masterId } of events) {
    const item = itemsById.get(id);
    if (!item) throw new Error("An Event of the set is gone");
    const properties: Record<string, unknown> = {};
    if (id === masterId && isEventSeriesRow(item.properties)) {
      const days = events.filter((event) => event.masterId === id && event.id !== id);
      const { exceptionDates } = await readSeriesExceptions(
        client,
        { ...item, databaseId },
        days.flatMap((day) => itemsById.get(day.id) ?? []),
      );
      if (!isDeepStrictEqual(exceptionDates, item.properties[EVENT_EXCEPTION_DATES_PROPERTY_KEY] ?? [])) {
        properties[EVENT_EXCEPTION_DATES_PROPERTY_KEY] = exceptionDates;
      }
    }
    patches.push({ itemId: id, properties, snapshotZone: null });
  }
  return patches;
}

/** What the person's own tenant keeps about the Events, and which of them it knows as theirs. */
export interface BookedEvents {
  /** The Events of the person that are reached by mail or are the companion of a subscribed event. */
  own: ReadonlySet<string>;
}

/**
 * In the person's own tenant: waits for what is on its way about their meetings, and ties what names the Events to the
 * space they go to.
 */
export async function bookEventsBetween(
  { client, transfer }: TransferHalf,
  taken: TakenEventsBetween,
  sourceSpaceId: string,
): Promise<BookedEvents> {
  const eventIds = taken.events.map((event) => event.id);
  const mail = await listSharedEventMailOfSpace(client, sourceSpaceId, eventIds);
  for (const row of mail) await tryLockMeetingUid(client, row.icalUid);
  // A change of guests writes only the owner's row: one that committed before the lock left its messages queued.
  await requireNoWaitingMail(
    client,
    sourceSpaceId,
    mail.map((row) => row.eventId),
  );
  const companions = await takeSharedCompanions(client, sourceSpaceId, eventIds);
  await insertSharedCompanions(client, transfer.spaceTenantId, companions);
  await rekeySharedEventMail(client, eventIds, sourceSpaceId, transfer.spaceTenantId);
  await rekeyMergeProposals(client, eventIds, sourceSpaceId, transfer.spaceTenantId);
  await rekeyBoundStates(client, eventIds, sourceSpaceId, transfer.spaceTenantId);
  await rekeyKeptDays(client, eventIds, sourceSpaceId, transfer.spaceTenantId);
  return { own: new Set([...mail.map((row) => row.eventId), ...companions.map((row) => row.eventId)]) };
}

/**
 * In the space the Events come to, once their items are there. `ids` maps the people of the space they left to those of
 * this one; a guest without one is told by name and address alone. An Event the person neither follows with a calendar
 * of theirs nor reaches by mail is a local one here.
 */
export async function insertEventsBetween(
  half: TransferHalf,
  target: SystemSchema,
  taken: TakenEventsBetween,
  booked: BookedEvents,
  ids: ReadonlyMap<string, string>,
): Promise<void> {
  const { client } = half;
  if (taken.events.length === 0) return;
  await placeInCalendar(
    client,
    target,
    taken.events.map((event) => event.id),
  );
  const kept = taken.facts.filter(({ eventId }) => taken.bindings.has(eventId) || booked.own.has(eventId));
  for (const { eventId, facts, invitedBy, meetingUid, revision } of kept) {
    const attendees = facts.attendees.map(({ personId, ...rest }) => {
      if (personId === undefined) return rest;
      const here = ids.get(personId);
      return here === undefined ? rest : { ...rest, personId: here };
    });
    await insertMailCalendarFacts(client, eventId, { ...facts, attendees }, { invitedBy, meetingUid, revision });
  }
  const bySeries = new Map<string, string[]>();
  for (const { seriesId, day } of taken.daysElsewhere) {
    bySeries.set(seriesId, [...(bySeries.get(seriesId) ?? []), day]);
  }
  for (const [seriesId, days] of bySeries) await insertDaysElsewhere(client, seriesId, days);
  // Before the bindings, whose pushes read the Events.
  await applyPatches(client, taken.patches, taken.sourceZone);
  await bindInSpace(half, seriesToBind(taken, kept));
}

const pushStatus = z.enum(["pending", "sent", "conflict", "failed"]);

/** Each series of the person's calendars, as the move of a project binds one. */
function seriesToBind(taken: TakenEventsBetween, facts: readonly TakenCalendarFacts[]): TakenSeries[] {
  const factsOfEvent = new Map(facts.map((row) => [row.eventId, row.facts]));
  return [...taken.bindings].map(([masterId, binding]) => {
    const trashed = taken.trashedDays.filter((day) => day.masterId === masterId);
    const days = taken.events.filter(
      (event) => event.masterId === masterId && event.id !== masterId && !trashed.some((day) => day.id === event.id),
    );
    const ofSeries = new Set([masterId, ...[...days, ...trashed].map((day) => day.id)]);
    const own = factsOfEvent.get(masterId) ?? null;
    const locked = own !== null && own.lock !== null;
    // Another member's source takes another member's changes.
    const pushes = (
      isSourceRole(binding.role) ? taken.pushes.filter((push) => ofSeries.has(push.eventItemId)) : []
    ).map(({ eventItemId, status, lastErrorCode }) => ({
      eventItemId,
      status: pushStatus.parse(status),
      lastErrorCode,
    }));
    if (locked && pushes.some((push) => push.status === "pending")) {
      throw new NotPreparedError("an event waits to reach its provider");
    }
    return {
      series: {
        master: { id: masterId },
        days: days.map((day) => ({ id: day.id })),
        kind: {
          kind: "bound",
          role: binding.role,
          calendarItemId: binding.calendarItemId,
          writable: binding.writable,
          calendarAddresses: binding.calendarAddresses,
          facts: locked ? own : null,
        },
      },
      pushes,
      // A cancellation that has not reached the provider is sent from the series.
      cancels:
        isSourceRole(binding.role) &&
        taken.pushes.some((push) => push.status !== "sent" && trashed.some((day) => day.id === push.eventItemId)),
      daysElsewhere: [],
      sharing: { privateDetails: binding.privateDetails, merged: binding.merged },
    };
  });
}
