// The items of a bound series' days in the space: how the sync reads and locks them and gives a day back.
import { REMOTE_EVENT_FIELD_KEYS } from "./remoteEventPatch.js";
import { CLEARED_BY_EXCEPTION_KEYS } from "./boundEventPatch.js";
import type { PoolClient } from "pg";
import { runItemUpdatePreLockHooks } from "../../chokePoint/hooks.js";
import { getItemById, lockItemById } from "../../chokePoint/itemsStore.js";
import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import type { DatabaseRow, ItemRow } from "../../types.js";
import { type SpaceEventBinding } from "../calendarBindingStore.js";
import {
  exceptionDatesWithout,
  listedStartOf,
  regularDayOf,
  regularStartOf,
  writeExceptionDates,
} from "../cancelledOccurrences.js";
import { EVENT_RECURRENCE_END_PROPERTY_KEY, EVENT_RECURRENCE_PROPERTY_KEY } from "../eventRecurrenceRule.js";
import { isDayGone } from "../occurrenceReset.js";
import {
  EVENT_CANCELLED_PROPERTY_KEY,
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
  readExceptionDates,
  type LocalStart,
} from "../syncedEventFields.js";
import {
  getUnsentBoundEventPush,
  listUnsettledRestores,
  type UnsentBoundEventPush,
  listPersonFields,
} from "./boundEventPushStore.js";
import { type ChosenFields, type DayInSpace } from "./boundEventDay.js";
import { seriesItemIds, trashedOccurrenceIds } from "./boundEventOccurrences.js";
import { dropHeld } from "./boundEventPatch.js";

/** Every key a sync's write of a stored Event may name, for the hooks that lock by the keys of a patch. */
const ANY_CONTENT_PATCH: Readonly<Record<string, unknown>> = Object.fromEntries(
  [
    ...REMOTE_EVENT_FIELD_KEYS,
    ...CLEARED_BY_EXCEPTION_KEYS,
    EVENT_RECURRENCE_PROPERTY_KEY,
    EVENT_RECURRENCE_END_PROPERTY_KEY,
  ].map((key) => [key, null]),
);

/**
 * `patch`, a write of the source's series, without the entries it adds for days that came back in the space: the regular
 * one of a day the source's calendar has an exception of (`exceptionDays`), and that of the start of an occurrence item
 * whose restore under this source waits for its push or was refused. The exclusion read then is that of the sent trash.
 */
export async function withoutReturnedDays(
  client: PoolClient,
  eventsDatabaseId: string,
  series: ItemRow,
  patch: Record<string, unknown>,
  { sourceBindingId, exceptionDays }: { sourceBindingId: string; exceptionDays: ReadonlySet<string> | undefined },
): Promise<Record<string, unknown>> {
  const next = readExceptionDates(patch[EVENT_EXCEPTION_DATES_PROPERTY_KEY]);
  const held = readExceptionDates(series.properties[EVENT_EXCEPTION_DATES_PROPERTY_KEY]) ?? [];
  const added = (next ?? []).filter((entry) => !held.includes(entry));
  if (next === null || added.length === 0) return patch;
  const written = { ...series.properties, ...patch };
  const restored = await listUnsettledRestores(
    client,
    await seriesItemIds(client, eventsDatabaseId, series.id),
    sourceBindingId,
  );
  const blocked = [...(exceptionDays ?? [])].map((day) => regularStartOf(written, day));
  for (const id of restored) {
    const item = await getItemById(client, eventsDatabaseId, id);
    const start = item === null ? null : listedStartOf(item.properties, written);
    if (start !== null) blocked.push(start);
  }
  let kept: LocalStart[] | null = added;
  for (const start of blocked) {
    kept = exceptionDatesWithout({ ...written, [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: kept }, start);
  }
  const list = next.filter((entry) => held.includes(entry) || (kept ?? []).includes(entry));
  const result: Record<string, unknown> = {
    ...patch,
    [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: list.length === 0 ? null : list,
  };
  dropHeld(result, series.properties);
  return result;
}

/**
 * The provider's exception left the item of a day live: the regular entry of that day leaves the series' list, in the
 * caller's transaction, which holds the series' row.
 */
export async function giveDayBack(
  client: PoolClient,
  eventsDatabaseId: string,
  masterEventId: string,
  itemId: string,
): Promise<void> {
  if (itemId === masterEventId) return;
  const item = await liveItem(client, eventsDatabaseId, itemId);
  const series = await liveItem(client, eventsDatabaseId, masterEventId);
  const day = item === null || series === null ? null : regularDayOf(item.properties, series.properties);
  if (series === null || day === null || item?.properties[EVENT_CANCELLED_PROPERTY_KEY] === true) return;
  const start = regularStartOf(series.properties, day);
  await writeExceptionDates(client, series, exceptionDatesWithout(series.properties, start));
}

export async function liveItem(client: PoolClient, eventsDatabaseId: string, itemId: string): Promise<ItemRow | null> {
  const item = await getItemById(client, eventsDatabaseId, itemId);
  return item === null || item.deletedAt !== null ? null : item;
}

/**
 * The live Event as it is while the caller's transaction holds its row; `null` when it is gone or trashed. The locks an
 * update of it takes before the row come first, so the write that may follow keeps their order.
 */
export async function lockLiveItem(client: PoolClient, events: DatabaseRow, itemId: string): Promise<ItemRow | null> {
  await runItemUpdatePreLockHooks(EVENTS_MODULE_ID, { client, database: events, itemId, patch: ANY_CONTENT_PATCH });
  const item = await lockItemById(client, events.id, itemId);
  return item === null || item.deletedAt !== null ? null : item;
}

/**
 * The change of the Event that waits for its push to `source`, the Event's active source of truth, or an `update` of it
 * whose push ended without reaching the calendar (`isEnded`); the caller holds the Event's row. A change made under an
 * earlier source reaches no calendar any more, so it keeps nothing out.
 */
export async function pendingPushTo(
  client: PoolClient,
  source: SpaceEventBinding | null,
  itemId: string,
): Promise<UnsentBoundEventPush | null> {
  const pending = source === null ? null : await getUnsentBoundEventPush(client, itemId);
  return pending?.sourceBindingId === source?.id ? pending : null;
}

/** Whether the space gave up the day of the series, which has no live item: the series leaves it out, or it is trashed. */
export async function isDayGivenUp(client: PoolClient, series: ItemRow, day: string): Promise<boolean> {
  if (await isDayGone(client, series.properties, day)) return true;
  return (await trashedOccurrenceIds(client, series.databaseId, series.id, { day, byStart: true })).length > 0;
}

/**
 * The item of a day, live or in the trash, as a version of the member's is compared with it: with its series and what a
 * person wrote last. `null` when there is no item.
 */
export async function dayWithChoices(
  client: PoolClient,
  eventsDatabaseId: string,
  itemId: string,
  { series, privateDetails }: { series: ItemRow; privateDetails: boolean },
): Promise<(DayInSpace & { chosen: ChosenFields }) | null> {
  const item = await getItemById(client, eventsDatabaseId, itemId);
  if (item === null) return null;
  const chosen = await listPersonFields(client, itemId);
  return { item: item.properties, series: series.properties, privateDetails, chosen };
}
