import { AsyncResource } from "node:async_hooks";
import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { createMaterializeEventOccurrenceRouteHandler } from "../calendar/eventOccurrenceRouteHandlers.js";
import type { CalendarSyncAdapterRegistry } from "../calendar/sync/adapter.js";
import { createCalDavAdapter } from "../calendar/sync/adapters/caldav/caldavAdapter.js";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { allowLoopbackOutboundForTests } from "../net/outboundAddressPolicy.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { syncAccountCalendars } from "./accountCalendarFixture.js";
import { boundEventWorlds, type BoundWorld } from "./boundEventWorld.js";
import { FakeCalDavServer } from "./fakeCalDavServer.js";

// A weekly series in one resource of the in-process CalDAV server, and a member whose personal or bound series follows
// it. The jobs run with the production adapter; every write goes through the choke point as a user's.

const LOGIN = { username: "me@example.test", password: "s3cret" };
const USER = { writerKind: "user" } as const;

export const CALDAV_SERIES_ID = "weekly-uid";

/** Wednesdays from 2 December 2026, 9:00-9:30 in Prague. */
export const WEEKLY = [
  "SUMMARY:Weekly",
  "DTSTART;TZID=Europe/Prague:20261202T090000",
  "DTEND;TZID=Europe/Prague:20261202T093000",
  "RRULE:FREQ=WEEKLY;BYDAY=WE",
  "LOCATION:Room A",
];

/** The VEVENT of the series' occurrence of `day`, from 15:00 to 15:30, as a calendar app writes a moved day. */
export const movedDay = (day: string, ...lines: string[]): string[] => {
  const compact = day.replaceAll("-", "");
  return [
    "SUMMARY:Weekly",
    `RECURRENCE-ID;TZID=Europe/Prague:${compact}T090000`,
    `DTSTART;TZID=Europe/Prague:${compact}T150000`,
    `DTEND;TZID=Europe/Prague:${compact}T153000`,
    "LOCATION:Room A",
    ...lines,
  ];
};

/** A resource with these VEVENTs of the UID. */
export const calendarResource = (uid: string, ...vevents: readonly (readonly string[])[]): string =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Example//Calendar//EN",
    ...vevents.flatMap((lines) => ["BEGIN:VEVENT", `UID:${uid}`, "DTSTAMP:20261101T080000Z", ...lines, "END:VEVENT"]),
    "END:VCALENDAR",
    "",
  ].join("\r\n");

/** The lines of a VEVENT with one of these properties. */
export const linesOf = (vevent: readonly string[] | undefined, ...names: string[]): string[] =>
  (vevent ?? []).filter((line) => names.some((name) => line.startsWith(`${name}:`) || line.startsWith(`${name};`)));

/** The VEVENTs of a resource, as unfolded lines. */
export const veventsOf = (text: string): string[][] =>
  [...text.replace(/\r\n[ \t]/g, "").matchAll(/BEGIN:VEVENT\r\n(.*?)END:VEVENT/gs)].map(([, body = ""]) =>
    body.trimEnd().split("\r\n"),
  );

/** A CalDAV server whose calendar `work` holds the series, and the adapters that reach it. */
export async function startCalDavSeries(
  options: { vevents?: readonly string[][]; syncToken?: boolean; etags?: boolean; file?: string } = {},
) {
  const file = options.file ?? "weekly.ics";
  const server = new FakeCalDavServer(LOGIN);
  if (options.syncToken === false) server.behaveLikePurelymail();
  server.etagsSupported = options.etags !== false;
  const restorePolicy = allowLoopbackOutboundForTests();
  await server.start();
  server.addCalendar("work", { displayName: "Work", color: null, privileges: ["all"], components: ["VEVENT"] });
  /** The provider's change of the resource: the series first, then its overrides. */
  const put = (...vevents: readonly string[][]) =>
    server.putResource("work", file, calendarResource(CALDAV_SERIES_ID, ...vevents));
  put(...(options.vevents ?? [WEEKLY]));
  const stored = () => {
    const resource = server.resource("work", file);
    if (resource === undefined) throw new Error("The server lost the series");
    return resource;
  };
  /** The VEVENTs the server holds, the series first. */
  const vevents = () => veventsOf(stored().text);
  let afterNextRead: (() => Promise<unknown>) | null = null;
  let afterNextFetch: (() => Promise<unknown>) | null = null;
  const adapters: CalendarSyncAdapterRegistry = {
    imap: (account) => {
      const adapter = createCalDavAdapter({
        ...account,
        serverSettings: { username: LOGIN.username, caldavUrl: `${server.origin}/.well-known/caldav` },
      });
      return {
        ...adapter,
        getEvent: async (...args) => {
          const event = await adapter.getEvent(...args);
          const act = afterNextRead;
          afterNextRead = null;
          await act?.();
          return event;
        },
        fetchChanges: async (...args) => {
          const changes = await adapter.fetchChanges(...args);
          const act = afterNextFetch;
          afterNextFetch = null;
          await act?.();
          return changes;
        },
      };
    },
  };
  return {
    server,
    adapters,
    put,
    vevents,
    etag: () => stored().etag,
    /** The next pass fetches in full, and the server lists the resource there but leaves its content out from now on. */
    leaveOut: (): void => {
      server.expireSyncTokens("work");
      server.unansweredResources.add(file);
    },
    /** Runs `act` once, after the next read of one Event was answered and before the reader goes on. */
    afterNextRead: (act: () => Promise<unknown>): void => {
      afterNextRead = act;
    },
    /** Runs `act` once, outside the pass's tenant, after the next fetch was answered and before the pass stores it. */
    afterNextFetch: (act: () => Promise<unknown>): void => {
      afterNextFetch = AsyncResource.bind(act);
    },
    /** The override of the occurrence of `day`. */
    day: (day: string): string[] | undefined =>
      vevents().find((vevent) =>
        linesOf(vevent, "RECURRENCE-ID").some((line) => line.includes(day.replaceAll("-", ""))),
      ),
    close: async (): Promise<void> => {
      restorePolicy();
      await server.close();
    },
  };
}

/** Where the series lives: attached to a space, whose other editor changes it, or in its owner's own calendar. */
export type SeriesPlace = "space" | "personal";

const idRow = z.object({ id: z.uuid() });
const stateRow = z.object({ etag: z.string().nullable(), base_snapshot: z.record(z.string(), z.unknown()) });
const notificationRow = z.object({ source_id: z.string() });

/** The CalDAV series of `startCalDavSeries` synced by a member, and what is done to it here. */
export async function syncedCalDavSeries(
  admin: Pool,
  pool: Pool,
  place: SeriesPlace,
  options: Parameters<typeof startCalDavSeries>[0] = {},
) {
  const provider = await startCalDavSeries(options);
  try {
    return await syncSeries(admin, pool, place, provider);
  } catch (error) {
    await provider.close();
    throw error;
  }
}

async function syncSeries(
  admin: Pool,
  pool: Pool,
  place: SeriesPlace,
  provider: Awaited<ReturnType<typeof startCalDavSeries>>,
) {
  const worlds = boundEventWorlds(admin, pool);
  const bound: BoundWorld = await worlds.newWorld();
  const { a: member, b: editor } = bound;
  const { adapters } = provider;
  const accountId = await syncAccountCalendars(pool, member.tenantId, member.userId, { registry: () => adapters });
  const { rows } = await admin.query(
    "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
    [member.tenantId, CALDAV_SERIES_ID],
  );
  const personalId = idRow.parse(rows[0]).id;
  const isSpace = place === "space";
  if (isSpace) await worlds.writeThrough(bound, member, true);
  const seriesId = isSpace ? await worlds.attach(bound, member, personalId) : personalId;
  const database = await worlds.inTenant(member.tenantId, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID));
  if (database === null) throw new Error("The member has no Events database");
  const chokePoint = createChokePoint(pool);
  const asMember = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(member.tenantId, fn);
  return {
    ...provider,
    accountId,
    seriesId,
    worlds,
    bound,
    edit: (id: string, patch: Record<string, unknown>) =>
      isSpace
        ? worlds.edit(bound, editor, id, patch)
        : asMember(() =>
            chokePoint.updateItem(
              { databaseId: database.id, itemId: id, propertiesPatch: patch },
              member.userId,
              member.userId,
              USER,
            ),
          ),
    trash: (id: string) =>
      isSpace
        ? worlds.trash(bound, editor, id)
        : asMember(() => chokePoint.softDeleteItem(database.id, id, member.userId, USER)),
    restore: (id: string) =>
      isSpace
        ? worlds.restore(bound, editor, id)
        : asMember(() => chokePoint.restoreItem(database.id, id, member.userId, USER)),
    /** The item of the occurrence of `date`, as opening its page makes it. */
    open: async (date: string): Promise<string> => {
      if (isSpace) return (await worlds.openOccurrence(bound, editor, seriesId, date)).item.id;
      const opened = await asMember(() =>
        createMaterializeEventOccurrenceRouteHandler(pool)({
          params: { seriesId, date },
          identity: { user: { id: member.userId } },
        }),
      );
      return opened.item.id;
    },
    push: (eventItemId: string) =>
      isSpace
        ? runInTenant(bound.space, () => handleCalendarBoundEventPushTask(pool, { eventItemId }, { adapters }))
        : asMember(() => handleCalendarEventPushTask(pool, { eventItemId }, { adapters })),
    pass: (batches: { batchEvents?: number } = {}) =>
      asMember(() => handleCalendarAccountSyncTask(pool, { accountItemId: accountId }, { adapters, ...batches })),
    properties: async (id: string) => (await worlds.stored(id)).properties,
    /**
     * What the member's tenant stores of the provider's version of the Event. A new day that no run has settled names its
     * series, whose own state comes first here.
     */
    state: async (id: string) => {
      const { rows: states } = await admin.query(
        isSpace
          ? `SELECT etag, base_snapshot FROM bound_event_remote_state WHERE tenant_id = $1 AND space_event_id = $2
              ORDER BY remote_id LIKE '[%'`
          : "SELECT etag, base_snapshot FROM event_remote_state WHERE tenant_id = $1 AND event_item_id = $2",
        [member.tenantId, id],
      );
      return stateRow.parse(states[0]);
    },
    /** The notifications of a change that was lost, of the member and the editor. */
    told: async () => {
      const { rows: notifications } = await admin.query(
        "SELECT source_id FROM notifications WHERE tenant_id = ANY($1) AND kind = 'calendar_change_overwritten'",
        [[member.tenantId, editor.tenantId]],
      );
      return z.array(notificationRow).parse(notifications).length;
    },
  };
}
