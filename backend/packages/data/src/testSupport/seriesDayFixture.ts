import type { Pool, PoolClient } from "pg";
import { createInvitation } from "../calendar/__tests__/invitationFixtures.js";
import { CALENDAR_MODULE_ID } from "../calendar/calendarModuleId.js";
import { materializeEventOccurrence } from "../calendar/materializeEventOccurrence.js";
import { recordEventPushIntent, recordEventPushOutcome } from "../calendar/sync/calendarSyncStore.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createItemWithClient, updateItemWithClient } from "../chokePoint/itemWrites.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { createRelationWithClient, deleteRelationWithClient } from "../chokePoint/relationOps.js";
import { getRelationDefinitionByPropertyId, listRelationsForItems } from "../chokePoint/relationsStore.js";
import { CALENDAR_SYNC_WRITER } from "../chokePoint/writerKind.js";
import { withTransaction } from "../db/pool.js";
import { CALENDARS_MODULE_ID } from "../seed/calendarsKeys.js";
import { INVITATIONS_MODULE_ID } from "../seed/invitationsKeys.js";
import { EVENTS_MODULE_ID, TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { writePageTextBlocks } from "./pageFixtures.js";

const USER_WRITER = { writerKind: "user" } as const;

/** Stores the item of one day of a series, as opening the day's page does. Every function here runs in the tenant's scope. */
export async function openSeriesDay(pool: Pool, seriesId: string, day: string, userId: string): Promise<string> {
  const { item, created } = await withTransaction(pool, (client) =>
    materializeEventOccurrence(client, {
      seriesId,
      occurrenceDate: day,
      options: { writer: { writerKind: "user" }, actingUserId: userId },
    }),
  );
  if (!created) throw new Error(`The series had an item for ${day}`);
  return item.id;
}

/** Changes the day's item as the calendar sync does, which records no push, so the change alone is what differs. */
export async function changeSeriesDay(pool: Pool, itemId: string, patch: Record<string, unknown>): Promise<void> {
  await withTransaction(pool, async (client) => {
    await updateItemWithClient(
      client,
      { databaseId: await databaseIdOf(client, EVENTS_MODULE_ID), itemId, propertiesPatch: patch },
      { writer: CALENDAR_SYNC_WRITER, allowedSystemKeys: ["timeZone", "occurrenceDate"] },
    );
  });
}

async function databaseIdOf(client: PoolClient, moduleId: string): Promise<string> {
  const database = await getDatabaseByModuleId(client, moduleId);
  if (database === null) throw new Error(`no ${moduleId} database`);
  return database.id;
}

async function propertyIdOf(client: PoolClient, databaseId: string, key: string): Promise<string> {
  const property = await getPropertyByKey(client, databaseId, key);
  if (property === null) throw new Error(`no ${key} property`);
  return property.id;
}

const withPush =
  (status: "pending" | "sent" | "conflict" | "failed") =>
  (pool: Pool, itemId: string): Promise<void> =>
    withTransaction(pool, async (client) => {
      const revision = await recordEventPushIntent(client, itemId, "create");
      if (status !== "pending") await recordEventPushOutcome(client, itemId, revision, { status, errorCode: null });
    });

const linkTask = (pool: Pool, itemId: string): Promise<void> =>
  withTransaction(pool, async (client) => {
    const relationPropertyId = await propertyIdOf(client, await databaseIdOf(client, EVENTS_MODULE_ID), "actionItems");
    const tasks = await databaseIdOf(client, TASKS_MODULE_ID);
    const task = await createItemWithClient(client, { databaseId: tasks, properties: { name: "Follow up" } });
    await createRelationWithClient(client, { relationPropertyId, callerItemId: itemId, targetItemId: task.id });
  });

const invite = async (pool: Pool, itemId: string): Promise<void> => {
  const invitation = await createInvitation(pool, { uid: "day@provider.example" }, null);
  await withTransaction(pool, async (client) => {
    const invitations = await databaseIdOf(client, INVITATIONS_MODULE_ID);
    await createRelationWithClient(
      client,
      {
        relationPropertyId: await propertyIdOf(client, invitations, "event"),
        callerItemId: invitation,
        targetItemId: itemId,
      },
      { ownerProcess: CALENDAR_MODULE_ID },
    );
  });
};

/** Moves the day's item to a calendar of the member's own, as they do in the app; it records no push. */
export const moveDayToOwnCalendar = (pool: Pool, itemId: string): Promise<void> =>
  withTransaction(pool, async (client) => {
    const calendars = await databaseIdOf(client, CALENDARS_MODULE_ID);
    const relationPropertyId = await propertyIdOf(client, await databaseIdOf(client, EVENTS_MODULE_ID), "calendar");
    const definition = await getRelationDefinitionByPropertyId(client, relationPropertyId);
    if (definition === null) throw new Error("no calendar relation");
    const own = await createItemWithClient(
      client,
      { databaseId: calendars, properties: { name: "Home" } },
      { writer: USER_WRITER },
    );
    const edge = { relationPropertyId, callerItemId: itemId };
    for (const { itemA, itemB } of await listRelationsForItems(client, definition.id, [itemId])) {
      const targetItemId = itemA === itemId ? itemB : itemA;
      await deleteRelationWithClient(client, { ...edge, targetItemId }, undefined, USER_WRITER);
    }
    await createRelationWithClient(client, { ...edge, targetItemId: own.id }, undefined, USER_WRITER);
  });

/** One changed field each, for a day of a series in Europe/Prague that has none of the optional ones. */
export const OWN_DAY_CHANGES: ReadonlyArray<Record<string, unknown>> = [
  { name: "Renamed" },
  { type: "standup" },
  { place: "Room 4" },
  { url: "https://example.test/day" },
  { description: "Bring the slides" },
  { timeFrom: "08:45" },
  { timeTo: "09:45" },
  { timeZone: "America/New_York" },
  { alertMinutes: 5 },
  { travelMinutes: 20 },
  { endDate: "2026-12-17" },
  { date: "2026-12-17" },
  { occurrenceDate: null },
];

/**
 * What becomes of a series one of whose days was opened and is in this state: the reason the attach and the pairing refuse
 * it for, `null` when the day goes with the series.
 */
export const SERIES_DAY_STATES: ReadonlyArray<{
  what: string;
  make: (pool: Pool, itemId: string) => Promise<void>;
  attach: "notAccountCalendar" | "invitation" | "linkedContent" | null;
  pairing: "notPairable" | "linkedContent" | null;
}> = [
  { what: "a push that waits", make: withPush("pending"), attach: "notAccountCalendar", pairing: "notPairable" },
  { what: "a push in conflict", make: withPush("conflict"), attach: "notAccountCalendar", pairing: "notPairable" },
  { what: "a push that failed", make: withPush("failed"), attach: "notAccountCalendar", pairing: "notPairable" },
  { what: "a push that was sent", make: withPush("sent"), attach: null, pairing: null },
  {
    what: "a place in another calendar",
    make: moveDayToOwnCalendar,
    attach: "notAccountCalendar",
    pairing: "notPairable",
  },
  { what: "an invitation", make: invite, attach: "invitation", pairing: null },
  { what: "a task", make: linkTask, attach: "linkedContent", pairing: "linkedContent" },
  {
    what: "text on its page",
    make: (pool, itemId) => writePageTextBlocks(pool, itemId, ["Ask about the budget"]),
    attach: "linkedContent",
    pairing: "linkedContent",
  },
  {
    what: "a change of its own and a task",
    make: async (pool, itemId) => {
      await changeSeriesDay(pool, itemId, { travelMinutes: 20 });
      await linkTask(pool, itemId);
    },
    attach: "notAccountCalendar",
    pairing: "notPairable",
  },
];
