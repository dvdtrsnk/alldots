// Keeps an Event series' occurrence items that no provider holds following the series: a field the series changes is
// changed on every such live occurrence item that still had the series' old value, in the series write's
// transaction. The times are taken as the series stores them: both are in one zone, and when the provider moves the
// series to another zone the two times and the zone are taken together or not at all. A field an occurrence changed
// itself keeps its value. An occurrence a provider holds is the provider's to change, through the calendar sync: in a
// personal tenant an override with a remote state; in a space, whose series follows a member's calendar, an item that
// names its original start and no `occurrenceDate`, as the member's remote state is not the space's to read.
//
// A member's change of their own alert or travel time on a space series is followed the same way by the same member's
// values on its stored occurrences.
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { currentTenantScope } from "@alldots/shared";
import type {
  ItemDeletePreLockHook,
  ItemUpdateHook,
  ItemUpdatePreLockHook,
  PersonalValueWriteHook,
} from "../chokePoint/hooks.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { setPersonalValuesWithClient } from "../chokePoint/personalValueOps.js";
import * as propertiesStore from "../chokePoint/propertiesStore.js";
import { listMemberValues } from "../personalValues/memberPropertyValuesStore.js";
import { isSpaceTenant, personalDefault } from "../personalValues/personalContext.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import type { DatabaseRow, ItemRow } from "../types.js";
import { getEventSource } from "./calendarBindingStore.js";
import { copiedEndDate, EVENT_PROPERTY_KEYS } from "./duplicateCalendarItem.js";
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY, EVENT_SERIES_ID_PROPERTY_KEY } from "./eventOccurrenceId.js";
import { readEventSeries, readSyncedEventSeries } from "./eventSeries.js";
import { EVENT_RECURRENCE_ID_PROPERTY_KEY, EVENT_TIME_ZONE_PROPERTY_KEY } from "./syncedEventKeys.js";
import { withTimesInEventZone } from "./zonedEventEdit.js";
import { plainFieldsOf } from "./sync/boundEventDay.js";
import { DAY_FIELDS, keysOf, type DayField } from "./sync/boundEventDayFields.js";
import { addPersonFields, listPersonFields, removePersonFields } from "./sync/boundEventPushStore.js";

/** The fields an occurrence copies from its series and keeps as they are on any day. */
const FOLLOWED_KEYS = [...EVENT_PROPERTY_KEYS, "timeFrom", "timeTo"] as const;

/** What says when an occurrence is on its day; followed as one when the series' zone changes. */
const ZONED_TIME_KEYS = ["timeFrom", "timeTo", EVENT_TIME_ZONE_PROPERTY_KEY] as const;

/** The member's own values of a series that their stored occurrences follow. */
const FOLLOWED_PERSONAL_KEYS = ["alertMinutes", "travelMinutes"] as const;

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

/** Whether the provider holds the occurrence of a series that follows a member's calendar. */
function isProviderException(occurrence: Record<string, unknown>): boolean {
  return (
    typeof occurrence[EVENT_RECURRENCE_ID_PROPERTY_KEY] === "string" &&
    typeof occurrence[EVENT_OCCURRENCE_DATE_PROPERTY_KEY] !== "string"
  );
}

function sameValue(a: Record<string, unknown>, b: Record<string, unknown>, key: string): boolean {
  return isDeepStrictEqual(a[key] ?? null, b[key] ?? null);
}

/** What `occurrence` changes to follow its series from `before` to `after`; empty when it keeps everything. */
function followPatch(
  occurrence: Record<string, unknown>,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const zoneMoves = !sameValue(before, after, EVENT_TIME_ZONE_PROPERTY_KEY);
  const keepsOwnTimes = zoneMoves && !ZONED_TIME_KEYS.every((key) => sameValue(occurrence, before, key));
  for (const key of [...FOLLOWED_KEYS, EVENT_TIME_ZONE_PROPERTY_KEY]) {
    if (keepsOwnTimes && ZONED_TIME_KEYS.some((zoned) => zoned === key)) continue;
    if (!sameValue(before, after, key) && sameValue(occurrence, before, key)) patch[key] = after[key] ?? null;
  }
  if (keepsOwnTimes) return patch;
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
  const triggers = [...FOLLOWED_KEYS, EVENT_TIME_ZONE_PROPERTY_KEY, "endDate"];
  if (!triggers.some((key) => Object.hasOwn(propertiesPatch, key))) return;
  const scope = currentTenantScope();
  const bound = scope?.kind === "tenant" && (await getEventSource(client, scope.tenantId, item.id)) !== null;
  for (const occurrenceId of await lockFollowingOccurrences(client, database.id, item.id)) {
    const occurrence = await itemsStore.getItemById(client, database.id, occurrenceId);
    if (occurrence === null || (bound && isProviderException(occurrence.properties))) continue;
    const patch = followPatch(occurrence.properties, before, item.properties);
    if (Object.keys(patch).length === 0) continue;
    const chosen = (await isSpaceTenant(client)) ? await listPersonFields(client, occurrenceId) : null;
    await withTimesInEventZone(() =>
      updateItemWithClient(
        client,
        { databaseId: database.id, itemId: occurrenceId, propertiesPatch: patch },
        { writer, allowedSystemKeys: [EVENT_TIME_ZONE_PROPERTY_KEY] },
      ),
    );
    if (chosen !== null) await forgetFollowedFields(client, database.id, item, occurrenceId, { patch, chosen });
  }
};

/**
 * What the write of its series gave the occurrence is nothing a person wrote there, also when it is only a part of a field,
 * such as the end of a time whose start is the occurrence's own. A field of `chosen`, which a person wrote before, stays
 * theirs while it is not the series' as a whole, also when a sync wrote the series.
 */
async function forgetFollowedFields(
  client: PoolClient,
  databaseId: string,
  series: ItemRow,
  occurrenceId: string,
  { patch, chosen }: { patch: Record<string, unknown>; chosen: ReadonlySet<DayField> },
): Promise<void> {
  const occurrence = await itemsStore.getItemById(client, databaseId, occurrenceId);
  if (occurrence === null) return;
  const day = { item: occurrence.properties, series: series.properties, privateDetails: false };
  const plain = plainFieldsOf(day);
  const isFollowed = (field: DayField): boolean =>
    keysOf(field).some((key) => Object.hasOwn(patch, key)) && (plain.includes(field) || !chosen.has(field));
  const followed = DAY_FIELDS.filter(isFollowed);
  if (followed.length > 0) await removePersonFields(client, occurrenceId, followed);
  const kept = [...chosen].filter((field) => !isFollowed(field));
  if (kept.length > 0) await addPersonFields(client, occurrenceId, kept);
}

/**
 * The write holds the series row `FOR SHARE`, so an occurrence that is being stored is waited for and one stored later
 * copies the new value. An exception the provider holds is included: the values are the member's own.
 */
export const seriesOccurrenceFollowPersonalWriteHook: PersonalValueWriteHook = async ({
  client,
  database,
  item,
  userId,
  writer,
  values,
  previous,
}) => {
  if (!isEventsDatabase(database) || !isSeries(item.properties)) return;
  const changed = FOLLOWED_PERSONAL_KEYS.filter(
    (key) => Object.hasOwn(values, key) && !sameValue(values, previous, key),
  );
  if (changed.length === 0) return;
  const properties = (await propertiesStore.listPropertiesByDatabase(client, database.id)).filter((property) =>
    changed.some((key) => key === property.key),
  );
  // The member's own write on an occurrence holds its row `FOR SHARE`, so a value it is setting is waited for.
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items
      WHERE database_id = $1 AND deleted_at IS NULL AND properties->>'seriesId' = $2
      ORDER BY id
      FOR NO KEY UPDATE`,
    [database.id, item.id],
  );
  const own = await listMemberValues(
    client,
    userId,
    rows.map((row) => row.id),
    properties.map((property) => property.id),
  );
  for (const { id: itemId } of rows) {
    const followed: Record<string, unknown> = {};
    for (const property of properties) {
      const row = own.find((entry) => entry.itemId === itemId && entry.propertyId === property.id);
      const current = row === undefined ? (personalDefault(property)?.value ?? null) : row.value;
      if (isDeepStrictEqual(current, previous[property.key] ?? null)) followed[property.key] = values[property.key];
    }
    if (Object.keys(followed).length === 0) continue;
    await setPersonalValuesWithClient(client, { itemId, values: followed }, { writer, actingUserId: userId });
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
