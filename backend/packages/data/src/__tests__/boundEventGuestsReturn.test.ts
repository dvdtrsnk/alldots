// The end of a project's sharing while a change of the guests of one of its events waits: it is not finished until the
// change was sent or given up, and a request that commits while the return prepares is not lost.
import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { runAsSystem, runDetachedAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { createChangeEventInviteesRouteHandler } from "../calendar/eventAttendanceRouteHandlers.js";
import { CalendarSyncProviderError } from "../calendar/sync/adapter.js";
import { handleCalendarBoundAttendeesChangeTask } from "../calendar/sync/boundAttendeesChangeJob.js";
import { startProjectShareEnd } from "../projectTransfer/startProjectShareEnd.js";
import {
  FakeCalendarProvider,
  remoteEvent,
  runQueuedPairingJobs,
  syncAccountCalendars,
  syncedEventId,
} from "../testSupport/accountCalendarFixture.js";
import { beforeStatementsAfter } from "../testSupport/lostConnection.js";
import {
  letLeaseRunOut,
  MOVE_MARK,
  newShareOwner,
  prepareShare,
  queuedJobs,
  runTransfer,
  runTransferStrictly,
  transfersOf,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

const ME = { email: "me@example.test", name: null, role: null, status: "accepted" };
const GUEST = { email: "guest@example.test", name: "Guest", role: null, status: "needsAction" };
const TASK: string = CORE_TASK_NAMES.CALENDAR_BOUND_ATTENDEES_CHANGE;

let admin: Pool;
let pool: Pool;

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
});

afterAll(async () => {
  await pool?.end();
  await admin?.end();
});

interface Shared {
  owner: ShareOwner;
  fake: FakeCalendarProvider;
  spaceId: string;
  projectId: string;
  eventId: string;
}

/** A project with the owner's meeting with a guest, moved into its space. */
async function sharedMeeting(): Promise<Shared> {
  const owner = await newShareOwner(admin, pool);
  const fake = new FakeCalendarProvider();
  fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "work", color: null, readOnly: false, ctag: null });
  fake.putEvent(
    "work",
    remoteEvent(
      "guests",
      { name: "Mine", date: "2027-01-07", timeFrom: "10:00" },
      { organizer: ME, attendees: [GUEST] },
    ),
  );
  await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
  const projectId = (await owner.world.newChain(1))[0]!;
  const personal = await syncedEventId(admin, owner.tenantId, "guests");
  await owner.world.link("events", "project", personal, projectId);
  const share = await prepareShare(admin, pool, owner, projectId);
  await runTransferStrictly(pool, share.id);
  await runQueuedPairingJobs(admin, pool, share.spaceTenantId);
  return { owner, fake, spaceId: share.spaceTenantId, projectId, eventId: personal };
}

const invite = (shared: Shared) =>
  runInSpace(shared.spaceId, { userId: shared.owner.userId, role: "owner" }, () =>
    createChangeEventInviteesRouteHandler(pool)({
      params: { id: shared.eventId },
      body: { add: [{ email: "new@example.test" }] },
      identity: { user: { id: shared.owner.userId } },
    }),
  );

const changes = async (spaceId: string) =>
  (await queuedJobs(admin)).filter((job) => job.task === TASK && job.tenantId === spaceId);

/** Runs the space's waiting change on its last attempt and drops it, as the worker does. */
async function runChange(shared: Shared) {
  const [job] = await changes(shared.spaceId);
  const result = await runInTenant(shared.spaceId, () =>
    handleCalendarBoundAttendeesChangeTask(pool, job!.payload, {
      adapters: shared.fake.registry(),
      isFinalAttempt: true,
    }),
  );
  await admin.query(
    `DELETE FROM graphile_worker._private_jobs WHERE task_id IN
       (SELECT id FROM graphile_worker._private_tasks WHERE identifier = $1)`,
    [TASK],
  );
  return result;
}

const startEnd = (shared: Shared) =>
  runAsSystem("test", () =>
    startProjectShareEnd(pool, { userId: shared.owner.userId, projectId: shared.projectId, trash: false }),
  );

const stateOfEnd = async (shared: Shared) => (await transfersOf(admin, shared.projectId)).at(-1)?.state;

async function finish(transferId: string): Promise<void> {
  await letLeaseRunOut(admin, transferId);
  await runTransferStrictly(pool, transferId);
}

describe("the end of a sharing while a change of guests waits", () => {
  it.each([
    ["was sent", false, "changed"],
    ["was given up", true, "failed"],
  ] as const)("is not finished until the change %s", async (_what, fails, outcome) => {
    const shared = await sharedMeeting();
    await invite(shared);

    const back = await startEnd(shared);
    await runTransfer(pool, back.id);
    expect(await stateOfEnd(shared)).not.toBe("done");
    expect(await changes(shared.spaceId)).toHaveLength(1);

    if (fails) shared.fake.failNextWrite = new CalendarSyncProviderError("providerUnavailable", "no");
    expect((await runChange(shared)).kind).toBe(outcome);
    await finish(back.id);
    expect(await stateOfEnd(shared)).toBe("done");
  });

  it("sends a request that commits once the return runs, and keeps the return waiting for it", async () => {
    const shared = await sharedMeeting();
    const back = await startEnd(shared);
    let asked = false;
    // The request commits after the return has started its move and before it holds anything the request needs.
    const racing = beforeStatementsAfter(pool, MOVE_MARK, async () => {
      if (asked) return;
      asked = true;
      await runDetachedAsSystem("test", () => invite(shared));
    });

    await runTransfer(racing, back.id);

    expect(asked).toBe(true);
    expect(await stateOfEnd(shared)).not.toBe("done");
    expect(await runChange(shared)).toEqual({ kind: "changed" });
    expect(shared.fake.attendeeChanges).toHaveLength(1);
    await finish(back.id);
    expect(await stateOfEnd(shared)).toBe("done");
  });

  it("refuses a request that arrives after the return holds the Event, and queues nothing", async () => {
    const shared = await sharedMeeting();
    const back = await startEnd(shared);
    let request: Promise<unknown> | undefined;
    const racing = beforeStatementsAfter(pool, "event_days_elsewhere", async () => {
      // Not awaited: it waits for a lock the return holds.
      request ??= runDetachedAsSystem("test", () => invite(shared)).then(
        () => "accepted",
        () => "refused",
      );
    });

    await runTransfer(racing, back.id);

    expect(await request).toBe("refused");
    expect(await stateOfEnd(shared)).toBe("done");
    expect(await changes(shared.spaceId)).toEqual([]);
  });
});
