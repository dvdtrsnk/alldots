import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { runAsSystem, runInSpace, runInTenant, type SpaceMemberRole } from "@alldots/shared";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { attachEventToSpace } from "../calendar/calendarBinding.js";
import { createEventBindingsRouteHandler } from "../calendar/calendarBindingRouteHandlers.js";
import { acceptMergeProposal } from "../calendar/eventMergeProposalAccept.js";
import { createEventInCalendar } from "../calendar/defaultCalendarCreateHook.js";
import { createMaterializeEventOccurrenceRouteHandler } from "../calendar/eventOccurrenceRouteHandlers.js";
import { createSplitEventSeriesRouteHandler } from "../calendar/eventSeriesRouteHandlers.js";
import { serveSpaceCalendarFeed } from "../calendar/spaceCalendarFeed.js";
import { createCalendarFeedLinkReplaceRouteHandler } from "../calendar/spaceCalendarFeedLinkRouteHandlers.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import { createCalendarTimelineRouteHandler } from "../calendar/timelineRouteHandler.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { requireAffectedRows, withTransaction } from "../db/pool.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { createSpace } from "../tenancy/createSpace.js";
import { activateMembership, setCalendarWriteThrough } from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { updateSpace } from "../tenancy/updateSpace.js";
import {
  adaptersOf,
  FakeCalendarProvider,
  remoteEvent,
  listHeldCopies,
  runAccountSyncPass,
  runPassesUntilDecided,
  runQueuedBoundEventPushes,
  runQueuedMergeProposalJobs,
  runQueuedPairingJobs,
  syncAccountCalendars,
} from "./accountCalendarFixture.js";
import { createTestTenant } from "./testDb.js";

// Members with synced accounts around one space, for tests of space Events that follow a member's calendar. Everything
// runs through the production attach, sync pass, push job and route handlers; only the provider is a fake.

const USER = { writerKind: "user" } as const;

/** Every person's account has these calendars; `feed` is read-only, as a subscription a provider lists. */
const CALENDARS = ["work", "other", "spare", "feed"] as const;

export interface Person {
  userId: string;
  tenantId: string;
  role: SpaceMemberRole;
  fake: FakeCalendarProvider;
  accountId: string;
}

export interface BoundWorld {
  space: string;
  eventsDatabaseId: string;
  owner: Person;
  a: Person;
  b: Person;
}

const idRow = z.object({ id: z.uuid() });

const itemRow = z.object({
  id: z.uuid(),
  version: z.number(),
  deleted: z.boolean(),
  properties: z.record(z.string(), z.unknown()),
});
export type StoredItem = z.infer<typeof itemRow>;

const bindingRow = z.object({
  user_id: z.uuid().nullable(),
  role: z.string(),
  state: z.string(),
  writable: z.boolean(),
  private_details: z.boolean(),
  merged: z.boolean(),
  calendar: z.string().nullable(),
});

const boundStateRow = z.object({ remote_id: z.string(), calendar: z.string(), space_event_id: z.uuid() });
const exceptionStateRow = z.object({
  remote_id: z.string(),
  space_event_id: z.uuid(),
  own: z.boolean(),
  base_snapshot: z.looseObject({ heldBack: z.boolean().optional(), fields: z.record(z.string(), z.unknown()) }),
});
const pushRow = z.object({ event_item_id: z.uuid(), status: z.string() });

const timelineBody = z.object({ items: z.array(z.looseObject({ kind: z.string() })) });
const timelineEvent = z.looseObject({
  id: z.string(),
  title: z.string().optional(),
  date: z.string(),
  timeFrom: z.string().nullable().optional(),
});
type TimelineEntry = z.infer<typeof timelineEvent>;

export const LUNCH_UID = "lunch@provider.example";

/** A lunch on Thursday 10 December 2026, 12:00-13:00 in Prague, as the provider lists it. */
export const lunch = (
  remoteId: string,
  fields: Partial<Parameters<typeof remoteEvent>[1]> = {},
  icalUid: string = LUNCH_UID,
) =>
  remoteEvent(
    remoteId,
    {
      name: "Lunch",
      place: "Room A",
      date: "2026-12-10",
      timeFrom: "12:00",
      timeTo: "13:00",
      timeZone: "Europe/Prague",
      ...fields,
    },
    { icalUid, etag: `"${randomUUID()}"` },
  );

/** A weekly series on Wednesdays from 2 December 2026, 9:00-9:30 in Prague, as the provider lists it. */
export const weekly = (
  remoteId: string,
  fields: Partial<Parameters<typeof remoteEvent>[1]> = {},
  extra: Parameters<typeof remoteEvent>[2] = {},
) =>
  remoteEvent(
    remoteId,
    {
      name: "Weekly",
      place: "Room A",
      date: "2026-12-02",
      timeFrom: "09:00",
      timeTo: "09:30",
      timeZone: "Europe/Prague",
      recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
      ...fields,
    },
    { etag: `"${randomUUID()}"`, ...extra },
  );

/** The provider's exception of `series` for `day`, moved to 10:00-10:30 of the same day unless `fields` say otherwise. */
export const exceptionOf = (
  series: string,
  day: string,
  fields: Partial<Parameters<typeof remoteEvent>[1]> = {},
  extra: Parameters<typeof remoteEvent>[2] = {},
) =>
  remoteEvent(
    `${series}-${day}`,
    {
      name: "Weekly",
      place: "Room A",
      date: day,
      timeFrom: "10:00",
      timeTo: "10:30",
      timeZone: "Europe/Prague",
      recurrenceId: `${day}T09:00`,
      ...fields,
    },
    { seriesRemoteId: series, icalUid: `${series}@provider.example`, etag: `"${randomUUID()}"`, ...extra },
  );

/** More rounds than any deletion takes to be decided and followed by everything it queues. */
const MAX_SETTLE_ROUNDS = 12;

const keptDayRow = z.object({
  day: z.string(),
  description: z.string().nullable(),
  url: z.string().nullable(),
  alertMinutes: z.number().nullable(),
});

/** What a trash kept for the member of the tenant, by the original day: the values they alone have of it. */
export async function keptDays(admin: Pool, tenantId: string) {
  const { rows } = await admin.query(
    `SELECT day::text AS day, kept->>'description' AS description, kept->>'url' AS url,
            (kept->>'alertMinutes')::int AS "alertMinutes"
       FROM bound_event_kept_days WHERE tenant_id = $1 ORDER BY day`,
    [tenantId],
  );
  return Object.fromEntries(rows.map((row) => keptDayRow.parse(row)).map(({ day, ...own }) => [day, own]));
}

export function boundEventWorlds(admin: Pool, pool: Pool) {
  const chokePoint = createChokePoint(pool);

  const inTenant = <T>(tenantId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> =>
    runInTenant(tenantId, () => withTransaction(pool, fn));

  async function eventsDatabaseOf(tenantId: string): Promise<string> {
    const database = await inTenant(tenantId, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID));
    if (!database) throw new Error("The tenant has no Events database");
    return database.id;
  }

  async function newPerson(role: SpaceMemberRole): Promise<Person> {
    const tenantId = await createTestTenant(admin, { status: "provisioning" });
    const user = await createUser(admin, {
      email: `${randomUUID()}@example.test`,
      passwordHash: await hashPassword("s3cret-password"),
      tenantId,
      locale: "en",
    });
    await provisionTenant(pool, tenantId);
    const fake = new FakeCalendarProvider();
    for (const remoteId of CALENDARS) {
      fake.addCalendar({
        remoteId,
        url: `/cal/${remoteId}/`,
        name: remoteId,
        color: null,
        readOnly: remoteId === "feed",
        ctag: null,
      });
    }
    // A later pass then fetches changes since this one instead of a first listing.
    fake.putEvent("work", remoteEvent("unrelated", { name: "Unrelated", date: "2026-12-20" }));
    return {
      userId: user.id,
      tenantId,
      role,
      fake,
      accountId: await syncAccountCalendars(pool, tenantId, user.id, fake),
    };
  }

  const as = <T>(world: BoundWorld, person: Person, fn: () => Promise<T>): Promise<T> =>
    runInSpace(world.space, { userId: person.userId, role: person.role }, fn);

  const pass = (person: Person) => runAccountSyncPass(pool, person.tenantId, person.accountId, person.fake);

  async function personalEventId(person: Person, remoteId: string): Promise<string> {
    const { rows } = await admin.query(
      "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
      [person.tenantId, remoteId],
    );
    return idRow.parse(rows[0]).id;
  }

  async function calendarItemId(person: Person, remoteId: string): Promise<string> {
    const { rows } = await admin.query(
      "SELECT calendar_item_id AS id FROM calendar_remote_state WHERE tenant_id = $1 AND remote_id = $2",
      [person.tenantId, remoteId],
    );
    return idRow.parse(rows[0]).id;
  }

  /** The space Event of a personal Event `person` attaches, whose calendar becomes the source of truth. */
  async function attach(
    world: BoundWorld,
    person: Person,
    personalId: string,
    options: { privateDetails?: boolean } = {},
  ): Promise<string> {
    const attached = await attachEventToSpace(pool, {
      userId: person.userId,
      eventId: personalId,
      spaceId: world.space,
      projectId: null,
      privateDetails: options.privateDetails ?? false,
    });
    return attached.eventId;
  }

  /**
   * A series the person made in the app with `recurrence` in their account's calendar `work`, sent to the provider: the
   * same Wednesdays as `weekly`, which it keeps as a `recurrence`. Answers the personal series and its remote id.
   */
  async function ownSyncedRecurrence(person: Person): Promise<{ seriesId: string; remoteId: string }> {
    const calendarId = await calendarItemId(person, "work");
    const created = await inTenant(person.tenantId, (client) =>
      createEventInCalendar(
        client,
        {
          properties: {
            name: "Weekly",
            place: "Room A",
            date: "2026-12-02",
            timeFrom: "09:00",
            timeTo: "09:30",
            recurrence: { kind: "weekdays", days: ["wed"] },
          },
        },
        calendarId,
        { writer: USER, actingUserId: person.userId },
      ),
    );
    await runInTenant(person.tenantId, () =>
      handleCalendarEventPushTask(pool, { eventItemId: created.id }, { adapters: person.fake.registry() }),
    );
    const { rows } = await admin.query("SELECT remote_id FROM event_remote_state WHERE event_item_id = $1", [
      created.id,
    ]);
    const { remote_id: remoteId } = z.object({ remote_id: z.string() }).parse(rows[0]);
    await pass(person);
    return { seriesId: created.id, remoteId };
  }

  async function exceptionRows(person: Person) {
    const { rows } = await admin.query(
      `SELECT remote_id, space_event_id, space_tenant_id = tenant_id AS own, base_snapshot
         FROM bound_event_remote_state
        WHERE tenant_id = $1 AND base_snapshot->>'seriesRemoteId' IS NOT NULL ORDER BY remote_id`,
      [person.tenantId],
    );
    return z.array(exceptionStateRow).parse(rows);
  }

  /** Everything a pass, a push or a pairing can change of the spaces' Events and of what the people store of them. */
  async function digestOf(spaces: readonly string[], people: readonly { tenantId: string }[]): Promise<string> {
    const tenants = [...spaces, ...people.map(({ tenantId }) => tenantId)];
    const { rows } = await admin.query(
      `SELECT string_agg(line, E'\n' ORDER BY line) AS digest FROM (
         SELECT concat_ws(' ', id, version, deleted_at) AS line FROM items WHERE tenant_id = ANY($1::uuid[])
         UNION ALL
         SELECT concat_ws(' ', id, role, state) FROM space_event_bindings WHERE tenant_id = ANY($1::uuid[])
         UNION ALL
         SELECT concat_ws(' ', calendar_item_id, remote_id, etag, space_event_id, base_snapshot)
           FROM bound_event_remote_state WHERE tenant_id = ANY($1::uuid[])
         UNION ALL
         SELECT concat_ws(' ', event_item_id, status, desired_revision, attempts, last_error_code)
           FROM bound_event_push_state WHERE tenant_id = ANY($1::uuid[])) lines`,
      [tenants],
    );
    return z.object({ digest: z.string() }).parse(rows[0]).digest;
  }

  /** The remote ids of the copies whose deletion the person's accounts hold. */
  const heldCopies = (person: Pick<Person, "tenantId">) => listHeldCopies(admin, person.tenantId);

  const readTimeline = async (from: string, to: string): Promise<TimelineEntry[]> => {
    const answer = await createCalendarTimelineRouteHandler(pool)({
      req: { url: `/api/calendar/timeline?from=${from}&to=${to}` },
    });
    const { items } = timelineBody.parse(answer.body);
    return items.filter((entry) => entry.kind === "event").map((entry) => timelineEvent.parse(entry));
  };

  return {
    pass,
    attach,
    inTenant,
    as,

    /** A space in Prague with an owner and two members, `a` an editor and `b` of `bRole`, all with a synced account. */
    async newWorld(options: { bRole?: Exclude<SpaceMemberRole, "owner"> } = {}): Promise<BoundWorld> {
      const owner = await newPerson("owner");
      const a = await newPerson("editor");
      const b = await newPerson(options.bRole ?? "editor");
      const space = await createSpace(pool, { ownerUserId: owner.userId, name: "Family" });
      await updateSpace(pool, { actorUserId: owner.userId, spaceId: space, update: { timezone: "Europe/Prague" } });
      await runAsSystem("test", () =>
        withTransaction(pool, async (client) => {
          await activateMembership(client, space, a.userId, "editor");
          await activateMembership(client, space, b.userId, options.bRole ?? "editor");
        }),
      );
      return { space, eventsDatabaseId: await eventsDatabaseOf(space), owner, a, b };
    },

    /** Puts `event` (and `others`) into the person's calendar, syncs and attaches it to the space. */
    async attachRemote(
      world: BoundWorld,
      person: Person,
      event: ReturnType<typeof remoteEvent>,
      options: {
        calendar?: (typeof CALENDARS)[number];
        others?: ReturnType<typeof remoteEvent>[];
        privateDetails?: boolean;
      } = {},
    ): Promise<string> {
      for (const listed of [event, ...(options.others ?? [])]) {
        person.fake.putEvent(options.calendar ?? "work", listed);
      }
      await pass(person);
      return attach(world, person, await personalEventId(person, event.remoteId), options);
    },

    ownSyncedRecurrence,

    /** Attaches a series of `ownSyncedRecurrence` and answers the space series and its remote id. */
    async attachOwnRecurrence(world: BoundWorld, person: Person): Promise<{ seriesId: string; remoteId: string }> {
      const { seriesId, remoteId } = await ownSyncedRecurrence(person);
      return { seriesId: await attach(world, person, seriesId), remoteId };
    },

    /** A new space that `person` is an editor of, as its `a`. */
    async joinedWorld(person: Person): Promise<BoundWorld> {
      const world = await this.newWorld();
      await runAsSystem("test", () =>
        withTransaction(pool, (client) => activateMembership(client, world.space, person.userId, "editor")),
      );
      return { ...world, a: person };
    },

    /** The active bindings of the Event, as "<who> <calendar> <role>", the oldest first. */
    async active(world: BoundWorld, eventId: string): Promise<string[]> {
      return (await this.bindings(world, eventId))
        .filter(({ state }) => state === "active")
        .map(({ who, calendar, role }) => `${who} ${calendar ?? "-"} ${role}`);
    },

    async isCancelled(itemId: string): Promise<boolean> {
      return (await this.stored(itemId)).properties.cancelled === true;
    },

    /** The person with a second account of theirs, which has the one calendar `calendar` and passes of its own. */
    async secondAccount(person: Person, calendar: string): Promise<Person> {
      const fake = new FakeCalendarProvider();
      fake.addCalendar({
        remoteId: calendar,
        url: `/cal/${calendar}/`,
        name: calendar,
        color: null,
        readOnly: false,
        ctag: null,
      });
      return { ...person, fake, accountId: await syncAccountCalendars(pool, person.tenantId, person.userId, fake) };
    },

    /** Makes the next pass of the person list every event again. */
    async forgetCursors(person: Person): Promise<void> {
      // Raw SQL: only a provider's refusal of a cursor, which the fake never gives, clears it in production.
      const cleared = await admin.query("UPDATE calendar_remote_state SET sync_token = NULL WHERE tenant_id = $1", [
        person.tenantId,
      ]);
      requireAffectedRows(cleared, "the person's calendar cursors");
    },

    async create(world: BoundWorld, person: Person, properties: Record<string, unknown>): Promise<string> {
      const item = await as(world, person, () =>
        chokePoint.createItem({ databaseId: world.eventsDatabaseId, properties }, person.userId, person.userId, USER),
      );
      return item.id;
    },

    edit: (world: BoundWorld, person: Person, itemId: string, propertiesPatch: Record<string, unknown>) =>
      as(world, person, () =>
        chokePoint.updateItem(
          { databaseId: world.eventsDatabaseId, itemId, propertiesPatch },
          person.userId,
          person.userId,
          USER,
        ),
      ),

    trash: (world: BoundWorld, person: Person, itemId: string) =>
      as(world, person, () => chokePoint.softDeleteItem(world.eventsDatabaseId, itemId, person.userId, USER)),

    restore: (world: BoundWorld, person: Person, itemId: string) =>
      as(world, person, () => chokePoint.restoreItem(world.eventsDatabaseId, itemId, person.userId, USER)),

    setOwn: (world: BoundWorld, person: Person, itemId: string, values: Record<string, unknown>) =>
      as(world, person, () => chokePoint.setPersonalValues({ itemId, values }, person.userId, person.userId, USER)),

    /** The Event as `person` reads it, their own values laid over the shared ones. */
    async readAs(world: BoundWorld, person: Person, itemId: string): Promise<Record<string, unknown>> {
      const item = await as(world, person, () => chokePoint.getItem(world.eventsDatabaseId, itemId));
      if (!item) throw new Error(`Event ${itemId} is missing`);
      return item.properties;
    },

    /** Opens the page of the occurrence of `date`, which stores its item. */
    openOccurrence: (world: BoundWorld, person: Person, seriesId: string, date: string) =>
      as(world, person, () =>
        createMaterializeEventOccurrenceRouteHandler(pool)({
          params: { seriesId, date },
          identity: { user: { id: person.userId } },
        }),
      ),

    /** Proposes the merges of the person's lookalikes, which the last pass queued. */
    proposeMerges: (person: Person) => runQueuedMergeProposalJobs(admin, pool, person.tenantId),

    /** Accepts the proposal to merge the person's own lookalike of the space Event, which the last pass queued. */
    async acceptMerge(person: Person, spaceEventId: string): Promise<void> {
      await runQueuedMergeProposalJobs(admin, pool, person.tenantId);
      const { rows } = await admin.query(
        `SELECT p.id FROM event_merge_proposals p JOIN items i ON i.id = p.event_item_id AND i.deleted_at IS NULL
          WHERE p.tenant_id = $1 AND p.space_event_id = $2`,
        [person.tenantId, spaceEventId],
      );
      await acceptMergeProposal(pool, person.userId, idRow.parse(rows[0]).id);
    },

    split: (world: BoundWorld, person: Person, seriesId: string, body: { from: string; to?: string }) =>
      as(world, person, () =>
        createSplitEventSeriesRouteHandler(pool)({
          params: { seriesId },
          body,
          identity: { user: { id: person.userId } },
        }),
      ),

    writeThrough: (world: BoundWorld, person: Person, on: boolean) =>
      runAsSystem("test", () =>
        withTransaction(pool, (client) => setCalendarWriteThrough(client, world.space, person.userId, on)),
      ),

    /** Runs the push of a space Event against the provider of the person whose calendar is its source. */
    push: (world: BoundWorld, person: Person, eventItemId: string) =>
      runInTenant(world.space, () =>
        handleCalendarBoundEventPushTask(pool, { eventItemId }, { adapters: person.fake.registry() }),
      ),

    heldCopies,

    /** Holds the deletions of a member with one account: their next pass decides them. */
    async holdDeletions(person: Person): Promise<void> {
      for (let passes = 0; passes < 2; passes += 1) await pass(person);
      if ((await heldCopies(person)).length === 0) throw new Error("The account holds no deletion");
    },

    passUntilDecided: (person: Person) => runPassesUntilDecided(admin, pool, person),

    /**
     * Runs passes of the accounts, and the pairing jobs and pushes the space has queued, until no account holds a
     * deletion and a round changes nothing any more.
     */
    async settle(worlds: BoundWorld | readonly BoundWorld[], accounts: readonly Person[]): Promise<void> {
      const spaces = ("space" in worlds ? [worlds] : worlds).map(({ space }) => space);
      const adapters = adaptersOf(accounts);
      let before = "";
      for (let round = 0; round < MAX_SETTLE_ROUNDS; round += 1) {
        for (const account of accounts) await pass(account);
        for (const space of spaces) {
          await runQueuedPairingJobs(admin, pool, space);
          await runQueuedBoundEventPushes(admin, pool, space, adapters);
        }
        const held = await Promise.all(accounts.map(heldCopies));
        const after = await digestOf(spaces, accounts);
        if (after === before && held.every((copies) => copies.length === 0)) return;
        before = after;
      }
      throw new Error("The spaces did not settle");
    },

    async pushes(world: BoundWorld) {
      const { rows } = await admin.query(
        "SELECT event_item_id, status FROM bound_event_push_state WHERE tenant_id = $1 AND status <> 'none' ORDER BY event_item_id",
        [world.space],
      );
      return z.array(pushRow).parse(rows);
    },

    async stored(itemId: string): Promise<StoredItem> {
      const { rows } = await admin.query(
        "SELECT id, version::int AS version, deleted_at IS NOT NULL AS deleted, properties FROM items WHERE id = $1",
        [itemId],
      );
      return itemRow.parse(rows[0]);
    },

    /** The live occurrence items of a series, by id. */
    async occurrencesOf(seriesId: string): Promise<StoredItem[]> {
      const { rows } = await admin.query(
        `SELECT id, version::int AS version, false AS deleted, properties FROM items
          WHERE properties->>'seriesId' = $1 AND deleted_at IS NULL ORDER BY id`,
        [seriesId],
      );
      return z.array(itemRow).parse(rows);
    },

    /** The Event's bindings in the order they were made, by member and the calendar's remote id. */
    async bindings(world: BoundWorld, eventId: string) {
      const { rows } = await admin.query(
        `SELECT b.user_id, b.role, b.state, b.writable, b.private_details, b.merged, s.remote_id AS calendar
           FROM space_event_bindings b
           LEFT JOIN calendar_remote_state s ON s.calendar_item_id = b.calendar_item_id
          WHERE b.tenant_id = $1 AND b.event_id = $2 ORDER BY b.created_at, b.id`,
        [world.space, eventId],
      );
      const nameOf = (userId: string | null) =>
        userId === world.a.userId ? "a" : userId === world.b.userId ? "b" : "owner";
      return z
        .array(bindingRow)
        .parse(rows)
        .map((row) => ({
          who: nameOf(row.user_id),
          calendar: row.calendar,
          role: row.role,
          state: row.state,
          writable: row.writable,
          privateDetails: row.private_details,
          merged: row.merged,
        }));
    },

    /** What `GET /api/events/:id/bindings` answers the person. */
    readBindings: async (world: BoundWorld, person: Person, eventId: string) =>
      (
        await as(world, person, () =>
          createEventBindingsRouteHandler(pool)({ params: { id: eventId }, identity: { user: { id: person.userId } } }),
        )
      ).body,

    /** The person's bound remote states, by calendar and remote id. */
    async boundStates(person: Person) {
      const { rows } = await admin.query(
        `SELECT s.remote_id, c.remote_id AS calendar, s.space_event_id FROM bound_event_remote_state s
           JOIN calendar_remote_state c ON c.calendar_item_id = s.calendar_item_id
          WHERE s.tenant_id = $1 ORDER BY c.remote_id, s.remote_id`,
        [person.tenantId],
      );
      return z
        .array(boundStateRow)
        .parse(rows)
        .map((row) => ({ calendar: row.calendar, remoteId: row.remote_id, spaceEventId: row.space_event_id }));
    },

    /** The person's bound states of exceptions: whether each names their own tenant (`own`) and is marked as held back. */
    async exceptionStates(person: Person) {
      return (await exceptionRows(person)).map((row) => ({
        remoteId: row.remote_id,
        spaceEventId: row.space_event_id,
        own: row.own,
        held: row.base_snapshot.heldBack === true,
      }));
    },

    /** The provider's versions that the person's bound states of exceptions hold. */
    exceptionVersions: async (person: Person) => (await exceptionRows(person)).map((row) => row.base_snapshot),

    /** How many live personal Events of the person have this name. */
    async personalEventCount(person: Person, name: string): Promise<number> {
      const { rows } = await admin.query(
        `SELECT count(*)::int AS n FROM items
          WHERE tenant_id = $1 AND database_id = $2 AND deleted_at IS NULL AND properties->>'name' = $3`,
        [person.tenantId, await eventsDatabaseOf(person.tenantId), name],
      );
      return z.object({ n: z.number() }).parse(rows[0]).n;
    },

    /** The Events `person` sees in the space's calendar from `from` to `to`, in the calendar's order. */
    timeline: (world: BoundWorld, person: Person, from: string, to: string): Promise<TimelineEntry[]> =>
      as(world, person, () => readTimeline(from, to)),

    /** The Events of the person's own calendar from `from` to `to`, as `<date> <start>`, without the fixture's. */
    personalDays: async (person: Person, from: string, to: string): Promise<string[]> =>
      (await runInTenant(person.tenantId, () => readTimeline(from, to))).map(
        (entry) => `${entry.date} ${entry.timeFrom ?? "-"}`,
      ),

    /** Replaces the person's feed link and answers a read of the feed behind it. */
    async feedOf(world: BoundWorld, person: Person): Promise<() => Promise<string>> {
      const link = await as(world, person, () => createCalendarFeedLinkReplaceRouteHandler(pool)());
      const token = z.object({ path: z.string() }).parse(link.body).path.split("/").pop();
      if (token === undefined) throw new Error("The feed link has no token");
      return async () => {
        const text = await serveSpaceCalendarFeed(pool, token, new Date());
        if (text === null) throw new Error("The feed link serves nothing");
        return text;
      };
    },
  };
}
