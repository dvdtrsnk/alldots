import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  createChangeEventInviteesRouteHandler,
  createRespondToEventAttendanceRouteHandler,
} from "../calendar/eventAttendanceRouteHandlers.js";
import { handleCalendarMergeProposalsTask } from "../calendar/calendarMergeProposalsJob.js";
import { formatOccurrenceId } from "../calendar/eventOccurrenceId.js";
import { CalendarSyncProviderError, CalendarSyncWriteUnsupportedError } from "../calendar/sync/adapter.js";
import { handleCalendarAttendeesChangeTask } from "../calendar/sync/attendeesChangeJob.js";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import { getEventPushState, recordEventPushOutcome } from "../calendar/sync/eventPushStore.js";
import { handleCalendarInvitationRespondTask } from "../calendar/sync/invitationRespondJob.js";
import { handleCalendarSpaceEventPairingTask } from "../calendar/sync/spaceEventPairingJob.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { requireAffectedRows, withTransaction } from "../db/pool.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { activateMembership, endMembership } from "../tenancy/membershipsStore.js";
import { createSpace } from "../tenancy/createSpace.js";
import {
  runQueuedMergeProposalJobs,
  runQueuedPairingJobs,
  syncedEventId,
} from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { openSeriesDay } from "../testSupport/seriesDayFixture.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// A member's personal copy of a space Event while their provider has not got something they sent: it stays personal,
// whichever way it would be paired, and is paired once the provider has it. `b`'s copy is a weekly series with an
// exception on 9 December; `a` shares the same series.

pinServerDay("2026-12-01");

const UID = "weekly@provider.example";
const OWN_UID = "own-weekly@provider.example";
const DAY = "2026-12-09";
const NEXT_DAY = "2026-12-16";
const USER = { writerKind: "user" } as const;
const ORGANIZER = { email: "boss@example.test", name: "Boss", role: "CHAIR", status: "ACCEPTED" };
/** The address of every fixture account. */
const ME = { email: "me@example.test", name: "Me", role: "REQ-PARTICIPANT", status: "NEEDS-ACTION" };
const INVITED = { organizer: ORGANIZER, attendees: [ORGANIZER, ME] };
const NOT_PAIRABLE = { status: 409, code: "event_not_mergeable", details: { reason: "notPairable" } };
const UNAVAILABLE = () => new CalendarSyncProviderError("providerUnavailable");

let admin: Pool;
let pool: Pool;
let chokePoint: ChokePoint;
let worlds: ReturnType<typeof boundEventWorlds>;

const PATHS = ["another member shares the event", "the member joins the space", "the member accepts a merge"] as const;
type Path = (typeof PATHS)[number];

interface Copy {
  world: BoundWorld;
  b: Person;
  path: Path;
  /** The personal series and its exception. */
  seriesId: string;
  exceptionId: string;
  /** Lets `b`'s copy meet the space Event by the path; answers the Event and what refused an accepted merge. */
  pair: () => Promise<{ eventId: string; refusal: unknown }>;
}

/** `b`'s copy before it met the space Event by `path`; `extra`: what its provider says of it besides its fields. */
async function copyFor(path: Path, extra: Partial<typeof INVITED> = {}): Promise<Copy> {
  const world = await worlds.newWorld();
  const { a, b } = world;
  const isMerge = path === "the member accepts a merge";
  const icalUid = isMerge ? OWN_UID : UID;
  b.fake.putEvent("work", weekly("copy", {}, { icalUid, ...extra }));
  b.fake.putEvent("work", exceptionOf("copy", DAY, {}, { icalUid, ...extra }));
  await worlds.pass(b);
  const share = () => worlds.attachRemote(world, a, weekly("weekly"), { others: [exceptionOf("weekly", DAY)] });
  const personal = {
    seriesId: await syncedEventId(admin, b.tenantId, "copy"),
    exceptionId: await syncedEventId(admin, b.tenantId, `copy-${DAY}`),
  };
  const setMember = (isMember: boolean) =>
    runAsSystem("test", () =>
      withTransaction(pool, (client) =>
        isMember
          ? activateMembership(client, world.space, b.userId, "editor")
          : endMembership(client, world.space, b.userId, "left"),
      ),
    );

  if (path === "another member shares the event") {
    const pair = async () => {
      const eventId = await share();
      await runQueuedPairingJobs(admin, pool, world.space);
      return { eventId, refusal: null };
    };
    return { world, b, path, ...personal, pair };
  }
  if (path === "the member joins the space") {
    await setMember(false);
    const eventId = await share();
    const pair = async () => {
      await setMember(true);
      await runInTenant(world.space, () => handleCalendarSpaceEventPairingTask(pool, { userId: b.userId }));
      return { eventId, refusal: null };
    };
    return { world, b, path, ...personal, pair };
  }
  const eventId = await share();
  await runQueuedPairingJobs(admin, pool, world.space);
  await runQueuedMergeProposalJobs(admin, pool, b.tenantId);
  const pair = async () => ({
    eventId,
    refusal: await worlds.acceptMerge(b, eventId).then(
      () => null,
      (error: unknown) => error,
    ),
  });
  return { world, b, path, ...personal, pair };
}

const inTenantOf = <T>(person: Person, fn: () => Promise<T>): Promise<T> => runInTenant(person.tenantId, fn);

async function eventsDatabaseOf(person: Person): Promise<string> {
  const events = await worlds.inTenant(person.tenantId, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID));
  if (events === null) throw new Error("The tenant has no Events database");
  return events.id;
}

const edit = async (person: Person, itemId: string, propertiesPatch: Record<string, unknown>) => {
  const databaseId = await eventsDatabaseOf(person);
  return inTenantOf(person, () =>
    chokePoint.updateItem({ databaseId, itemId, propertiesPatch }, person.userId, person.userId, USER),
  );
};

const trash = async (person: Person, itemId: string) => {
  const databaseId = await eventsDatabaseOf(person);
  return inTenantOf(person, () => chokePoint.softDeleteItem(databaseId, itemId, person.userId, USER));
};

const push = (person: Person, eventItemId: string) =>
  inTenantOf(person, () => handleCalendarEventPushTask(pool, { eventItemId }, { adapters: person.fake.registry() }));

/** The push meets `failure` at the provider. */
async function failingPush(person: Person, eventItemId: string, failure: Error): Promise<void> {
  person.fake.failNextWrite = failure;
  await push(person, eventItemId).catch((error: unknown) => expect(error).toBe(failure));
}

const pushStatus = async (person: Person, eventItemId: string) =>
  (await worlds.inTenant(person.tenantId, (client) => getEventPushState(client, eventItemId)))?.status ?? null;

const jobRow = z.object({
  id: z.string(),
  key: z.string().nullable(),
  run_at: z.date(),
  payload: z.object({ payload: z.unknown() }),
});

async function jobsOf(person: Person, task: string) {
  const { rows } = await admin.query(
    `SELECT jobs.id::text AS id, jobs.key, jobs.run_at, jobs.payload
       FROM graphile_worker._private_jobs jobs
       JOIN graphile_worker._private_tasks tasks ON tasks.id = jobs.task_id
      WHERE tasks.identifier = $1 AND jobs.payload->>'tenantId' = $2 ORDER BY jobs.id`,
    [task, person.tenantId],
  );
  return z.array(jobRow).parse(rows);
}

/** Whether the job was queued for some minutes later, by the server's pinned clock, not for the time of its insert. */
const isLater = (job: z.infer<typeof jobRow> | undefined) => job?.run_at.getTime() === Date.now() + 3 * 60_000;

/** The queued lookups of the UID of the copy. */
const lookupsOf = async ({ b, seriesId }: Copy) =>
  (await jobsOf(b, CORE_TASK_NAMES.CALENDAR_MERGE_PROPOSALS)).filter(
    (job) => job.key === `calendar-copy-lookup:${seriesId}`,
  );

/**
 * Runs a queued job as the worker does, whose code the tests do not start: the job is locked and counts an attempt
 * while it runs, then leaves the queue, or stays in it when it failed. Answers what it answered or threw.
 */
async function work(id: string, run: () => Promise<unknown>): Promise<unknown> {
  const locked = await admin.query(
    "UPDATE graphile_worker._private_jobs SET locked_at = now(), locked_by = 'test', attempts = attempts + 1 WHERE id = $1",
    [id],
  );
  requireAffectedRows(locked, "queued job");
  try {
    const answer = await run();
    await admin.query("DELETE FROM graphile_worker._private_jobs WHERE id = $1", [id]);
    return answer;
  } catch (error) {
    await admin.query("UPDATE graphile_worker._private_jobs SET locked_at = NULL, locked_by = NULL WHERE id = $1", [
      id,
    ]);
    return error;
  }
}

/** Runs the lookups of the copy's UID; answers how many there were. */
async function lookUp(copy: Copy): Promise<number> {
  const jobs = await lookupsOf(copy);
  for (const job of jobs) {
    const run = () => inTenantOf(copy.b, () => handleCalendarMergeProposalsTask(pool, job.payload.payload));
    expect(await work(job.id, run)).toBeUndefined();
  }
  return jobs.length;
}

/** What the member sent that a job of its own brings to the provider. */
const JOBS = {
  "an answer to the whole series": {
    task: CORE_TASK_NAMES.CALENDAR_INVITATION_RESPOND,
    extra: INVITED,
    send: ({ b, seriesId }: Copy) => respond(b, seriesId, { response: "accepted" }),
    handle: handleCalendarInvitationRespondTask,
    done: { kind: "answered" },
    arrived: ({ b }: Copy) => b.fake.responses,
    arrival: [expect.objectContaining({ remoteId: "copy", response: "accepted" })],
    responseInSpace: "accepted",
  },
  "an answer to one occurrence": {
    task: CORE_TASK_NAMES.CALENDAR_INVITATION_RESPOND,
    extra: INVITED,
    send: ({ b, seriesId }: Copy) =>
      respond(b, formatOccurrenceId(seriesId, NEXT_DAY), { response: "declined", onlyOccurrence: true }),
    handle: handleCalendarInvitationRespondTask,
    done: { kind: "answered" },
    arrived: ({ b }: Copy) => b.fake.responses,
    arrival: [
      expect.objectContaining({
        remoteId: "copy",
        response: "declined",
        occurrence: expect.objectContaining({ recurrenceId: `${NEXT_DAY}T09:00` }),
      }),
    ],
    responseInSpace: null,
  },
  "a change of its guests": {
    task: CORE_TASK_NAMES.CALENDAR_ATTENDEES_CHANGE,
    extra: {},
    send: ({ b, seriesId }: Copy) =>
      inTenantOf(b, () =>
        createChangeEventInviteesRouteHandler(pool)({
          params: { id: seriesId },
          body: { add: [{ email: "guest@example.test" }] },
          identity: { user: { id: b.userId } },
        }),
      ),
    handle: handleCalendarAttendeesChangeTask,
    done: { kind: "changed" },
    arrived: ({ b }: Copy) => b.fake.attendeeChanges,
    arrival: [expect.objectContaining({ remoteId: "copy" })],
    responseInSpace: null,
  },
} as const;
type Sent = keyof typeof JOBS;
const SENT = [
  "an answer to the whole series",
  "an answer to one occurrence",
  "a change of its guests",
] as const satisfies readonly Sent[];

const respond = (b: Person, id: string, body: Record<string, unknown>) =>
  inTenantOf(b, () =>
    createRespondToEventAttendanceRouteHandler(pool)({ params: { id }, body, identity: { user: { id: b.userId } } }),
  );

/** One attempt of the job of `sent`, as the worker makes it. */
async function attempt({ b }: Copy, sent: Sent): Promise<unknown> {
  const { task } = JOBS[sent];
  const handle: (...args: Parameters<typeof handleCalendarInvitationRespondTask>) => Promise<unknown> =
    JOBS[sent].handle;
  const [job, ...others] = await jobsOf(b, task);
  if (job === undefined || others.length > 0) throw new Error("There is not one job on its way");
  return work(job.id, () => inTenantOf(b, () => handle(pool, job.payload.payload, { adapters: b.fake.registry() })));
}

/** `sent` meets a provider that is down once, so its job is retried. */
async function sendWhileProviderIsDown(copy: Copy, sent: Sent): Promise<void> {
  expect(await JOBS[sent].send(copy)).toMatchObject({ status: 202 });
  const failure = UNAVAILABLE();
  copy.b.fake.failNextWrite = failure;
  expect(await attempt(copy, sent)).toBe(failure);
}

const observes = async ({ world }: Copy, eventId: string) =>
  (await worlds.bindings(world, eventId)).filter((binding) => binding.who === "b" && binding.state === "active").length;

const proposalStates = async ({ b }: Copy) => {
  const { rows } = await admin.query<{ state: string }>(
    "SELECT state FROM event_merge_proposals WHERE tenant_id = $1",
    [b.tenantId],
  );
  return rows.map((row) => row.state);
};

/** The copy met the space Event and is still the member's own, an accepted merge refused as `notPairable`. */
async function expectPersonal(copy: Copy, { eventId, refusal }: { eventId: string; refusal: unknown }): Promise<void> {
  const isMerge = copy.path === "the member accepts a merge";
  if (isMerge) expect(refusal).toMatchObject(NOT_PAIRABLE);
  else expect(refusal).toBeNull();
  expect(await proposalStates(copy)).toEqual(isMerge ? ["open"] : []);
  expect(await observes(copy, eventId)).toBe(0);
  expect(await worlds.boundStates(copy.b)).toEqual([]);
  expect((await worlds.stored(copy.seriesId)).deleted).toBe(false);
}

/** The copy follows the space Event, and nothing of it is a personal Event any more. */
async function expectPaired(copy: Copy, eventId: string): Promise<void> {
  expect(await observes(copy, eventId)).toBe(1);
  expect((await worlds.boundStates(copy.b)).map((state) => state.remoteId)).toContain("copy");
  expect(await worlds.personalEventCount(copy.b, "Weekly")).toBe(0);
}

/** What ends the wait of a copy that `pair` left personal: the lookup of its UID, or the member's merge once more. */
async function pairNow(copy: Copy): Promise<void> {
  if (copy.path === "the member accepts a merge") expect((await copy.pair()).refusal).toBeNull();
  else expect(await lookUp(copy)).toBe(1);
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  chokePoint = createChokePoint(pool);
  worlds = boundEventWorlds(admin, pool);
});

afterAll(async () => {
  await pool.end();
});

describe("a copy with a change the provider has not got", () => {
  const PLACE = "My room";

  /** How a push of a change ends without being sent, by its status. */
  const UNSENT = {
    pending: (b: Person, itemId: string) => failingPush(b, itemId, UNAVAILABLE()),
    failed: (b: Person, itemId: string) => failingPush(b, itemId, new CalendarSyncWriteUnsupportedError("refused")),
    // As the push records it after the provider refused each of its attempts.
    conflict: (b: Person, itemId: string) =>
      worlds.inTenant(b.tenantId, async (client) => {
        const state = await getEventPushState(client, itemId);
        await recordEventPushOutcome(client, itemId, state?.desiredRevision ?? 0, {
          status: "conflict",
          errorCode: "remoteConflict",
        });
      }),
  } as const;

  it.each(
    PATHS.flatMap((path) => [
      { path, on: "series", status: "pending" } as const,
      { path, on: "series", status: "failed" } as const,
      { path, on: "exception", status: "pending" } as const,
      { path, on: "exception", status: "conflict" } as const,
    ]),
  )("stays personal with it when $path and the push of the $on is $status, until it is sent", async (row) => {
    const copy = await copyFor(row.path);
    const { b } = copy;
    const itemId = row.on === "series" ? copy.seriesId : copy.exceptionId;
    await edit(b, itemId, { place: PLACE });
    await UNSENT[row.status](b, itemId);

    const met = await copy.pair();

    await expectPersonal(copy, met);
    expect(await pushStatus(b, itemId)).toBe(row.status);
    expect((await worlds.stored(itemId)).properties.place).toBe(PLACE);
    expect(await lookupsOf(copy)).toEqual([]);

    if (row.status !== "pending") await edit(b, itemId, { place: `${PLACE} 2` });
    expect(await push(b, itemId)).toEqual({ kind: "sent", operation: "update" });
    await pairNow(copy);

    await expectPaired(copy, met.eventId);
    const remoteId = row.on === "series" ? "copy" : `copy-${DAY}`;
    expect(b.fake.event("work", remoteId).fields.place).toBe(row.status === "pending" ? PLACE : `${PLACE} 2`);
  });

  it.each(PATHS)("is paired at once when the provider has it: %s", async (path) => {
    const copy = await copyFor(path);
    await edit(copy.b, copy.seriesId, { place: PLACE });
    expect(await push(copy.b, copy.seriesId)).toEqual({ kind: "sent", operation: "update" });

    const { eventId, refusal } = await copy.pair();

    expect(refusal).toBeNull();
    await expectPaired(copy, eventId);
  });

  it("stays personal with a cancelled day whose deletion waits, until it is sent", async () => {
    const copy = await copyFor("another member shares the event");
    const { b, exceptionId } = copy;
    await trash(b, exceptionId);
    await failingPush(b, exceptionId, UNAVAILABLE());

    const met = await copy.pair();

    await expectPersonal(copy, met);
    expect(await pushStatus(b, exceptionId)).toBe("pending");
    expect(await push(b, exceptionId)).toEqual({ kind: "sent", operation: "delete" });
    expect(await lookUp(copy)).toBe(1);
    await expectPaired(copy, met.eventId);
  });

  it("is paired once its push had nothing to send after all", async () => {
    const copy = await copyFor("another member shares the event");
    const { b, seriesId } = copy;
    await edit(b, seriesId, { place: PLACE });
    await edit(b, seriesId, { place: "Room A" });
    const met = await copy.pair();
    await expectPersonal(copy, met);

    await push(b, seriesId);

    expect(await pushStatus(b, seriesId)).toBe("sent");
    expect(b.fake.writes.filter((write) => write.kind === "put")).toEqual([]);
    expect(await lookUp(copy)).toBe(1);
    await expectPaired(copy, met.eventId);
  });

  it("is paired once the change went with an exception the provider set back to the series", async () => {
    const copy = await copyFor("another member shares the event");
    const { b, exceptionId } = copy;
    await edit(b, exceptionId, { place: PLACE });
    const met = await copy.pair();
    await expectPersonal(copy, met);
    b.fake.deleteEvent("work", `copy-${DAY}`);

    expect(await push(b, exceptionId)).toEqual({ kind: "merged", overwritten: ["place"] });

    expect(await pushStatus(b, exceptionId)).toBeNull();
    expect(await lookUp(copy)).toBe(1);
    await expectPaired(copy, met.eventId);
  });

  it("is paired once the change went with a day its series lost", async () => {
    const copy = await copyFor("another member shares the event");
    const { b, seriesId } = copy;
    const dayId = await inTenantOf(b, () => openSeriesDay(pool, seriesId, NEXT_DAY, b.userId));
    await edit(b, dayId, { place: PLACE });
    const met = await copy.pair();
    await expectPersonal(copy, met);

    b.fake.putEvent("work", weekly("copy", { exceptionDates: [`${NEXT_DAY}T09:00`] }, { icalUid: UID }));
    await worlds.pass(b);

    expect(await pushStatus(b, dayId)).toBeNull();
    expect(await lookUp(copy)).toBe(1);
    await expectPaired(copy, met.eventId);
  });

  it("is paired with the event of a second space once it is sent, when the first one's cannot take it", async () => {
    const copy = await copyFor("another member shares the event");
    const { world, b, seriesId } = copy;
    const club = { ...world, space: await createSpace(pool, { ownerUserId: world.owner.userId, name: "Club" }) };
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => activateMembership(client, club.space, b.userId, "editor")),
    );
    await edit(b, seriesId, { place: PLACE });
    const second = await worlds.attachRemote(club, world.owner, weekly("weekly"), {
      others: [exceptionOf("weekly", DAY)],
    });
    // The first space's series has no occurrence for the copy's exception.
    const first = await worlds.attachRemote(world, world.a, weekly("weekly"));
    for (const space of [world.space, club.space]) await runQueuedPairingJobs(admin, pool, space);
    await expectPersonal(copy, { eventId: second, refusal: null });

    expect(await push(b, seriesId)).toEqual({ kind: "sent", operation: "update" });
    expect(await lookUp(copy)).toBe(1);

    expect(await observes(copy, first)).toBe(0);
    await expectPaired({ ...copy, world: club }, second);
  });

  it("gets no merge proposed by the lookup after its push", async () => {
    const copy = await copyFor("the member accepts a merge");
    // Raw SQL: the state before any look for merges, which a pass queues with the copy itself.
    await admin.query("DELETE FROM event_merge_proposals WHERE tenant_id = $1", [copy.b.tenantId]);
    await edit(copy.b, copy.seriesId, { place: PLACE });
    await push(copy.b, copy.seriesId);

    expect(await lookUp(copy)).toBe(1);

    expect(await proposalStates(copy)).toEqual([]);
    await inTenantOf(copy.b, () => handleCalendarMergeProposalsTask(pool, { eventItemIds: [copy.seriesId] }));
    expect(await proposalStates(copy)).toEqual(["open"]);
  });

  it("is looked up after its push only for a member of a space", async () => {
    const lookupsAfterPush = async (path: Path) => {
      const copy = await copyFor(path);
      await edit(copy.b, copy.seriesId, { place: PLACE });
      expect(await push(copy.b, copy.seriesId)).toEqual({ kind: "sent", operation: "update" });
      return (await lookupsOf(copy)).length;
    };

    // Before the pairing `b` is a member by the one path and by the other in no space.
    expect(await lookupsAfterPush("another member shares the event")).toBe(1);
    expect(await lookupsAfterPush("the member joins the space")).toBe(0);
  });
});

describe("a copy with something a job is still bringing to the provider", () => {
  it.each(PATHS.flatMap((path) => SENT.map((sent) => ({ path, sent }))))(
    "stays personal when $path before the retry of $sent, which arrives, and is paired then",
    async ({ path, sent }) => {
      const copy = await copyFor(path, JOBS[sent].extra);
      await sendWhileProviderIsDown(copy, sent);

      const met = await copy.pair();

      await expectPersonal(copy, met);
      expect((await worlds.readAs(copy.world, copy.b, met.eventId)).response ?? null).toBeNull();
      expect(JOBS[sent].arrived(copy)).toEqual([]);

      expect(await attempt(copy, sent)).toEqual(JOBS[sent].done);
      await pairNow(copy);

      expect(JOBS[sent].arrived(copy)).toEqual(JOBS[sent].arrival);
      await expectPaired(copy, met.eventId);
      expect((await worlds.readAs(copy.world, copy.b, met.eventId)).response ?? null).toBe(JOBS[sent].responseInSpace);
    },
  );

  it("is looked up again some minutes later until the job ended, and at once when a push is sent meanwhile", async () => {
    const copy = await copyFor("another member shares the event", INVITED);
    const { world, b, seriesId } = copy;
    await sendWhileProviderIsDown(copy, "an answer to the whole series");
    const met = await copy.pair();
    const [first, ...none] = await lookupsOf(copy);
    expect(none).toEqual([]);
    expect(isLater(first)).toBe(true);

    // Another look at the Event a minute later leaves the time of the waiting lookup as it is.
    vi.setSystemTime(Date.now() + 60_000);
    await runInTenant(world.space, () => handleCalendarSpaceEventPairingTask(pool, { eventId: met.eventId }));
    expect(await lookupsOf(copy)).toEqual([first]);

    // The lookup meets the job again, and the next one is queued while it runs.
    expect(await lookUp(copy)).toBe(1);
    await expectPersonal(copy, met);
    const [second, ...more] = await lookupsOf(copy);
    expect(more).toEqual([]);
    expect(isLater(second)).toBe(true);
    expect(second?.id).not.toBe(first?.id);

    await edit(b, seriesId, { place: "My room" });
    await push(b, seriesId);
    expect((await lookupsOf(copy)).map(isLater)).toEqual([false]);

    expect(await attempt(copy, "an answer to the whole series")).toEqual({ kind: "answered" });
    expect(await lookUp(copy)).toBe(1);
    await expectPaired(copy, met.eventId);
    expect(await lookupsOf(copy)).toEqual([]);
  });

  it.each(
    SENT.flatMap((sent) => [
      { sent, isRunning: true },
      { sent, isRunning: false },
    ]),
  )("counts $sent as on its way in its last attempt only while that runs: $isRunning", async ({ sent, isRunning }) => {
    const copy = await copyFor("another member shares the event", JOBS[sent].extra);
    expect(await JOBS[sent].send(copy)).toMatchObject({ status: 202 });
    const [job] = await jobsOf(copy.b, JOBS[sent].task);
    // Raw SQL: a worker that ends in its last attempt leaves the job like this, and no test ends one.
    const last = await admin.query(
      `UPDATE graphile_worker._private_jobs SET attempts = max_attempts,
                locked_at = CASE WHEN $2 THEN now() END, locked_by = CASE WHEN $2 THEN 'test' END WHERE id = $1`,
      [job?.id, isRunning],
    );
    requireAffectedRows(last, "queued job");

    const met = await copy.pair();

    if (isRunning) await expectPersonal(copy, met);
    else await expectPaired(copy, met.eventId);
    expect(await lookupsOf(copy)).toHaveLength(isRunning ? 1 : 0);
  });
});
