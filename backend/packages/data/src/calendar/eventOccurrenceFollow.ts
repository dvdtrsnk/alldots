// Keeps an Event series' occurrence items that no provider has following the series: a field the series changes is
// changed on every such live occurrence item that still had the series' old value, in the series write's
// transaction. The times are taken as the series stores them: both are in one zone. A field an occurrence changed itself
// keeps its value. An occurrence a provider has (an override with a
// remote state) is the provider's to change, through the calendar sync.
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import type { ItemDeletePreLockHook, ItemUpdateHook, ItemUpdatePreLockHook } from "../chokePoint/hooks.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import type { DatabaseRow } from "../types.js";
import { copiedEndDate, EVENT_PROPERTY_KEYS } from "./duplicateCalendarItem.js";
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY, EVENT_SERIES_ID_PROPERTY_KEY } from "./eventOccurrenceId.js";
import { readEventSeries, readSyncedEventSeries } from "./eventSeries.js";
import { withTimesInEventZone } from "./zonedEventEdit.js";

/** The fields an occurrence copies from its series and keeps as they are on any day. */
const FOLLOWED_KEYS = [...EVENT_PROPERTY_KEYS, "timeFrom", "timeTo"] as const;

function isEventsDatabase(database: DatabaseRow): boolean {
  return database.system && database.ownerModuleId === EVENTS_MODULE_ID;
}

function isSeries(properties: Record<string, unknown>): boolean {
  if (properties[EVENT_SERIES_ID_PROPERTY_KEY] !== undefined) return false;
  return readEventSeries(properties) !== null || readSyncedEventSeries(properties) !== null;
}

/**
 * The live occurrence items of `seriesId` without a remote state, locked. The series row is locked before them by the
 * update that runs this, the order `seriesOccurrenceUpdatePreLockHook` gives an occurrence's own writes.
 */
async function lockFollowingOccurrences(client: PoolClient, databaseId: string, seriesId: string): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT i.id FROM items i
      WHERE i.database_id = $1 AND i.deleted_at IS NULL AND i.properties->>'${EVENT_SERIES_ID_PROPERTY_KEY}' = $2
        AND NOT EXISTS (SELECT 1 FROM event_remote_state s WHERE s.event_item_id = i.id)
      ORDER BY i.id
      FOR UPDATE`,
    [databaseId, seriesId],
  );
  return rows.map((row) => row.id);
}

/** What `occurrence` changes to follow its series from `before` to `after`; empty when it keeps everything. */
function followPatch(
  occurrence: Record<string, unknown>,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const key of FOLLOWED_KEYS) {
    const old = before[key] ?? null;
    const next = after[key] ?? null;
    if (!isDeepStrictEqual(old, next) && isDeepStrictEqual(occurrence[key] ?? null, old)) patch[key] = next;
  }
  const day = occurrence[EVENT_OCCURRENCE_DATE_PROPERTY_KEY];
  if (typeof day === "string") {
    const oldEnd = copiedEndDate(before, day, undefined) ?? null;
    const nextEnd = copiedEndDate(after, day, undefined) ?? null;
    if (oldEnd !== nextEnd && (occurrence.endDate ?? null) === oldEnd) patch.endDate = nextEnd;
  }
  return patch;
}

export const seriesOccurrenceFollowItemUpdateHook: ItemUpdateHook = async ({
  client,
  database,
  item,
  propertiesPatch,
  previous,
  writer,
}) => {
  if (!isEventsDatabase(database) || previous === undefined || !isSeries(item.properties)) return;
  const before = { ...item.properties, ...previous };
  if (!isDeepStrictEqual(before.date ?? null, item.properties.date ?? null)) {
    // A moved series start moves its rule's days: an occurrence keeps the day it was made for.
    before.date = item.properties.date;
  }
  if (![...FOLLOWED_KEYS, "endDate"].some((key) => Object.hasOwn(propertiesPatch, key))) return;
  for (const occurrenceId of await lockFollowingOccurrences(client, database.id, item.id)) {
    const occurrence = await itemsStore.getItemById(client, database.id, occurrenceId);
    if (occurrence === null) continue;
    const patch = followPatch(occurrence.properties, before, item.properties);
    if (Object.keys(patch).length === 0) continue;
    await withTimesInEventZone(() =>
      updateItemWithClient(
        client,
        { databaseId: database.id, itemId: occurrenceId, propertiesPatch: patch },
        { writer },
      ),
    );
  }
};

/**
 * The series of an occurrence item, read without a lock. Only a series split changes it, holding the old series' row
 * until it commits, so the item is read again once that row is locked and a new series it names is locked too.
 */
async function lockSeriesOf(client: PoolClient, databaseId: string, itemId: string): Promise<void> {
  let locked: string | null = null;
  for (;;) {
    const item = await itemsStore.getItemById(client, databaseId, itemId);
    const seriesId = item?.properties[EVENT_SERIES_ID_PROPERTY_KEY];
    if (typeof seriesId !== "string" || seriesId === locked) return;
    await itemsStore.lockItemById(client, databaseId, seriesId);
    locked = seriesId;
  }
}

/** Lock order: a series' row before its occurrence item's, as a series change that its occurrences follow takes them. */
export const seriesOccurrenceUpdatePreLockHook: ItemUpdatePreLockHook = async ({ client, database, itemId }) => {
  if (isEventsDatabase(database)) await lockSeriesOf(client, database.id, itemId);
};

export const seriesOccurrenceDeletePreLockHook: ItemDeletePreLockHook = async ({ client, database, itemId }) => {
  if (isEventsDatabase(database)) await lockSeriesOf(client, database.id, itemId);
};
