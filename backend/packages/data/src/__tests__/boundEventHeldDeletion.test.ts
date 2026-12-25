import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { runAsSystem, runDetachedAsSystem, runInTenant } from "@alldots/shared";
import {
  CalendarSyncProviderError,
  CalendarSyncReauthorizationRequiredError,
  type CalendarSyncAdapter,
  type RemoteEvent,
} from "../calendar/sync/adapter.js";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { withTransaction } from "../db/pool.js";
import {
  deleteMailAccountSyncState,
  ensureMailAccountSyncState,
  recordGrantedOauthScopes,
} from "../mail/mailAccountSyncStateStore.js";
import { changeSpaceMemberRole, leaveSpace } from "../tenancy/spaceMembers.js";
import {
  queuedAccountSyncs,
  remoteEvent,
  runAccountSyncPass,
  syncedEventId,
  withoutDeletions,
} from "../testSupport/accountCalendarFixture.js";
import {
  boundEventWorlds,
  exceptionOf,
  lunch,
  LUNCH_UID,
  weekly,
  type BoundWorld,
  type Person,
} from "../testSupport/boundEventWorld.js";
import {
  calendarResource,
  CALDAV_SERIES_ID,
  syncedCalDavSeries,
  WEEKLY as WEEKLY_LINES,
} from "../testSupport/calDavSeries.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// The source's copy of a space Event is gone at its provider. The deletion is held until every calendar account of the
// member was read since: the copy, or a new one, may turn up in any of them. Only then is the Event cancelled.

pinServerDay("2026-12-01");

const DAY = "2026-12-09";

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await pool.end();
});

/** `a`'s single event, attached to a space whose members may change it; `beside` is in their calendar `spare` by then. */
async function sharedLunch(beside: RemoteEvent[] = []) {
  const world = await worlds.newWorld();
  await worlds.writeThrough(world, world.a, true);
  for (const event of beside) world.a.fake.putEvent("spare", event);
  return { world, eventId: await worlds.attachRemote(world, world.a, lunch("lunch")) };
}

/** The items whose lost change the three people were told of, one entry for each notification. */
const toldIn = async ({ owner, a, b }: BoundWorld): Promise<string[]> => {
  const { rows } = await admin.query(
    `SELECT source_id FROM notifications
      WHERE tenant_id = ANY($1) AND kind = 'calendar_change_overwritten' ORDER BY source_id`,
    [[owner.tenantId, a.tenantId, b.tenantId]],
  );
  return z
    .array(z.object({ source_id: z.uuid() }))
    .parse(rows)
    .map(({ source_id: id }) => id);
};

const LATER = "2026-12-16";
const [FROM, TO] = ["2026-12-02", "2026-12-30"] as const;

/** `a`'s series, attached to a space whose members may change it; `beside` is in their calendar `spare` by then. */
async function sharedSeries(others: RemoteEvent[] = [], beside: RemoteEvent[] = []) {
  const world = await worlds.newWorld();
  await worlds.writeThrough(world, world.a, true);
  for (const event of beside) world.a.fake.putEvent("spare", event);
  return { world, seriesId: await worlds.attachRemote(world, world.a, weekly("weekly"), { others }) };
}

const shown = async (world: BoundWorld): Promise<string[]> =>
  (await worlds.timeline(world, world.owner, FROM, TO)).map(
    (entry) => `${entry.date.slice(5)} ${entry.timeFrom ?? "-"}${entry.status === "cancelled" ? " cancelled" : ""}`,
  );

/** The provider deletes the events of the calendar that the fixture did not put there. */
function clear({ fake }: Person, calendar: string): void {
  for (const { remoteId } of fake.events(calendar)) {
    if (remoteId !== "unrelated") fake.deleteEvent(calendar, remoteId);
  }
}

describe("the source member moves the event", () => {
  it.each([
    { first: "copy", fields: {} },
    { first: "deletion", fields: {} },
    { first: "deletion", fields: { timeFrom: "11:00", timeTo: "11:30" } },
  ])("to another account, the $first read first, changed on the way: $fields", async ({ first, fields }) => {
    const { world, eventId } = await sharedLunch();
    const { a } = world;
    const second = await worlds.secondAccount(a, "second");
    second.fake.putEvent("second", lunch("moved", fields));
    a.fake.deleteEvent("work", "lunch");
    if (first === "copy") await worlds.pass(second);
    await worlds.pass(a);
    expect(await worlds.isCancelled(eventId)).toBe(false);
    await worlds.settle(world, [a, second]);

    expect(await worlds.isCancelled(eventId)).toBe(false);
    expect(await worlds.active(world, eventId)).toEqual(["a second sourceOfTruth"]);
    expect((await worlds.stored(eventId)).properties).toMatchObject({ timeFrom: "12:00", ...fields });
    expect(await worlds.personalEventCount(a, "Lunch")).toBe(0);
    expect(await toldIn(world)).toEqual([]);
  });

  it.each([{ calendar: "work" }, { calendar: "other" }])(
    "to $calendar with another time, which the pass reads that cannot read the old copy again",
    async ({ calendar }) => {
      const { world, seriesId } = await sharedSeries();
      const { a } = world;
      a.fake.deleteEvent("work", "weekly");
      await worlds.pass(a);
      const moved = weekly("moved", { timeFrom: "11:00", timeTo: "11:30" }, { icalUid: "weekly@provider.example" });
      a.fake.putEvent(calendar, moved);
      const icalUid = "weekly@provider.example";
      a.fake.putEvent(calendar, exceptionOf("moved", DAY, { timeFrom: "15:00", timeTo: "15:30" }, { icalUid }));
      const adapter = a.fake.adapter();
      const read = vi.fn(() => Promise.reject(new CalendarSyncProviderError("providerUnavailable", "unavailable")));
      const unread = { imap: () => ({ ...adapter, getEvent: read }) };
      for (let passes = 0; passes < 2; passes += 1) {
        await runAccountSyncPass(pool, a.tenantId, a.accountId, { registry: () => unread });
      }
      expect(read).toHaveBeenCalledTimes(2);
      expect(await worlds.heldCopies(a)).toEqual(["weekly"]);
      expect(await worlds.personalEventCount(a, "Weekly")).toBe(0);
      await worlds.settle(world, [a]);

      expect(await shown(world)).toEqual(["12-02 11:00", "12-09 15:00", "12-16 11:00", "12-23 11:00", "12-30 11:00"]);
      expect(await worlds.active(world, seriesId)).toEqual([`a ${calendar} sourceOfTruth`]);
      expect(await worlds.personalEventCount(a, "Weekly")).toBe(0);
    },
  );

  it("in the same calendar to a day that no full fetch lists", async () => {
    const { world, eventId } = await sharedLunch();
    const { a } = world;
    const [far, end] = ["2030-05-08", "2028-12-02"];
    const adapter = a.fake.adapter();
    const windowed: CalendarSyncAdapter = {
      ...adapter,
      fetchChanges: async (...args) => {
        const changes = await adapter.fetchChanges(...args);
        return changes.full
          ? { ...changes, upserts: changes.upserts.filter(({ fields }) => fields.date < end) }
          : changes;
      },
    };
    const unread = () => Promise.reject(new CalendarSyncProviderError("providerUnavailable", "unavailable"));
    const passWith = (used: CalendarSyncAdapter) =>
      runAccountSyncPass(pool, a.tenantId, a.accountId, { registry: () => ({ imap: () => used }) });
    a.fake.deleteEvent("work", "lunch");
    await passWith(windowed);
    a.fake.putEvent("work", lunch("moved", { date: far }));
    await passWith({ ...windowed, getEvent: unread });
    expect(await worlds.heldCopies(a)).toEqual(["lunch"]);
    for (let passes = 0; passes < 3; passes += 1) await passWith(windowed);

    expect(await worlds.stored(eventId)).toMatchObject({ properties: { date: far } });
    expect(await worlds.isCancelled(eventId)).toBe(false);
    expect(await worlds.active(world, eventId)).toEqual(["a work sourceOfTruth"]);
    expect(await worlds.personalEventCount(a, "Lunch")).toBe(0);
  });

  const NEW = "renamed.ics";
  const text = calendarResource(CALDAV_SERIES_ID, WEEKLY_LINES);
  type Server = Awaited<ReturnType<typeof syncedCalDavSeries>>["server"];
  const UNREAD: Record<string, (server: Server, calendar: string) => void> = {
    "is left out of the answer": (server) => {
      server.unansweredResources.add(NEW);
    },
    "is answered with 500": (server) => {
      server.resourceStatuses.set(NEW, 500);
    },
    "cannot be read, though it names its UID": (server, calendar) => {
      server.putResource(calendar, NEW, text.replace("DTSTART;TZID=Europe/Prague:20261202T090000", "DTSTART:nonsense"));
    },
    "is answered": () => {},
  };

  it.each(
    [true, false].flatMap((syncToken) =>
      ["work", "other"].flatMap((calendar) =>
        Object.entries(UNREAD).map(([why, unread]) => ({ syncToken, calendar, why, unread })),
      ),
    ),
  )(
    "to a new address in $calendar, which $why in the pass that reads the deletion, sync token: $syncToken",
    async ({ syncToken, calendar, unread }) => {
      const s = await syncedCalDavSeries(admin, pool, "space", { syncToken });
      try {
        const { server, bound, seriesId } = s;
        server.addCalendar("other", { displayName: "Other", color: null, privileges: ["all"], components: ["VEVENT"] });
        await s.pass();
        server.putResource(calendar, NEW, text);
        server.deleteResource("work", "weekly.ics");
        unread(server, calendar);
        await s.pass();
        expect(await worlds.isCancelled(seriesId)).toBe(false);

        server.unansweredResources.clear();
        server.resourceStatuses.clear();
        server.putResource(
          calendar,
          NEW,
          text
            .replace("SUMMARY:Weekly", "SUMMARY:Renamed")
            .replaceAll("T090000", "T100000")
            .replace("T093000", "T103000"),
        );
        for (let round = 0; round < 3; round += 1) await s.pass();

        expect((await s.properties(seriesId)).cancelled ?? null).toBeNull();
        expect(await s.properties(seriesId)).toMatchObject({ name: "Renamed", timeFrom: "10:00" });
        expect((await worlds.timeline(bound, bound.owner, DAY, DAY)).map(({ timeFrom }) => timeFrom)).toEqual([
          "10:00",
        ]);
        expect(await worlds.active(bound, seriesId)).toEqual([`a /calendars/owner/${calendar}/ sourceOfTruth`]);
        expect(await worlds.heldCopies(bound.a)).toEqual([]);
        expect(await s.told()).toBe(0);
      } finally {
        await s.close();
      }
    },
  );
});

describe("the source member deletes the event", () => {
  /** A space Event with the member's copy in `calendar` as its source, and the items changed since the last push. */
  interface Shared {
    world: BoundWorld;
    eventId: string;
    calendar: "work" | "other";
    changed: string[];
    /** Another copy of the member's with the UID of the deleted one. */
    copy: (remoteId: string) => RemoteEvent;
  }
  const OWN_UID = "own@provider.example";
  const change = async (world: BoundWorld, ids: string[]) => {
    for (const id of ids) await worlds.edit(world, world.owner, id, { place: "Roof" });
  };

  /** The member's calendar `spare` has another copy when `attachTwin` is given, which makes it a second space's Event. */
  type Share = (attachTwin?: (a: Person) => Promise<void>) => Promise<Shared>;
  const SHAPES: Record<string, Share> = {
    "a single event": async (attachTwin) => {
      const { world, eventId } = await sharedLunch(attachTwin && [lunch("twin")]);
      await attachTwin?.(world.a);
      await change(world, [eventId]);
      return { world, eventId, calendar: "work", changed: [eventId], copy: lunch };
    },
    "a series with exceptions": async (attachTwin) => {
      const copy = (remoteId: string) => weekly(remoteId, {}, { icalUid: "weekly@provider.example" });
      const exceptions = [exceptionOf("weekly", DAY), exceptionOf("weekly", LATER)];
      const { world, seriesId } = await sharedSeries(exceptions, attachTwin && [copy("twin")]);
      await attachTwin?.(world.a);
      const day = (await worlds.occurrencesOf(seriesId)).find(({ properties }) => properties.date === DAY);
      if (day === undefined) throw new Error("The space has no item of the day");
      const changed = [seriesId, day.id].sort();
      await change(world, changed);
      return { world, eventId: seriesId, calendar: "work", changed, copy };
    },
    "a merged source": async (attachTwin) => {
      const { world, eventId } = await sharedLunch();
      const { a } = world;
      a.fake.removeCalendar("work");
      await worlds.pass(a);
      a.fake.putEvent("other", lunch("own", {}, OWN_UID));
      if (attachTwin !== undefined) a.fake.putEvent("spare", lunch("twin", {}, OWN_UID));
      await worlds.pass(a);
      await worlds.proposeMerges(a);
      await attachTwin?.(a);
      await worlds.acceptMerge(a, eventId);
      expect(await worlds.active(world, eventId)).toEqual(["a other sourceOfTruth"]);
      await change(world, [eventId]);
      return {
        world,
        eventId,
        calendar: "other",
        changed: [eventId],
        copy: (remoteId) => lunch(remoteId, {}, OWN_UID),
      };
    },
  };

  /** What else the member has; answers what is done once the deletion is held. */
  type Situate = (shared: Shared) => Promise<{ whileHeld?: () => Promise<void> }>;
  const attempt = (person: Person) =>
    runInTenant(person.tenantId, () =>
      handleCalendarAccountSyncTask(pool, { accountItemId: person.accountId }, { adapters: person.fake.registry() }),
    );
  const SITUATIONS: Record<string, Situate> = {
    "with one account": () => Promise.resolve({}),
    "with a second account whose pass fails": async ({ world: { a } }) => {
      const second = await worlds.secondAccount(a, "second");
      return {
        whileHeld: async () => {
          for (let passes = 0; passes < 3; passes += 1) await worlds.pass(a);
          expect(await worlds.heldCopies(a)).toHaveLength(1);
          second.fake.failNext = new CalendarSyncProviderError("providerUnavailable", "unavailable");
          await expect(attempt(second)).rejects.toThrow("unavailable");
        },
      };
    },
    "with a second account that waits for a sign-in": async ({ world: { a } }) => {
      const second = await worlds.secondAccount(a, "second");
      second.fake.failNext = new CalendarSyncReauthorizationRequiredError();
      await attempt(second);
      return {};
    },
    "with a second account whose calendars nobody consented to": async ({ world: { a } }) => {
      const second = await worlds.secondAccount(a, "second");
      await runInTenant(a.tenantId, () =>
        withTransaction(pool, async (client) => {
          const itemId = second.accountId;
          await deleteMailAccountSyncState(client, itemId);
          await ensureMailAccountSyncState(client, { itemId, syncMode: "gmail_api" });
          await recordGrantedOauthScopes(client, itemId, ["https://www.googleapis.com/auth/gmail.modify"]);
        }),
      );
      return {};
    },
    "with an invitation to it": async ({ world, eventId, copy }) => {
      const member = { email: "me@example.test", name: null, role: null, status: "NEEDS-ACTION" };
      const organizer = { email: "boss@example.test", name: null, role: null, status: null };
      world.a.fake.putEvent("spare", { ...copy("invited"), organizer, attendees: [member] });
      await worlds.pass(world.a);
      expect(await worlds.active(world, eventId)).toContainEqual("a spare attendee");
      return {};
    },
    "with a subscription to the space's own feed": async ({ world, eventId, copy }) => {
      world.a.fake.putEvent("feed", copy("subscribed"));
      await worlds.pass(world.a);
      expect(await worlds.active(world, eventId)).toContainEqual("a feed observer");
      return {};
    },
  };

  it.each(
    Object.entries(SHAPES).flatMap(([what, share]) =>
      Object.entries(SITUATIONS).map(([having, situate]) => ({ what, share, having, situate })),
    ),
  )("cancels $what once decided, $having", async ({ share, situate }) => {
    const shared = await share();
    const { whileHeld } = await situate(shared);
    await expectCancelledOnceDecided(shared, whileHeld);
  });

  it.each(Object.entries(SHAPES))(
    "cancels %s and a second Event of the same UID whose copy is deleted too",
    async (_what, share) => {
      const twins: { world: BoundWorld; eventId: string }[] = [];
      const shared = await share(async (a) => {
        const twin = await worlds.joinedWorld(a);
        const eventId = await worlds.attach(twin, a, await syncedEventId(admin, a.tenantId, "twin"));
        expect(await worlds.active(twin, eventId)).toEqual(["a spare sourceOfTruth"]);
        twins.push({ world: twin, eventId });
      });
      clear(shared.world.a, "spare");
      await expectCancelledOnceDecided(
        shared,
        undefined,
        twins.map(({ world }) => world),
      );
      for (const { world, eventId } of twins) {
        expect(await worlds.isCancelled(eventId)).toBe(true);
        expect(await worlds.active(world, eventId)).toEqual([]);
      }
      expect(twins).toHaveLength(1);
    },
  );

  async function expectCancelledOnceDecided(
    { world, eventId, calendar, changed }: Shared,
    whileHeld: (() => Promise<void>) | undefined,
    others: readonly BoundWorld[] = [],
  ): Promise<void> {
    const { a } = world;
    clear(a, calendar);
    await worlds.pass(a);
    expect(await worlds.isCancelled(eventId)).toBe(false);
    expect(await worlds.active(world, eventId)).toContainEqual(`a ${calendar} sourceOfTruth`);
    expect(await toldIn(world)).toEqual([]);

    await whileHeld?.();
    await worlds.settle([world, ...others], [a]);

    for (const id of [eventId, ...(await worlds.occurrencesOf(eventId)).map((item) => item.id)]) {
      expect(await worlds.stored(id)).toMatchObject({ deleted: false, properties: { cancelled: true } });
    }
    expect(await worlds.active(world, eventId)).toEqual([]);
    expect(await worlds.boundStates(a)).toEqual([]);
    expect(await toldIn(world)).toEqual(changed);
    expect((await worlds.pushes(world)).map(({ status }) => status)).toEqual(changed.map(() => "sent"));
  }

  it("queues every account of the member for a new mark, and the source's once each other one was read", async () => {
    const { world } = await sharedLunch();
    const { a } = world;
    const second = await worlds.secondAccount(a, "second");
    const passed = async (person: Person) => {
      // The queue holds one job for each account; those before the pass are of no interest.
      await admin.query("DELETE FROM graphile_worker._private_jobs WHERE payload->>'tenantId' = $1", [a.tenantId]);
      await worlds.pass(person);
      return (await queuedAccountSyncs(admin, a.tenantId)).sort();
    };
    a.fake.deleteEvent("work", "lunch");

    expect(await passed(a)).toEqual([a.accountId, second.accountId].sort());
    expect(await passed(a)).toEqual([a.accountId]);
    expect(await passed(a)).toEqual([]);
    expect(await passed(second)).toEqual([a.accountId]);
    expect(await passed(second)).toEqual([]);
  });
});

describe("the provider has the event again while its deletion is held", () => {
  /** The provider's answers name nothing that changed since the last one. */
  const silent = ({ fake }: Person) => {
    const adapter = fake.adapter();
    vi.spyOn(fake, "registry").mockReturnValue({
      imap: () => ({
        ...adapter,
        fetchChanges: async (...args) => {
          const changes = await adapter.fetchChanges(...args);
          return changes.full ? changes : { ...changes, upserts: [], deletions: [] };
        },
      }),
    });
  };

  it.each([{ listed: true }, { listed: false }])(
    "and nobody noticed, with what the space and the provider changed meanwhile, listed: $listed",
    async ({ listed }) => {
      const { world, seriesId } = await sharedSeries([exceptionOf("weekly", DAY), exceptionOf("weekly", LATER)]);
      const { a, owner } = world;
      expect(await shown(world)).toContain("12-09 10:00");
      clear(a, "work");
      await worlds.pass(a);
      expect(await worlds.heldCopies(a)).toEqual(["weekly"]);
      await worlds.edit(world, owner, seriesId, { place: "Roof" });
      expect(await worlds.push(world, a, seriesId)).toMatchObject({ kind: "waiting" });

      a.fake.putEvent("work", weekly("weekly"));
      a.fake.putEvent("work", exceptionOf("weekly", LATER, { timeFrom: "16:00", timeTo: "16:30" }));
      if (!listed) silent(a);
      await worlds.pass(a);
      expect(await worlds.isCancelled(seriesId)).toBe(false);
      await worlds.settle(world, [a]);

      expect(await worlds.heldCopies(a)).toEqual([]);
      expect(await worlds.active(world, seriesId)).toEqual(["a work sourceOfTruth"]);
      expect(await shown(world)).toEqual(["12-02 09:00", "12-09 09:00", "12-16 16:00", "12-23 09:00", "12-30 09:00"]);
      expect(a.fake.event("work", "weekly").fields.place).toBe("Roof");
      expect((await worlds.stored(seriesId)).properties.place).toBe("Roof");
      expect(await toldIn(world)).toEqual([]);
    },
  );

  it("sends the change that waited when the pass that read the event stopped after its mark ended", async () => {
    const { world, eventId } = await sharedLunch();
    const { a, owner } = world;
    a.fake.deleteEvent("work", "lunch");
    await worlds.pass(a);
    await worlds.edit(world, owner, eventId, { place: "Roof" });
    expect(await worlds.push(world, a, eventId)).toMatchObject({ kind: "waiting" });

    a.fake.putEvent("work", lunch("lunch"));
    a.fake.putEvent("work", remoteEvent("more", { name: "More", date: "2026-12-21" }));
    const stop = () => Promise.reject(new Error("The process ended"));
    await expect(
      runAccountSyncPass(pool, a.tenantId, a.accountId, a.fake, { batchEvents: 1, afterBatch: stop }),
    ).rejects.toThrow("The process ended");
    expect(await worlds.heldCopies(a)).toEqual([]);
    await worlds.settle(world, [a]);

    expect(a.fake.event("work", "lunch").fields.place).toBe("Roof");
    expect(await worlds.isCancelled(eventId)).toBe(false);
  });
});

describe("while the deletion is held", () => {
  it("the trash of a day waits, and is settled with the cancellation", async () => {
    const { world, seriesId } = await sharedSeries();
    const { a, owner } = world;
    const { item } = await worlds.openOccurrence(world, owner, seriesId, DAY);
    a.fake.deleteEvent("work", "weekly");
    await worlds.pass(a);
    await worlds.trash(world, owner, item.id);
    expect(await worlds.push(world, a, item.id)).toEqual({ kind: "waiting", code: "remoteEventGone" });
    await worlds.settle(world, [a]);

    expect(await worlds.isCancelled(seriesId)).toBe(true);
    expect((await worlds.pushes(world)).filter(({ status }) => status === "pending")).toEqual([]);
    expect(await toldIn(world)).toEqual([]);
  });

  it("every change waits without a call, an attempt or a sync, and reaches the new source", async () => {
    const { world, seriesId } = await sharedSeries();
    const { a, owner } = world;
    const { item: changed } = await worlds.openOccurrence(world, owner, seriesId, DAY);
    const { item: trashed } = await worlds.openOccurrence(world, owner, seriesId, LATER);
    a.fake.deleteEvent("work", "weekly");
    await worlds.pass(a);
    await worlds.edit(world, owner, seriesId, { place: "Roof" });
    await worlds.edit(world, owner, changed.id, { place: "Attic" });
    await worlds.trash(world, owner, trashed.id);
    const effects = async () => ({
      writes: a.fake.writes.length,
      lists: a.fake.listCalls,
      syncs: await queuedAccountSyncs(admin, a.tenantId),
      attempts: (
        await admin.query("SELECT DISTINCT attempts FROM bound_event_push_state WHERE tenant_id = $1", [world.space])
      ).rows,
    });
    const before = await effects();
    expect(before.attempts).toEqual([{ attempts: 0 }]);

    for (const id of [seriesId, changed.id, trashed.id]) {
      for (let pushes = 0; pushes < 10; pushes += 1) {
        expect(await worlds.push(world, a, id)).toEqual({ kind: "waiting", code: "remoteEventGone" });
      }
    }
    expect(await effects()).toEqual(before);

    a.fake.putEvent("other", weekly("moved", {}, { icalUid: "weekly@provider.example" }));
    await worlds.settle(world, [a]);
    expect(await worlds.active(world, seriesId)).toEqual(["a other sourceOfTruth"]);
    expect(a.fake.event("other", "moved").fields.place).toBe("Roof");
    const days = a.fake.events("other").filter((event) => event.seriesRemoteId === "moved");
    expect(days.map(({ fields }) => [fields.date, fields.place])).toEqual([[DAY, "Attic"]]);
    expect(await shown(world)).toEqual(["12-02 09:00", "12-09 09:00", "12-23 09:00", "12-30 09:00"]);
    expect(a.fake.event("other", "moved").fields.exceptionDates).toEqual([`${LATER}T09:00`]);
    expect(await toldIn(world)).toEqual([]);
  });

  it("the trash of the Event ends its bindings and the mark, and a restore brings a live Event", async () => {
    const { world, eventId } = await sharedLunch();
    const { a, owner } = world;
    a.fake.deleteEvent("work", "lunch");
    await worlds.pass(a);
    await worlds.trash(world, owner, eventId);
    expect(await worlds.push(world, a, eventId)).toEqual({ kind: "sent", operation: "delete" });
    expect(await worlds.active(world, eventId)).toEqual([]);
    expect(await worlds.boundStates(a)).toEqual([]);

    await worlds.restore(world, owner, eventId);
    await worlds.settle(world, [a]);
    expect(await worlds.stored(eventId)).toMatchObject({ deleted: false });
    expect(await worlds.isCancelled(eventId)).toBe(false);
    expect(await worlds.personalEventCount(a, "Lunch")).toBe(0);
  });

  it("the calendar goes, and another member's copy takes over", async () => {
    const { world, eventId } = await sharedLunch();
    const { a, b } = world;
    b.fake.putEvent("work", lunch("lunch-b"));
    await worlds.pass(b);
    a.fake.deleteEvent("work", "lunch");
    await worlds.pass(a);
    a.fake.removeCalendar("work");
    await worlds.settle(world, [a, b]);

    expect(await worlds.isCancelled(eventId)).toBe(false);
    expect(await worlds.active(world, eventId)).toEqual(["b work sourceOfTruth"]);
    expect(await worlds.boundStates(a)).toEqual([]);
  });

  const viewer = (world: BoundWorld) =>
    changeSpaceMemberRole(pool, {
      actorUserId: world.owner.userId,
      spaceId: world.space,
      memberUserId: world.a.userId,
      role: "viewer",
    });
  const leaves = (world: BoundWorld) => leaveSpace(pool, world.space, world.a.userId);
  it.each([
    { what: "becomes a viewer", end: viewer, again: false, bound: [], personal: 0 },
    // As any copy of a viewer's.
    { what: "becomes a viewer", end: viewer, again: true, bound: ["a work observer"], personal: 0 },
    { what: "leaves", end: leaves, again: false, bound: [], personal: 0 },
    { what: "leaves", end: leaves, again: true, bound: [], personal: 1 },
  ])(
    "the member $what, and the event is theirs again only when it is there: $again",
    async ({ end, again, bound, personal }) => {
      const { world, eventId } = await sharedLunch();
      const { a } = world;
      a.fake.deleteEvent("work", "lunch");
      await worlds.pass(a);
      await runAsSystem("test", () => end(world));
      if (again) a.fake.putEvent("work", lunch("lunch"));
      await worlds.settle(world, [a]);

      expect(await worlds.isCancelled(eventId)).toBe(false);
      expect(await worlds.active(world, eventId)).toEqual(bound);
      expect(await worlds.boundStates(a)).toHaveLength(bound.length);
      expect(await worlds.personalEventCount(a, "Lunch")).toBe(personal);
    },
  );

  it("nothing of it, of its UID or of the member's other copies is shown to anyone else", async () => {
    const { world, eventId } = await sharedLunch();
    const { a, b, owner } = world;
    b.fake.putEvent("work", lunch("lunch-b"));
    await worlds.pass(b);
    const other = await worlds.joinedWorld(a);
    const otherId = await worlds.attachRemote(other, other.b, lunch("elsewhere", { name: "Elsewhere" }));
    const seen = async () =>
      JSON.stringify([
        await worlds.readBindings(world, owner, eventId),
        await worlds.readBindings(world, b, eventId),
        await worlds.readBindings(other, other.owner, otherId),
        await worlds.timeline(world, owner, FROM, TO),
        await worlds.timeline(other, other.b, FROM, TO),
      ]);
    const before = await seen();
    a.fake.deleteEvent("work", "lunch");
    a.fake.putEvent("feed", lunch("copied", { name: "Copied" }, "copied@provider.example"));
    await worlds.pass(a);

    expect(await worlds.heldCopies(a)).toEqual(["lunch"]);
    expect(await seen()).toBe(before);
    expect(before).not.toContain(LUNCH_UID);
  });
});

it.each([
  { listed: false, what: "is told nothing of the event" },
  { listed: true, what: "listed it before" },
])("decides a deletion that a push finds while a pass is on its way that $what", async ({ listed }) => {
  const { world, seriesId } = await sharedSeries();
  const { a, owner } = world;
  await worlds.edit(world, owner, seriesId, { place: "Roof" });
  if (listed) await worlds.forgetCursors(a);
  else a.fake.deleteEvent("work", "weekly");
  let pushes = 0;
  const registry = withoutDeletions(a.fake, async () => {
    if (pushes > 0) return;
    pushes += 1;
    if (listed) a.fake.deleteEvent("work", "weekly");
    const pushed = await runDetachedAsSystem("test", () => worlds.push(world, a, seriesId));
    expect(pushed).toEqual({ kind: "waiting", code: "remoteEventGone" });
  });
  await runAccountSyncPass(pool, a.tenantId, a.accountId, { registry: () => registry });
  expect(await worlds.heldCopies(a)).toEqual(["weekly"]);

  vi.spyOn(a.fake, "registry").mockReturnValue(registry);
  await worlds.settle(world, [a]);
  expect(await worlds.isCancelled(seriesId)).toBe(true);
  expect(await toldIn(world)).toEqual([seriesId]);
});

it("follows the copies of two Events of one UID to another account, the deletions read first", async () => {
  const { world, eventId } = await sharedLunch([lunch("twin")]);
  const { a } = world;
  const joined = await worlds.joinedWorld(a);
  const otherId = await worlds.attach(joined, a, await syncedEventId(admin, a.tenantId, "twin"));
  const second = await worlds.secondAccount(a, "second");
  clear(a, "work");
  clear(a, "spare");
  await worlds.pass(a);
  for (const id of ["moved", "moved-twin"]) second.fake.putEvent("second", lunch(id));
  await worlds.settle([world, joined], [a, second]);

  for (const [of, id] of [[world, eventId] as const, [joined, otherId] as const]) {
    expect(await worlds.isCancelled(id)).toBe(false);
    expect(await worlds.active(of, id)).toEqual(["a second sourceOfTruth"]);
  }
  expect(await worlds.personalEventCount(a, "Lunch")).toBe(0);
});
