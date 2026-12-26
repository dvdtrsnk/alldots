// The page of a calendar event: the Events item its notes, recordings and tasks are attached to. A stored Event is
// its own page; an occurrence of an Event series gets its occurrence item; an event of a subscribed calendar gets a
// companion Event bound to the feed's identity of that event, so the page outlives the feed row.
import type { PoolClient } from "pg";
import { z } from "zod";
import * as databasesStore from "../chokePoint/databasesStore.js";
import { createItemWithClient, updateItemWithClient } from "../chokePoint/itemWrites.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { NotFoundError } from "../errors.js";
import { SUBSCRIBED_EVENTS_MODULE_ID } from "../seed/calendarsKeys.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import type { ItemRow } from "../types.js";
import { CALENDAR_MODULE_ID } from "./calendarModuleId.js";
import { copiedEndDate } from "./duplicateCalendarItem.js";
import { parseOccurrenceId, SUBSCRIBED_EVENT_KEY_PROPERTY_KEY } from "./eventOccurrenceId.js";
import { listSharedCompanionsByPrefix } from "./sharedCompanionEvents.js";
import { enqueueSharedCompanionRefresh } from "./sharedCompanionJob.js";
import { materializeEventOccurrence, type MaterializeEventOccurrenceOptions } from "./materializeEventOccurrence.js";
import { readSchedule, readSubscribedEventCalendars } from "./timelineSubscribedEventSource.js";

const itemIdSchema = z.uuid();

export interface EnsureEventPageResult {
  /** The Events item that is the page. */
  eventId: string;
  created: boolean;
}

/** `<id>` or `<id>@<YYYY-MM-DD>`; anything else is no event. */
function parseRef(ref: string): { id: string; day: string | null } {
  const occurrence = parseOccurrenceId(ref);
  if (occurrence !== null) return { id: occurrence.seriesId, day: occurrence.occurrenceDate };
  if (!itemIdSchema.safeParse(ref).success) throw new NotFoundError("Event not found");
  return { id: ref.toLowerCase(), day: null };
}

/**
 * Run inside the caller's transaction. `ref` is an id the calendar timeline gives an event entry: a stored Event, a
 * virtual occurrence `<seriesId>@<day>` (materialized here, see `materializeEventOccurrence`), or a subscribed event
 * row or its occurrence `<rowId>@<day>`. A trashed Event, a cancelled occurrence and anything that is no event of the
 * tenant are `NotFoundError`.
 */
export async function ensureEventPage(
  client: PoolClient,
  ref: string,
  options: MaterializeEventOccurrenceOptions,
): Promise<EnsureEventPageResult> {
  const { id, day } = parseRef(ref);
  const events = await databasesStore.getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (!events) throw new NotFoundError("Event not found");

  const event = await itemsStore.getItemById(client, events.id, id);
  if (event !== null) {
    if (event.deletedAt !== null) throw new NotFoundError("Event not found");
    if (day === null) return { eventId: event.id, created: false };
    const { item, created } = await materializeEventOccurrence(client, {
      seriesId: id,
      occurrenceDate: day,
      options,
    });
    if (item.deletedAt !== null) throw new NotFoundError("The occurrence was cancelled");
    return { eventId: item.id, created };
  }

  const subscribedEvents = await databasesStore.getDatabaseByModuleId(client, SUBSCRIBED_EVENTS_MODULE_ID);
  const row = subscribedEvents ? await itemsStore.getItemById(client, subscribedEvents.id, id) : null;
  if (subscribedEvents === null || row === null || row.deletedAt !== null) throw new NotFoundError("Event not found");
  return ensureCompanionEvent(
    client,
    { eventsDatabaseId: events.id, subscribedEventsDatabaseId: subscribedEvents.id },
    row,
    day,
    options,
  );
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * The day an opened row stands for: the occurrence's day, the original day an override row replaces, or `null` for
 * the whole event.
 */
function occurrenceDay(row: ItemRow, day: string | null): string | null {
  return day ?? text(row.properties.recurrenceId)?.slice(0, 10) ?? null;
}

export function subscribedEventKey(calendarId: string | null, uid: string, day: string | null): string {
  return JSON.stringify([calendarId, uid, day]);
}

/** The companion's own fields: the feed row's, on the occurrence's day for an occurrence of a series. */
export function companionFields(row: ItemRow, day: string | null): Record<string, unknown> {
  const read = readSchedule(row.properties);
  const schedule = "invalidKey" in read ? null : read.schedule;
  const fields: Record<string, unknown> = {
    name: text(row.properties.title) ?? "",
    place: text(row.properties.place),
    timeFrom: schedule?.timeFrom ?? null,
    timeTo: schedule?.timeTo ?? null,
  };
  if (schedule === null) return fields;
  const date = day ?? schedule.date;
  fields.date = date;
  fields.endDate = copiedEndDate({ date: schedule.date, endDate: schedule.endDate }, date, undefined) ?? null;
  return fields;
}

/** The tenant is part of the key, so another tenant's page of the same feed event never waits for this one. */
async function lockCompanionKey(client: PoolClient, key: string): Promise<void> {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('eventPage:' || app_tenant_default()::text || ':' || $1::text, 0))",
    [key],
  );
}

async function ensureCompanionEvent(
  client: PoolClient,
  databases: { eventsDatabaseId: string; subscribedEventsDatabaseId: string },
  row: ItemRow,
  day: string | null,
  options: MaterializeEventOccurrenceOptions,
): Promise<EnsureEventPageResult> {
  const calendars = await readSubscribedEventCalendars(client, databases.subscribedEventsDatabaseId, [row.id]);
  const calendar = calendars.get(row.id);
  if (calendar?.calendar_trashed === true) throw new NotFoundError("Event not found");
  // A feed event without a UID is matched by its row, which is the import's identity of it too.
  const key = subscribedEventKey(
    calendar?.calendar_id ?? null,
    text(row.properties.uid) ?? row.id,
    occurrenceDay(row, day),
  );
  await lockCompanionKey(client, key);
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items
      WHERE database_id = $1 AND deleted_at IS NULL AND properties->>'${SUBSCRIBED_EVENT_KEY_PROPERTY_KEY}' = $2
      ORDER BY created_at, id
      LIMIT 1`,
    [databases.eventsDatabaseId, key],
  );
  const existing = rows[0];
  if (existing !== undefined) return { eventId: existing.id, created: false };
  const created = await createItemWithClient(
    client,
    {
      databaseId: databases.eventsDatabaseId,
      properties: { ...withoutNulls(companionFields(row, day)), [SUBSCRIBED_EVENT_KEY_PROPERTY_KEY]: key },
    },
    { ...options, allowedSystemKeys: [SUBSCRIBED_EVENT_KEY_PROPERTY_KEY], systemOwnerProcess: CALENDAR_MODULE_ID },
  );
  return { eventId: created.id, created: true };
}

function withoutNulls(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null));
}

/**
 * After the feed import changed `row`: its live companions take the row's new fields. A companion of one occurrence
 * keeps its day. Run in the import's transaction; written as the system, which the push hooks never send.
 */
export async function refreshCompanionEvents(
  client: PoolClient,
  row: ItemRow,
  calendarId: string | null,
): Promise<void> {
  const events = await databasesStore.getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (!events) return;
  const uid = text(row.properties.uid) ?? row.id;
  // The JSON array without its last element and bracket: every key of this calendar and UID starts with it.
  const prefix = subscribedEventKey(calendarId, uid, null).slice(0, -"null]".length);
  const { rows } = await client.query<{ id: string; key: string }>(
    `SELECT id, properties->>'${SUBSCRIBED_EVENT_KEY_PROPERTY_KEY}' AS key FROM items
      WHERE database_id = $1 AND deleted_at IS NULL
        AND starts_with(properties->>'${SUBSCRIBED_EVENT_KEY_PROPERTY_KEY}', $2)
      ORDER BY id
      FOR UPDATE`,
    [events.id, prefix],
  );
  const shared = await listSharedCompanionsByPrefix(client, prefix);
  if (rows.length === 0 && shared.length === 0) return;
  const isOverride = text(row.properties.recurrenceId) !== null;
  const overridden = isOverride ? new Set<string>() : await overriddenDays(client, row);
  // A series row refreshes the companions of its occurrences that no override replaces; an override row only the one
  // of the day it replaces.
  const isOfRow = (day: string | null): boolean =>
    isOverride
      ? day === occurrenceDay(row, null)
      : day === null || (text(row.properties.recurrenceRule) !== null && !overridden.has(day));
  for (const companion of shared) {
    const day = companionDay(companion.key);
    if (!isOfRow(day)) continue;
    await enqueueSharedCompanionRefresh(client, companion, companionFields(row, isOverride ? null : day));
  }
  for (const companion of rows) {
    const day = companionDay(companion.key);
    if (!isOfRow(day)) continue;
    const current = await itemsStore.getItemById(client, events.id, companion.id);
    if (current === null) continue;
    const fields = companionFields(row, isOverride ? null : day);
    const patch = Object.fromEntries(
      Object.entries(fields).filter(([field, value]) => (current.properties[field] ?? null) !== value),
    );
    if (Object.keys(patch).length === 0) continue;
    await updateItemWithClient(client, { databaseId: events.id, itemId: companion.id, propertiesPatch: patch });
  }
}

/** The original days of the live override rows of `series`' UID in its database. */
async function overriddenDays(client: PoolClient, series: ItemRow): Promise<Set<string>> {
  const uid = text(series.properties.uid);
  if (uid === null) return new Set();
  const { rows } = await client.query<{ day: string }>(
    `SELECT left(properties->>'recurrenceId', 10) AS day FROM items
      WHERE database_id = $1 AND deleted_at IS NULL AND properties->>'uid' = $2
        AND coalesce(properties->>'recurrenceId', '') <> ''`,
    [series.databaseId, uid],
  );
  return new Set(rows.map((override) => override.day));
}

const companionKeySchema = z.tuple([z.string().nullable(), z.string(), z.string().nullable()]);

/** The day of a stored key; a key this module did not write names none. */
function companionDay(key: string): string | null {
  let value: unknown;
  try {
    value = JSON.parse(key);
  } catch {
    return null;
  }
  const parsed = companionKeySchema.safeParse(value);
  return parsed.success ? parsed.data[2] : null;
}
