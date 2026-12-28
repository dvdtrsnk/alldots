import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DatabaseError, type Pool, type PoolClient } from "pg";
import { z } from "zod";
import { CORE_TASK_NAMES, runOnce } from "@alldots/queue";
import { deleteSpace } from "../tenancy/spaceDeletion.js";
import { enqueueFormerMemberUnassign } from "../tasks/unassignFormerMember.js";
import { createCoreTaskList } from "../worker.js";
import { runAsSystem, runDetachedAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { createUser } from "../auth/usersStore.js";
import { duplicateCalendarItem } from "../calendar/duplicateCalendarItem.js";
import { createCalendarTimelineRouteHandler } from "../calendar/timelineRouteHandler.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createItemWithRelationsWithClient } from "../chokePoint/itemCreateWithRelations.js";
import { createItemWithClient, updateItemWithClient } from "../chokePoint/itemWrites.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import type { WriterIdentity } from "../chokePoint/writerKind.js";
import { withTransaction } from "../db/pool.js";
import { createActionQueueAffinity, createActionRegistry } from "../scheduler/actions.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { closeMissedOccurrence } from "../tasks/closeMissedOccurrences.js";
import { replayTenantDeletions } from "../tenancy/tenantPurgeJob.js";
import { createTaskRecurrenceSetRouteHandler } from "../tasks/taskRecurrenceRoutes.js";
import { createSpace } from "../tenancy/createSpace.js";
import { deleteAccountAsAdmin } from "../tenancy/deleteAccount.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { leaveSpace, removeSpaceMember } from "../tenancy/spaceMembers.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { writeTranscriptContent } from "../testSupport/transcriptFixtures.js";
import { createActionItemTask } from "../transcription/transcriptActionItems.js";

// Who a new task of a space is assigned to, by the way it is made, and what the end of a membership takes back.

pinServerDay("2026-12-01");

const DAY = "2026-12-02";
const USER = { writerKind: "user" } as const;

interface Space {
  id: string;
  tasks: string;
  owner: string;
  editor: string;
  other: string;
}

let adminPool: Pool;
let pool: Pool;
let chokePoint: ChokePoint;

async function newUser(): Promise<{ userId: string; tenantId: string }> {
  const tenantId = await createTestTenant(adminPool, { status: "provisioning" });
  const user = await createUser(adminPool, {
    email: `${randomUUID()}@example.test`,
    passwordHash: "unused",
    tenantId,
  });
  await provisionTenant(pool, tenantId);
  return { userId: user.id, tenantId };
}

async function databaseOf(tenantId: string, moduleId: string): Promise<string> {
  const database = await runInTenant(tenantId, () =>
    withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId)),
  );
  if (!database) throw new Error(`The tenant has no database of ${moduleId}`);
  return database.id;
}

async function newSpace(): Promise<Space> {
  const [owner, editor, other] = [(await newUser()).userId, (await newUser()).userId, (await newUser()).userId];
  const id = await createSpace(pool, { ownerUserId: owner, name: "Shared" });
  await runAsSystem("test", () =>
    withTransaction(pool, async (client) => {
      await activateMembership(client, id, editor, "editor");
      await activateMembership(client, id, other, "editor");
    }),
  );
  return { id, tasks: await databaseOf(id, TASKS_MODULE_ID), owner, editor, other };
}

const asEditor = <T>(space: Space, work: () => Promise<T>): Promise<T> =>
  runInSpace(space.id, { userId: space.editor, role: "editor" }, work);

const asOwner = <T>(space: Space, work: () => Promise<T>): Promise<T> =>
  runInSpace(space.id, { userId: space.owner, role: "owner" }, work);

async function create(
  space: Space,
  properties: Record<string, unknown>,
  writer: WriterIdentity = USER,
): Promise<string> {
  const item = await asEditor(space, () =>
    chokePoint.createItem({ databaseId: space.tasks, properties }, space.editor, space.editor, writer),
  );
  return item.id;
}

const storedSchema = z.object({ properties: z.record(z.string(), z.unknown()) });

async function stored(itemId: string): Promise<Record<string, unknown>> {
  const { rows } = await adminPool.query<{ properties: unknown }>("SELECT properties FROM items WHERE id = $1", [
    itemId,
  ]);
  return storedSchema.parse(rows[0]).properties;
}

async function told(taskId: string): Promise<string[]> {
  const { rows } = await adminPool.query<{ user_id: string }>(
    "SELECT user_id FROM notifications WHERE kind = 'task_assigned' AND source_id = $1 ORDER BY user_id",
    [taskId],
  );
  return rows.map((row) => row.user_id);
}

async function deleteEditor(space: Space): Promise<void> {
  await runAsSystem("test", () => deleteAccountAsAdmin(pool, { actorUserId: space.owner, targetUserId: space.editor }));
}

async function replayEditor(space: Space, outcome: "marked" | "alreadyDeleting" = "marked"): Promise<void> {
  const { rows } = await adminPool.query<{ tenant_id: string }>("SELECT tenant_id FROM users WHERE id = $1", [
    space.editor,
  ]);
  const tenantIds = rows.map((row) => row.tenant_id);
  const result = await replayTenantDeletions(pool, tenantIds);
  expect(result[outcome]).toEqual(tenantIds);
}

async function queuedUnassignJobs(): Promise<number> {
  const { rowCount } = await adminPool.query("SELECT 1 FROM graphile_worker.jobs WHERE task_identifier = $1", [
    CORE_TASK_NAMES.FORMER_MEMBER_UNASSIGN,
  ]);
  return rowCount ?? 0;
}

/** Runs the queued jobs through the handler of the production task list. */
async function runUnassignJobs(): Promise<void> {
  const name = CORE_TASK_NAMES.FORMER_MEMBER_UNASSIGN;
  const task = createCoreTaskList(pool, createActionRegistry())[name];
  if (!task) throw new Error(`No task '${name}'`);
  await runOnce({ pgPool: adminPool, taskList: { [name]: task } });
}

/** The ways a person makes a task in a space; each takes what the request says of `assignees`. */
const WAYS: readonly {
  way: string;
  make: (space: Space, extra: Record<string, unknown>) => Promise<string>;
}[] = [
  { way: "the create of an item", make: (space, extra) => create(space, { name: "Bins", ...extra }) },
  {
    way: "a create from the calendar",
    make: (space, extra) => create(space, { name: "Call", date: DAY, timeFrom: "09:00", ...extra }),
  },
  {
    way: "a subtask",
    make: async (space, extra) => {
      const parent = await create(space, { name: "Parent" });
      return asEditor(space, () =>
        withTransaction(pool, async (client) => {
          const property = await getPropertyByKey(client, space.tasks, "parent");
          if (!property) throw new Error("Tasks has no parent");
          const task = await createItemWithRelationsWithClient(
            client,
            {
              databaseId: space.tasks,
              properties: { name: "Child", ...extra },
              relations: [{ kind: "resolved", relationPropertyId: property.id, targetItemIds: [parent] }],
            },
            { writer: USER, actingUserId: space.editor, humanWriterUserId: space.editor },
          );
          return task.id;
        }),
      );
    },
  },
  {
    way: "a task with a series",
    make: async (space, extra) => {
      const id = await create(space, { name: "Water", date: DAY, ...extra });
      await asEditor(space, () =>
        createTaskRecurrenceSetRouteHandler(pool)({
          params: { id },
          body: { preset: "daily" },
          identity: { user: { id: space.editor } },
        }),
      );
      return id;
    },
  },
  {
    way: "a call of a tool on behalf of the person",
    make: (space, extra) =>
      create(
        space,
        { name: "Asked", ...extra },
        { writerKind: "agent", externalClient: true, onBehalfOfUserId: space.editor },
      ),
  },
];

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  chokePoint = createChokePoint(pool);
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

describe.each(WAYS)("a task made by $way in a space", ({ make }) => {
  it("belongs to the person when the request names no assignees, and tells nobody", async () => {
    const space = await newSpace();

    const id = await make(space, {});

    expect((await stored(id)).assignees).toEqual([space.editor]);
    expect(await told(id)).toEqual([]);
  });

  it.each([
    ["two people", (space: Space) => [space.owner, space.other]],
    ["nobody as an empty list", () => []],
    ["nobody as null", () => null],
  ] as const)("keeps %s", async (_what, assigneesOf) => {
    const space = await newSpace();
    const assignees = assigneesOf(space);

    const id = await make(space, { assignees });

    expect((await stored(id)).assignees).toEqual(assignees);
  });
});

describe("other ways a task is made in a space", () => {
  it("gives a duplicate to who makes it, whoever had the original", async () => {
    const space = await newSpace();
    const source = await create(space, { name: "Bins", date: DAY, assignees: [space.owner] });

    const copy = await asEditor(space, () =>
      withTransaction(pool, (client) =>
        duplicateCalendarItem(client, { itemId: source, date: DAY, actor: { userId: space.editor } }),
      ),
    );

    expect(copy.properties.assignees).toEqual([space.editor]);
  });

  it("gives a task of a transcript's action item to who adds it", async () => {
    const space = await newSpace();
    const transcripts = await databaseOf(space.id, "transcripts");
    const transcript = await asOwner(space, () =>
      withTransaction(pool, async (client) => {
        const item = await createItemWithClient(client, { databaseId: transcripts, properties: {} });
        await writeTranscriptContent(client, transcripts, item.id, {
          segments: [{ speaker: "SPEAKER_00", text: "I will.", startsAt: 0, endsAt: 1 }],
          meetingNotes: {
            title: "Plan",
            summary: "Plan.",
            shortSummary: "Plan.",
            decisions: [],
            actionItems: [{ text: "Order soil", ownerSpeaker: null, due: null, startsAt: null }],
          },
        });
        return item.id;
      }),
    );

    const { taskId } = await asEditor(space, () =>
      withTransaction(pool, (client) =>
        createActionItemTask(client, {
          transcriptId: transcript,
          actionItemId: 0,
          locale: "en",
          userId: space.editor,
          queueAffinity: createActionQueueAffinity(),
        }),
      ),
    );

    expect((await stored(taskId)).assignees).toEqual([space.editor]);
  });

  it.each([
    ["the project's agent", true],
    ["an approved write of the project's agent", false],
  ])("gives nobody a task of %s", async (_who, ownRun) => {
    const space = await newSpace();
    const projects = await databaseOf(space.id, "projects");
    const project = await asOwner(space, () =>
      chokePoint.createItem({ databaseId: projects, properties: { name: "Garden" } }),
    );
    const writer: WriterIdentity = {
      writerKind: "agent",
      agentProjectItemId: project.id,
      onBehalfOfUserId: space.editor,
      ...(ownRun ? {} : { approvedRequestId: randomUUID() }),
    };
    await asOwner(space, () =>
      withTransaction(pool, (client) =>
        client.query(
          "INSERT INTO agent_database_grants (project_item_id, database_id, access) VALUES ($1, $2, 'write')",
          [project.id, space.tasks],
        ),
      ),
    );

    // A run of the agent has no acting user; an approved write runs in the request of who approved it.
    const task = ownRun
      ? await runInTenant(space.id, () =>
          chokePoint.createItem(
            { databaseId: space.tasks, properties: { name: "Prune" } },
            undefined,
            undefined,
            writer,
          ),
        )
      : await asEditor(space, () =>
          chokePoint.createItem(
            { databaseId: space.tasks, properties: { name: "Prune" } },
            space.editor,
            undefined,
            writer,
          ),
        );

    expect(await stored(task.id)).not.toHaveProperty("assignees");
  });

  it("gives a task to the person a run of the project's agent says asked for it", async () => {
    const space = await newSpace();
    const projects = await databaseOf(space.id, "projects");
    const project = await asOwner(space, () =>
      chokePoint.createItem({ databaseId: projects, properties: { name: "Garden" } }),
    );
    await asOwner(space, () =>
      withTransaction(pool, (client) =>
        client.query(
          "INSERT INTO agent_database_grants (project_item_id, database_id, access) VALUES ($1, $2, 'write')",
          [project.id, space.tasks],
        ),
      ),
    );

    const task = await runInTenant(space.id, () =>
      chokePoint.createItem({ databaseId: space.tasks, properties: { name: "Prune" } }, undefined, undefined, {
        writerKind: "agent",
        agentProjectItemId: project.id,
        requestedByUserId: space.editor,
      }),
    );

    expect((await stored(task.id)).assignees).toEqual([space.editor]);
  });

  it("gives nobody a task of a job, which has no acting user", async () => {
    const space = await newSpace();

    const task = await runInTenant(space.id, () =>
      chokePoint.createItem({ databaseId: space.tasks, properties: { name: "Nightly" } }),
    );

    expect(await stored(task.id)).not.toHaveProperty("assignees");
  });

  it("answers a repeated create of another member with the first task and its first assignee", async () => {
    const space = await newSpace();
    const input = { databaseId: space.tasks, properties: { name: "Once" }, idempotencyKey: randomUUID() };

    const first = await asEditor(space, () => chokePoint.createItem(input, space.editor, space.editor, USER));
    const second = await asOwner(space, () => chokePoint.createItem(input, space.owner, space.owner, USER));

    expect(second.id).toBe(first.id);
    expect(second.properties.assignees).toEqual([space.editor]);
    expect((await stored(first.id)).assignees).toEqual([space.editor]);
  });

  it("does not name a person who is no member", async () => {
    const space = await newSpace();
    const stranger = (await newUser()).userId;

    await expect(create(space, { name: "Bins", assignees: [stranger] })).rejects.toMatchObject({
      code: "validation_failed",
    });
  });

  it("keeps the next occurrence of a series with nobody when it had nobody, also at the rollover", async () => {
    const space = await newSpace();
    const id = await create(space, { name: "Bins", date: DAY, assignees: [] });
    const { item } = await asEditor(space, () =>
      createTaskRecurrenceSetRouteHandler(pool)({
        params: { id },
        body: { preset: "daily" },
        identity: { user: { id: space.editor } },
      }),
    );
    const seriesId = z.string().parse(item.properties.seriesId);
    const current = async () => {
      const { rows } = await adminPool.query<{ item_id: string }>(
        "SELECT item_id FROM task_recurrence WHERE series_id = $1::uuid",
        [seriesId],
      );
      return z.string().parse(rows[0]?.item_id);
    };

    await asEditor(space, () =>
      chokePoint.updateItem(
        { databaseId: space.tasks, itemId: id, propertiesPatch: { status: "done" } },
        space.editor,
        space.editor,
        USER,
      ),
    );
    const next = await current();
    await runInTenant(space.id, () =>
      withTransaction(pool, (client) => closeMissedOccurrence(client, space.tasks, next, "2026-12-09")),
    );

    expect(next).not.toBe(id);
    expect(await stored(next)).not.toHaveProperty("assignees");
    expect(await stored(await current())).not.toHaveProperty("assignees");
  });

  it("puts no assignee on a task of a personal tenant", async () => {
    const { userId, tenantId } = await newUser();
    const databaseId = await databaseOf(tenantId, TASKS_MODULE_ID);

    const task = await runInTenant(
      tenantId,
      () => chokePoint.createItem({ databaseId, properties: { name: "Mine" } }, userId, userId, USER),
      userId,
    );

    expect(await stored(task.id)).not.toHaveProperty("assignees");
  });
});

describe.each([
  ["leaves", (space: Space) => runAsSystem("test", () => leaveSpace(pool, space.id, space.editor))],
  [
    "is removed",
    (space: Space) =>
      runAsSystem("test", () =>
        removeSpaceMember(pool, { spaceId: space.id, actorUserId: space.owner, memberUserId: space.editor }),
      ),
  ],
  [
    "deletes their account",
    async (space: Space) => {
      await deleteEditor(space);
      await runUnassignJobs();
    },
  ],
  [
    "is deleted again by a replayed ledger",
    async (space: Space) => {
      await replayEditor(space);
      await runUnassignJobs();
    },
  ],
])("a member who %s", (_how, end) => {
  it("leaves the open tasks and keeps the finished ones", async () => {
    const space = await newSpace();
    const alone = await create(space, { name: "Alone", date: DAY });
    const together = await create(space, { name: "Together", date: DAY, assignees: [space.editor, space.other] });
    const finished = await create(space, { name: "Finished", date: DAY, status: "done" });

    await end(space);

    expect((await stored(alone)).assignees).toEqual([]);
    expect((await stored(together)).assignees).toEqual([space.other]);
    expect((await stored(finished)).assignees).toEqual([space.editor]);
  });
});

it("ends the membership of a member who leaves while a write that names them holds their task", async () => {
  // Postgres aborts whichever side runs its deadlock check after the cycle has closed. The end does so only when the
  // write closes it within the deadlock timeout, which a loaded machine can miss.
  const writeAgainstAnEnd = async () => {
    const space = await newSpace();
    const id = await create(space, { name: "Held" });
    const write = (client: PoolClient, propertiesPatch: Record<string, unknown>) =>
      updateItemWithClient(client, { databaseId: space.tasks, itemId: id, propertiesPatch });

    let ending: Promise<unknown> = Promise.resolve();
    const written = await runInTenant(space.id, () =>
      withTransaction(pool, async (client) => {
        await write(client, { name: "Still held" });
        ending = runDetachedAsSystem("test", () => leaveSpace(pool, space.id, space.editor));
        await vi.waitFor(
          async () => {
            const { rows } = await adminPool.query(
              "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
            );
            expect(rows).not.toHaveLength(0);
          },
          { interval: 5 },
        );
        // Waits for the membership row the end holds, while the end waits for the task: a deadlock.
        await write(client, { assignees: [space.editor, space.owner] });
      }),
    ).then(
      () => true,
      (error: unknown) => {
        if (error instanceof DatabaseError && error.code === "40P01") return false;
        throw error;
      },
    );
    await ending;
    return written ? { space, id } : null;
  };

  let endAborted = await writeAgainstAnEnd();
  for (let attempt = 1; endAborted === null && attempt < 5; attempt += 1) endAborted = await writeAgainstAnEnd();

  if (endAborted === null) throw new Error("The write was the deadlock's victim in every attempt");
  expect((await stored(endAborted.id)).assignees).toEqual([endAborted.space.owner]);
});

describe("the job that unassigns a deleted account", () => {
  const titlesOfDay = async (space: Space, userId: string): Promise<string[]> => {
    const { body } = await runInSpace(space.id, { userId, role: "editor" }, () =>
      createCalendarTimelineRouteHandler(pool)({ req: { url: `/api/calendar/timeline?from=${DAY}&to=${DAY}` } }),
    );
    const { items } = z.object({ items: z.array(z.looseObject({ kind: z.string(), title: z.string() })) }).parse(body);
    return items.filter((entry) => entry.kind === "task").map((entry) => entry.title);
  };

  const versionsOf = async (ids: string[]) =>
    (await adminPool.query("SELECT id, version FROM items WHERE id = ANY($1::uuid[]) ORDER BY id", [ids])).rows;

  it.each([
    ["a deletion", deleteEditor],
    ["a replayed ledger", (space: Space) => replayEditor(space)],
  ])("runs once for each space after %s committed", async (_what, end) => {
    const first = await newSpace();
    const second = await newSpace();
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => activateMembership(client, second.id, first.editor, "editor")),
    );
    const spaces = [first, { ...second, editor: first.editor }];
    const made: { space: Space; alone: string; together: string; finished: string }[] = [];
    for (const space of spaces) {
      made.push({
        space,
        alone: await create(space, { name: "Alone", date: DAY }),
        together: await create(space, { name: "Together", date: DAY, assignees: [space.editor, space.owner] }),
        finished: await create(space, { name: "Finished", date: DAY, status: "done" }),
      });
    }

    await end(first);

    const { rows: queued } = await adminPool.query<{ tenant: string }>(
      `SELECT p.payload ->> 'tenantId' AS tenant FROM graphile_worker.jobs j
         JOIN graphile_worker._private_jobs p ON p.id = j.id WHERE j.task_identifier = $1`,
      [CORE_TASK_NAMES.FORMER_MEMBER_UNASSIGN],
    );
    expect(queued.map((job) => job.tenant).sort()).toEqual([first.id, second.id].sort());
    const { rows: memberships } = await adminPool.query(
      "SELECT state FROM tenant_memberships WHERE user_id = $1 AND tenant_id = ANY($2::uuid[]) AND state = 'active'",
      [first.editor, [first.id, second.id]],
    );
    expect(memberships).toEqual([]);
    const { rows: own } = await adminPool.query(
      "SELECT t.status FROM users u JOIN tenants t ON t.id = u.tenant_id WHERE u.id = $1",
      [first.editor],
    );
    expect(own).toEqual([{ status: "deleting" }]);
    for (const { space, alone } of made) {
      expect((await stored(alone)).assignees).toEqual([first.editor]);
      expect(await titlesOfDay(space, space.other)).not.toContain("Alone");
    }

    await runUnassignJobs();

    for (const { alone, together, finished, space } of made) {
      expect((await stored(alone)).assignees).toEqual([]);
      expect((await stored(together)).assignees).toEqual([space.owner]);
      expect((await stored(finished)).assignees).toEqual([first.editor]);
    }
    const ids = made.flatMap(({ alone, together, finished }) => [alone, together, finished]);
    const versions = await versionsOf(ids);
    await runAsSystem("test", () =>
      withTransaction(pool, async (client) => {
        for (const { space } of made) await enqueueFormerMemberUnassign(client, space.id, first.editor);
      }),
    );
    await runUnassignJobs();
    expect(await versionsOf(ids)).toEqual(versions);
  });

  it("is queued once by a ledger that is replayed twice", async () => {
    const space = await newSpace();
    await replayEditor(space);
    await replayEditor(space, "alreadyDeleting");
    expect(await queuedUnassignJobs()).toBe(1);
    await runUnassignJobs();
  });

  it("takes both of two deleted accounts off a task they shared", async () => {
    const space = await newSpace();
    const id = await create(space, { name: "Shared by three", assignees: [space.editor, space.other, space.owner] });
    await deleteEditor(space);
    await runAsSystem("test", () =>
      deleteAccountAsAdmin(pool, { actorUserId: space.owner, targetUserId: space.other }),
    );

    await runUnassignJobs();

    expect((await stored(id)).assignees).toEqual([space.owner]);
  });

  it("leaves a task that was given to somebody else before it ran", async () => {
    const space = await newSpace();
    const id = await create(space, { name: "Passed on" });
    await deleteEditor(space);
    await runInTenant(space.id, () =>
      chokePoint.updateItem({ databaseId: space.tasks, itemId: id, propertiesPatch: { assignees: [space.other] } }),
    );

    await runUnassignJobs();

    expect((await stored(id)).assignees).toEqual([space.other]);
  });

  it.each([
    [
      "the owner of a space with another member",
      async (space: Space) => {
        await expect(
          runAsSystem("test", () =>
            deleteAccountAsAdmin(pool, { actorUserId: space.editor, targetUserId: space.owner }),
          ),
        ).rejects.toMatchObject({ code: "space_ownership_pending" });
        return space.owner;
      },
    ],
    [
      "the last admin",
      async (space: Space) => {
        await adminPool.query("UPDATE users SET role = 'admin' WHERE id = $1", [space.editor]);
        const { rows } = await adminPool.query<{ tenant_id: string }>("SELECT tenant_id FROM users WHERE id = $1", [
          space.editor,
        ]);
        const result = await replayTenantDeletions(
          pool,
          rows.map((row) => row.tenant_id),
        );
        expect(result.refused.map((refusal) => refusal.reason)).toEqual(["lastAdmin"]);
        await adminPool.query("UPDATE users SET role = 'member' WHERE id = $1", [space.editor]);
        return space.editor;
      },
    ],
  ])("is not queued by the refused deletion of %s", async (_who, refuse) => {
    const space = await newSpace();

    const userId = await refuse(space);

    expect(await queuedUnassignJobs()).toBe(0);
    const { rows } = await adminPool.query<{ state: string }>(
      "SELECT state FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2",
      [space.id, userId],
    );
    expect(rows).toEqual([{ state: "active" }]);
  });

  it("ends without writing when the space is being deleted", async () => {
    const space = await newSpace();
    const id = await create(space, { name: "Held" });
    await deleteEditor(space);
    await runAsSystem("test", () =>
      deleteSpace(pool, { spaceId: space.id, actorUserId: space.owner, confirmName: "Shared" }),
    );

    await runUnassignJobs();

    expect((await stored(id)).assignees).toEqual([space.editor]);
    expect(await queuedUnassignJobs()).toBe(0);
  });

  it("takes the person off the tasks of the ended membership also when they are a member again", async () => {
    const space = await newSpace();
    const id = await create(space, { name: "Held" });
    await deleteEditor(space);
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => activateMembership(client, space.id, space.editor, "editor")),
    );

    await runUnassignJobs();

    expect((await stored(id)).assignees).toEqual([]);
  });
});
