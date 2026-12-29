// The guests of a space Event that follows members' calendars: who may invite and remove through the space, whose
// account the change goes through, and what waits for it, with a fake provider per member that records its calls.
import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { runAsSystem, runInTenant } from "@alldots/shared";
import {
  createChangeEventInviteesRouteHandler,
  createEventAttendanceRouteHandler,
} from "../calendar/eventAttendanceRouteHandlers.js";
import { putEventCalendarFacts } from "../calendar/eventCalendarFactsStore.js";
import { logger } from "../calendar/logger.js";
import { CalendarSyncProviderError } from "../calendar/sync/adapter.js";
import { AttendeesChangeEventNotSyncedError } from "../calendar/sync/attendeesChangeJob.js";
import { handleCalendarBoundAttendeesChangeTask } from "../calendar/sync/boundAttendeesChangeJob.js";
import { handleCalendarAccountCleanupTask } from "../calendar/sync/calendarAccountCleanupJob.js";
import { removeMailbox } from "../mail/mailboxRemoval.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { changeSpaceMemberRole, leaveSpace, removeSpaceMember } from "../tenancy/spaceMembers.js";
import { adaptersOf, remoteEvent, runQueuedPairingJobs } from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import { queuedJobs } from "../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

const ME = { email: "me@example.test", name: null, role: null, status: "needsAction" };
const BOSS = { email: "boss@example.test", name: "Boss", role: null, status: "accepted" };
const GUEST = { email: "guest@example.test", name: "Guest", role: null, status: "accepted" };
const NEW = "new@example.test";
const ADD = { add: [{ email: NEW }] };
const REMOVE = { remove: [GUEST.email] };
const TASK: string = CORE_TASK_NAMES.CALENDAR_BOUND_ATTENDEES_CHANGE;

let admin: Pool;
let pool: Pool;
let kit: ReturnType<typeof boundEventWorlds>;

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  kit = boundEventWorlds(admin, pool);
});

beforeEach(async () => {
  await dropJobs();
});

afterAll(async () => {
  await pool?.end();
  await admin?.end();
});

type Meeting = "open" | "guestsInvited" | "organizedByOthers" | "readOnlyCalendar";

const WHO = {
  open: {},
  guestsInvited: { organizer: ME, attendees: [GUEST] },
  organizedByOthers: { organizer: BOSS, attendees: [ME, GUEST] },
  readOnlyCalendar: {},
} as const;

const meeting = (kind: Meeting, extra: Parameters<typeof remoteEvent>[2] = {}, rule?: string) =>
  remoteEvent(
    "meeting",
    {
      name: "Planning",
      date: "2027-01-07",
      timeFrom: "10:00",
      timeZone: "Europe/Prague",
      ...(rule === undefined ? {} : { recurrenceRule: rule }),
    },
    { ...(WHO[kind] as Parameters<typeof remoteEvent>[2]), ...extra },
  );

interface Shared {
  world: BoundWorld;
  eventId: string;
}

/** An Event `a` attached, whose copy `b` holds too, and whose meeting then became of `kind` at the provider. */
async function shared(kind: Meeting = "guestsInvited", rule?: string): Promise<Shared> {
  const world = await kit.newWorld();
  const eventId = await kit.attachRemote(world, world.a, meeting("open", {}, rule));
  world.b.fake.putEvent("work", meeting("open", {}, rule));
  await kit.settle(world, [world.a, world.b]);
  for (const person of [world.a, world.b]) {
    person.fake.putEvent("work", meeting(kind, { etag: '"meeting-2"' }, rule));
  }
  await kit.settle(world, [world.a, world.b]);
  if (kind === "readOnlyCalendar") {
    // Only the move of a project locks an Event for its read-only calendar, which no attach takes.
    await kit.inTenant(world.space, (client) =>
      putEventCalendarFacts(client, eventId, { lock: "readOnlyCalendar", organizer: null, attendees: [] }),
    );
  }
  return { world, eventId };
}

const peopleOf = (world: BoundWorld) => [world.owner, world.a, world.b];

const attendance = async (world: BoundWorld, person: Person, eventId: string) =>
  (
    await kit.as(world, person, () =>
      createEventAttendanceRouteHandler(pool)({ params: { id: eventId }, identity: { user: { id: person.userId } } }),
    )
  ).body;

const invite = (world: BoundWorld, person: Person, eventId: string, body: unknown = ADD) =>
  kit.as(world, person, () =>
    createChangeEventInviteesRouteHandler(pool)({
      params: { id: eventId },
      body,
      identity: { user: { id: person.userId } },
    }),
  );

const jobs = async () => (await queuedJobs(admin)).filter((job) => job.task === TASK);

const dropJobs = () =>
  admin.query(
    `DELETE FROM graphile_worker._private_jobs WHERE task_id IN
       (SELECT id FROM graphile_worker._private_tasks WHERE identifier = $1)`,
    [TASK],
  );

/** Runs the queued changes as the worker does on their last attempt, and answers what each came to. */
async function runChanges(world: BoundWorld, options: { isFinalAttempt?: boolean } = { isFinalAttempt: true }) {
  const results = [];
  for (const { payload } of await jobs()) {
    results.push(
      await runInTenant(world.space, () =>
        handleCalendarBoundAttendeesChangeTask(pool, payload, {
          adapters: adaptersOf(peopleOf(world)),
          ...options,
        }),
      ),
    );
  }
  await dropJobs();
  return results;
}

/** Who had a change of guests made through their account, a call each. */
const callers = (world: BoundWorld) =>
  (["owner", "a", "b"] as const).flatMap((name) => world[name].fake.attendeeChanges.map(() => name));

const addressesOf = async (world: BoundWorld, person: Person, eventId: string) =>
  (await attendance(world, person, eventId)).attendees.map(({ email }) => email).sort();

/** What a binding knows of its copy's calendar, which the fake accounts, all of one address, cannot differ in. */
const setCalendarAddresses = (world: BoundWorld, person: Person, addresses: string[]) =>
  admin.query("UPDATE member_calendar_addresses SET addresses = $3 WHERE tenant_id = $1 AND user_id = $2", [
    world.space,
    person.userId,
    addresses,
  ]);

const rowsOfBindings = async (world: BoundWorld, eventId: string) =>
  (
    await admin.query<{ id: string; user_id: string; role: string; writable: boolean; merged: boolean }>(
      "SELECT id, user_id, role, writable, merged FROM space_event_bindings WHERE tenant_id = $1 AND event_id = $2 ORDER BY id",
      [world.space, eventId],
    )
  ).rows;

async function setBindings(rows: Awaited<ReturnType<typeof rowsOfBindings>>): Promise<void> {
  // Sources last: an Event has at most one.
  const ordered = [...rows].sort((x, y) => Number(x.role === "sourceOfTruth") - Number(y.role === "sourceOfTruth"));
  await admin.query("UPDATE space_event_bindings SET role = 'observer' WHERE id = ANY($1::uuid[])", [
    rows.map(({ id }) => id),
  ]);
  for (const { id, role, writable, merged } of ordered) {
    await admin.query("UPDATE space_event_bindings SET role = $2, writable = $3, merged = $4 WHERE id = $1", [
      id,
      role,
      writable,
      merged,
    ]);
  }
}

describe("who may change the guests of a space Event", () => {
  const variants = [
    "source",
    "writable observer",
    "read-only observer",
    "observer of another UID",
    "attendee",
    "mirror",
    "none",
    "viewer",
  ] as const;
  type Variant = (typeof variants)[number];
  /** The variants the rule of the Event's calendar lets change it. */
  const BOTH: readonly Variant[] = ["source", "writable observer"];

  /**
   * `b`'s calendar is the organizer's own, or not. Of a meeting others organize, the own calendar is the organizer's
   * only for a copy whose account has its address.
   */
  const cells: readonly [Meeting, boolean, readonly Variant[]][] = [
    ["open", true, BOTH],
    ["guestsInvited", true, BOTH],
    ["guestsInvited", false, ["source"]],
    ["organizedByOthers", true, BOTH],
    ["organizedByOthers", false, []],
    ["readOnlyCalendar", true, BOTH],
    ["readOnlyCalendar", false, BOTH],
  ];

  it.each(cells)("of a %s Event, organizer's own calendar %s", async (kind, ownCalendar, allowed) => {
    const { world, eventId } = await shared(kind);
    if (kind === "organizedByOthers" && ownCalendar) {
      // `b` is the organizer: their copy and their account have the organizer's address.
      await admin.query(
        `UPDATE items SET properties = jsonb_set(properties, '{addresses}', to_jsonb($2::text))
          WHERE id = $1`,
        [world.b.accountId, BOSS.email],
      );
      await setCalendarAddresses(world, world.b, [BOSS.email]);
    } else {
      await setCalendarAddresses(world, world.b, [ownCalendar ? ME.email : "other@example.test"]);
    }
    const original = await rowsOfBindings(world, eventId);
    const mine = original.find((row) => row.user_id === world.b.userId);
    expect(mine?.role).toBe("observer");

    for (const variant of variants) {
      const person: Person = variant === "viewer" ? { ...world.b, role: "viewer" } : world.b;
      const rows = original.map((row) =>
        row.user_id !== world.b.userId
          ? { ...row, role: variant === "source" ? "observer" : row.role }
          : {
              ...row,
              role: variant === "source" ? "sourceOfTruth" : variant === "attendee" ? "attendee" : "observer",
              writable: variant !== "read-only observer",
              merged: variant === "observer of another UID",
              ...(variant === "mirror" ? { role: "mirror" } : {}),
            },
      );
      // A mirror is the Event's source, so the other member's copy gives way to it.
      await setBindings(
        variant === "mirror"
          ? rows.map((row) => (row.user_id === world.b.userId ? row : { ...row, role: "observer" }))
          : rows,
      );
      await admin.query(
        `UPDATE space_event_bindings SET state = $3, ended_at = CASE WHEN $3 = 'ended' THEN now() END
          WHERE tenant_id = $1 AND user_id = $2`,
        [world.space, world.b.userId, variant === "none" ? "ended" : "active"],
      );
      await admin.query("UPDATE tenant_memberships SET role = $3 WHERE tenant_id = $1 AND user_id = $2", [
        world.space,
        world.b.userId,
        variant === "viewer" ? "viewer" : "editor",
      ]);
      const may = allowed.includes(variant);
      const cell = `${kind}/${ownCalendar}/${variant}`;
      expect(await attendance(world, person, eventId), cell).toMatchObject({ canInvite: may, canRemove: may });

      for (const body of [ADD, REMOVE]) {
        const before = await rowsOfBindings(world, eventId);
        if (may) {
          await expect(invite(world, person, eventId, body), cell).resolves.toMatchObject({ status: 202 });
          expect(await jobs(), cell).toHaveLength(1);
          await dropJobs();
          await setBindings(before);
        } else {
          const lockRefuses = kind !== "open";
          await expect(invite(world, person, eventId, body), cell).rejects.toMatchObject({
            code: lockRefuses ? "calendar_event_locked" : "conflict",
          });
          expect(await rowsOfBindings(world, eventId), cell).toEqual(before);
          expect(await jobs(), cell).toEqual([]);
        }
      }
    }
    expect(callers(world)).toEqual([]);
  });

  it("answers each right on its own for a guest the provider lets invite", async () => {
    const { world, eventId } = await shared("organizedByOthers");
    await admin.query(
      `UPDATE mail_account_sync_state SET sync_mode = 'gmail_api', granted_scopes = ARRAY[$2]
        WHERE item_id = $1`,
      [world.b.accountId, "https://www.googleapis.com/auth/calendar"],
    );
    await setCalendarAddresses(world, world.b, [BOSS.email]);
    expect(await attendance(world, world.b, eventId)).toMatchObject({ canInvite: true, canRemove: false });
    await expect(invite(world, world.b, eventId, REMOVE)).rejects.toMatchObject({ code: "conflict" });
    await expect(invite(world, world.b, eventId, { ...ADD, ...REMOVE })).rejects.toMatchObject({ code: "conflict" });
    expect(await jobs()).toEqual([]);
    await expect(invite(world, world.b, eventId)).resolves.toMatchObject({ status: 202 });
  });

  it("gives an editor without a binding nothing for the switch of the source's member", async () => {
    const { world, eventId } = await shared("open");
    await kit.writeThrough(world, world.a, true);

    expect(await attendance(world, world.owner, eventId)).toMatchObject({ canInvite: false, canRemove: false });
    await expect(invite(world, world.owner, eventId)).rejects.toMatchObject({ code: "conflict" });
    expect(await jobs()).toEqual([]);
  });

  it("refuses a change of one occurrence of an Event that does not repeat", async () => {
    const { world, eventId } = await shared();

    await expect(invite(world, world.a, eventId, { ...ADD, onlyOccurrence: true })).rejects.toMatchObject({
      name: "ValidationError",
    });
  });
});

describe("a change of guests from the project", () => {
  it.each([
    ["invites a guest", ADD, [GUEST.email, NEW]],
    ["removes a guest", REMOVE, []],
  ])("%s through the source member's own account, and every member sees it", async (_what, body, expected) => {
    const world = await kit.newWorld();
    // The owner's own meeting, attached by the owner.
    const eventId = await kit.attachRemote(world, world.owner, meeting("guestsInvited"));

    await expect(invite(world, world.owner, eventId, body)).resolves.toEqual({ status: 202, body: { queued: true } });
    expect(await runChanges(world)).toEqual([{ kind: "changed" }]);

    expect(callers(world)).toEqual(["owner"]);
    await kit.settle(world, [world.owner]);
    for (const person of peopleOf(world)) expect(await addressesOf(world, person, eventId)).toEqual(expected);
    expect((await queuedJobs(admin)).filter((job) => /mail|invitation/i.test(job.task))).toEqual([]);
  });

  it("changes one day of a series", async () => {
    const { world, eventId } = await shared("guestsInvited", "FREQ=WEEKLY;BYDAY=TH");

    await invite(world, world.a, `${eventId}@2027-01-14`, { ...ADD, onlyOccurrence: true });
    await runChanges(world);

    expect(world.a.fake.attendeeChanges.map(({ change }) => change.occurrence)).toEqual([
      { recurrenceId: "2027-01-14T10:00", timeZone: "Europe/Prague" },
    ]);
  });

  it("locks an open Event for every member once its first guest arrives", async () => {
    const { world, eventId } = await shared("open");

    await invite(world, world.a, eventId);
    await runChanges(world);
    await kit.settle(world, [world.a]);

    for (const person of peopleOf(world)) {
      expect((await kit.readBindings(world, person, eventId)).lock).toBe("guestsInvited");
    }
  });

  it("makes a writable copy that may invite the source before the job runs, and calls only its account", async () => {
    const { world, eventId } = await shared();

    await invite(world, world.b, eventId);
    expect(await kit.active(world, eventId)).toEqual(["a work observer", "b work sourceOfTruth"]);
    await runChanges(world);

    expect(callers(world)).toEqual(["b"]);
  });

  it("waits for an Event the source's push has yet to create at the provider", async () => {
    const { world, eventId } = await shared();
    await invite(world, world.a, eventId);
    // Raw SQL: what the account holds of an Event that its push has not sent yet.
    await admin.query("DELETE FROM bound_event_remote_state WHERE tenant_id = $1", [world.a.tenantId]);
    const [job] = await jobs();
    const payload = job!.payload;
    const run = (isFinalAttempt: boolean) =>
      runInTenant(world.space, () =>
        handleCalendarBoundAttendeesChangeTask(pool, payload, {
          adapters: adaptersOf(peopleOf(world)),
          isFinalAttempt,
        }),
      );

    await expect(run(false)).rejects.toThrow(AttendeesChangeEventNotSyncedError);
    await expect(run(true)).resolves.toEqual({ kind: "failed", reason: "eventNotSynced" });
    await dropJobs();
  });

  it("is retried after a failed call, and given up on the last attempt", async () => {
    const { world, eventId } = await shared();
    await invite(world, world.a, eventId);
    world.a.fake.failNextWrite = new CalendarSyncProviderError("providerUnavailable", "no");

    await expect(runChanges(world, { isFinalAttempt: false })).rejects.toThrow(CalendarSyncProviderError);
    await expect(invite(world, world.b, eventId)).rejects.toMatchObject({ code: "conflict" });
    world.a.fake.failNextWrite = new CalendarSyncProviderError("providerUnavailable", "no");
    expect(await runChanges(world)).toMatchObject([{ kind: "failed" }]);
    await expect(invite(world, world.b, eventId)).resolves.toMatchObject({ status: 202 });
  });
});

describe("a change that waits", () => {
  const endings = [
    ["leaves", (world: BoundWorld) => runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId))],
    [
      "is removed",
      (world: BoundWorld) =>
        runAsSystem("test", () =>
          removeSpaceMember(pool, {
            spaceId: world.space,
            actorUserId: world.owner.userId,
            memberUserId: world.a.userId,
          }),
        ),
    ],
    [
      "becomes a viewer",
      (world: BoundWorld) =>
        runAsSystem("test", () =>
          changeSpaceMemberRole(pool, {
            spaceId: world.space,
            actorUserId: world.owner.userId,
            memberUserId: world.a.userId,
            role: "viewer",
          }),
        ),
    ],
    [
      "disconnects the account",
      async (world: BoundWorld) => {
        await runInTenant(world.a.tenantId, () =>
          removeMailbox(pool, world.a.accountId, { queueAffinity: createActionQueueAffinity() }),
        );
        await runInTenant(world.a.tenantId, () =>
          handleCalendarAccountCleanupTask(pool, { accountItemId: world.a.accountId }),
        );
      },
    ],
  ] as const;

  it.each(endings)("reaches no account when its member %s and a successor takes over", async (_what, end) => {
    const { world, eventId } = await shared();
    await invite(world, world.a, eventId);
    const [job] = await jobs();
    expect(Object.keys(job!.payload as object).sort()).toEqual(["add", "bindingId", "eventItemId", "remove", "userId"]);

    await end(world);
    await runQueuedPairingJobs(admin, pool, world.space);
    expect(await kit.active(world, eventId)).toEqual(["b work sourceOfTruth"]);
    const warned = vi.spyOn(logger, "warn");
    expect(await runChanges(world)).toEqual([{ kind: "failed", reason: "notAllowed" }]);

    expect(callers(world)).toEqual([]);
    const lines = JSON.stringify(warned.mock.calls);
    warned.mockRestore();
    for (const secret of ["s3cret", world.a.accountId, NEW]) expect(lines).not.toContain(secret);
    const calendars = await admin.query<{ calendar_item_id: string }>(
      "SELECT calendar_item_id FROM calendar_remote_state WHERE tenant_id = $1",
      [world.a.tenantId],
    );
    for (const { calendar_item_id: id } of calendars.rows) expect(lines).not.toContain(id);
  });

  it.each(["guestsInvited", "open"] as const)(
    "refuses another member who would take the source of a %s Event, until it is sent",
    async (kind) => {
      const { world, eventId } = await shared(kind);
      await invite(world, world.a, eventId);
      const before = await rowsOfBindings(world, eventId);

      await expect(invite(world, world.b, eventId)).rejects.toMatchObject({ code: "conflict" });
      // The source goes on changing the Event.
      await expect(invite(world, world.a, eventId, REMOVE)).resolves.toMatchObject({ status: 202 });
      if (kind === "guestsInvited") {
        await expect(kit.edit(world, world.b, eventId, { timeFrom: "08:00" })).rejects.toMatchObject({
          code: "conflict",
        });
      }
      expect(await rowsOfBindings(world, eventId)).toEqual(before);
      expect(await jobs()).toHaveLength(2);

      await runChanges(world);
      await expect(invite(world, world.b, eventId)).resolves.toMatchObject({ status: 202 });
    },
  );

  it("lets the source change guests while their own push waits, and refuses a member who would take over", async () => {
    const { world, eventId } = await shared();
    await kit.edit(world, world.a, eventId, { timeFrom: "09:00" });
    expect(await kit.pushes(world)).toMatchObject([{ status: "pending" }]);
    const before = await rowsOfBindings(world, eventId);

    await expect(invite(world, world.b, eventId)).rejects.toMatchObject({ code: "conflict" });
    expect(await rowsOfBindings(world, eventId)).toEqual(before);
    expect(await jobs()).toEqual([]);
    await expect(invite(world, world.a, eventId)).resolves.toMatchObject({ status: 202 });
    await dropJobs();
  });

  it("is not seen by another space with an Event of the same UID and account address", async () => {
    const mine = await shared();
    const other = await shared();
    await invite(mine.world, mine.world.a, mine.eventId);

    await expect(invite(other.world, other.world.a, mine.eventId)).rejects.toMatchObject({ name: "NotFoundError" });
    await runChanges(mine.world);
    expect(callers(other.world)).toEqual([]);
    await kit.settle(other.world, [other.world.a]);
    expect(await addressesOf(other.world, other.world.a, other.eventId)).toEqual([GUEST.email]);
  });
});
