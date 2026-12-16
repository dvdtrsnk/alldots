// The task hierarchy (`Tasks.subtasks` / `Tasks.parent`): its guard, its cascade into the trash and into completion,
// and its refusal of recurrence, through the choke point and the runtime role pool.
import "../../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { createChokePoint, type ChokePoint } from "../../chokePoint/chokePoint.js";
import { createViewTypeRegistry } from "../../chokePoint/viewTypeRegistry.js";
import type { WriterIdentity } from "../../chokePoint/writerKind.js";
import { ValidationError } from "../../errors.js";
import { seedSystem } from "../../seed/seedSystem.js";
import { TASKS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { withTenantTransaction } from "../../testSupport/tenantFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { startTaskSeries } from "../../testSupport/taskSeriesFixtures.js";
import { createTaskRecurrenceSetRouteHandler } from "../taskRecurrenceRoutes.js";
import type { TaskRecurrenceRule } from "../taskRecurrenceRule.js";
import { lockTaskTree, TASK_PARENT_KEY, TASK_SUBTASKS_KEY, TASK_TREE_MAX_DEPTH } from "../taskTree.js";

// Seeding the system databases of two tenants is the slow part of this file.
const SEEDING_TEST_TIMEOUT_MS = 120_000;

let admin: Pool;
let pool: Pool;
let cp: ChokePoint;
let tenant: string;
let otherTenant: string;
let tasksId: string;
let otherTasksId: string;
let parentPropertyId: string;
let subtasksPropertyId: string;
const identity = { user: { id: randomUUID() } };
const HUMAN: WriterIdentity = { writerKind: "user" };

const itemRow = z.object({
  id: z.string(),
  deleted_at: z.date().nullable(),
  status: z.string().nullable(),
  completed_on: z.string().nullable(),
});

const run = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(tenant, fn);

async function seedTenant(tenantId: string): Promise<string> {
  return runInTenant(tenantId, async () => {
    await seedSystem(pool, createViewTypeRegistry());
    const tasks = (await cp.listDatabases()).find((database) => database.key === TASKS_MODULE_ID);
    if (!tasks) throw new Error("The Tasks database was not seeded");
    return tasks.id;
  });
}

async function newTask(properties: Record<string, unknown> = {}): Promise<string> {
  return (await run(() => cp.createItem({ databaseId: tasksId, properties: { name: "Task", ...properties } }))).id;
}

/** `relation.set` on `Tasks.parent`, the subtask's own side. */
function setParent(childId: string, parentId: string | null, writer: WriterIdentity = HUMAN): Promise<unknown> {
  return run(() =>
    cp.setRelation({ relationPropertyId: parentPropertyId, callerItemId: childId, targetItemId: parentId }, writer),
  );
}

/** `relation.put` on `Tasks.subtasks`, the parent's side. */
function addSubtask(parentId: string, childId: string): Promise<unknown> {
  return run(() =>
    cp.createRelation({ relationPropertyId: subtasksPropertyId, callerItemId: parentId, targetItemId: childId }, HUMAN),
  );
}

async function parentOf(taskId: string): Promise<string | null> {
  const entries = await run(() => cp.listItemRelations(taskId, parentPropertyId));
  return entries?.[0]?.targetItemId ?? null;
}

async function subtasksOf(taskId: string): Promise<string[]> {
  const entries = await run(() => cp.listItemRelations(taskId, subtasksPropertyId));
  return (entries ?? []).map((entry) => entry.targetItemId).sort();
}

/** `levels` new tasks, each under the one before it; returned from the root down. */
async function newChain(levels: number): Promise<string[]> {
  const chain: string[] = [];
  for (let level = 0; level < levels; level++) {
    const task = await newTask();
    const parent = chain.at(-1);
    if (parent !== undefined) await setParent(task, parent);
    chain.push(task);
  }
  return chain;
}

async function rows(ids: readonly string[]): Promise<Map<string, z.infer<typeof itemRow>>> {
  return run(async () => {
    const { rows: found } = await pool.query<Record<string, unknown>>(
      `SELECT id, deleted_at, properties ->> 'status' AS status, properties ->> 'completedOn' AS completed_on
         FROM items WHERE id = ANY($1::uuid[])`,
      [ids],
    );
    return new Map(found.map((row) => itemRow.parse(row)).map((row) => [row.id, row]));
  });
}

async function seriesCount(itemId: string): Promise<number> {
  return run(async () => {
    const { rows: found } = await pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM task_recurrence WHERE item_id = $1",
      [itemId],
    );
    return found[0]?.count ?? 0;
  });
}

function startRepeating(id: string): Promise<unknown> {
  return run(() => createTaskRecurrenceSetRouteHandler(pool)({ params: { id }, body: { preset: "daily" }, identity }));
}

async function waitForTreeLockWaiter(): Promise<void> {
  for (let attempt = 0; attempt < 250; attempt += 1) {
    const { rows: waiting } = await admin.query<{ pid: number }>(
      `SELECT pid FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event = 'advisory'
         AND query LIKE '%pg_advisory_xact_lock_shared(hashtextextended(''tasks-tree:''%'`,
    );
    if (waiting[0]) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("No write waited for the task tree lock");
}

async function expectRefusal(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(ValidationError);
  await expect(promise).rejects.toMatchObject({ details: { code } });
}

describe("the task tree", () => {
  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data");
    await resetDatabase(admin);
    cp = createChokePoint(pool);
    tenant = await createTestTenant(admin);
    otherTenant = await createTestTenant(admin);
    tasksId = await seedTenant(tenant);
    otherTasksId = await seedTenant(otherTenant);
    const properties = await run(() => cp.listProperties(tasksId));
    const propertyId = (key: string): string => {
      const found = properties.find((property) => property.key === key);
      if (!found) throw new Error(`Missing Tasks property ${key}`);
      return found.id;
    };
    parentPropertyId = propertyId(TASK_PARENT_KEY);
    subtasksPropertyId = propertyId(TASK_SUBTASKS_KEY);
  }, SEEDING_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await pool.end();
    await admin.end();
  });

  describe("guard", () => {
    it.each([
      ["set on the subtask's parent", (parent: string, child: string) => setParent(child, parent)],
      ["put on the parent's subtasks", (parent: string, child: string) => addSubtask(parent, child)],
    ])("allows a parent %s, which both sides read", async (_name, attach) => {
      const parent = await newTask();
      const child = await newTask();

      await attach(parent, child);

      expect(await parentOf(child)).toBe(parent);
      expect(await subtasksOf(parent)).toEqual([child]);
    });

    it("allows a tree of exactly the deepest allowed height and moving a subtask to another parent", async () => {
      const chain = await newChain(TASK_TREE_MAX_DEPTH);
      const other = await newTask();

      await setParent(chain.at(-1)!, other);

      expect(await parentOf(chain.at(-1)!)).toBe(other);
      expect(await subtasksOf(chain.at(-2)!)).toEqual([]);
    });

    it("allows clearing a parent, which makes the task top level", async () => {
      const [parent, child] = await newChain(2);

      await setParent(child!, null);

      expect(await parentOf(child!)).toBeNull();
      expect(await subtasksOf(parent!)).toEqual([]);
    });

    it("refuses a task under itself", async () => {
      const task = await newTask();
      await expectRefusal(setParent(task, task), "taskParentSelf");
      expect(await parentOf(task)).toBeNull();
    });

    it("refuses a task under one of its own subtasks", async () => {
      const [root, middle, leaf] = await newChain(3);
      await expectRefusal(setParent(root!, leaf!), "taskParentCycle");
      expect(await parentOf(root!)).toBeNull();
      expect(await parentOf(leaf!)).toBe(middle);
    });

    it("refuses a tree deeper than the cap, also when the moved task brings subtasks along", async () => {
      const chain = await newChain(TASK_TREE_MAX_DEPTH);
      const lone = await newTask();
      const [top, below] = await newChain(2);

      await expectRefusal(setParent(lone, chain.at(-1)!), "taskDepthExceeded");
      await expectRefusal(setParent(top!, chain.at(-2)!), "taskDepthExceeded");

      expect(await parentOf(lone)).toBeNull();
      expect(await parentOf(top!)).toBeNull();
      expect(await parentOf(below!)).toBe(top);
    });

    it.each([
      ["as the parent", "parent"],
      ["as the subtask", "child"],
    ])("refuses a task of a recurring series %s", async (_name, recurringSide) => {
      const recurring = await newTask({ date: "2026-12-14" });
      await run(() => startTaskSeries(pool, { databaseId: tasksId, itemId: recurring, mode: "fixed", rule: daily }));
      const plain = await newTask();
      const [parent, child] = recurringSide === "parent" ? [recurring, plain] : [plain, recurring];

      await expectRefusal(setParent(child, parent), "taskRecurringNotNestable");

      expect(await parentOf(child)).toBeNull();
    });

    it("finds no task of another tenant to nest under", async () => {
      const foreign = (
        await runInTenant(otherTenant, () => cp.createItem({ databaseId: otherTasksId, properties: { name: "B" } }))
      ).id;
      const child = await newTask();

      await expect(setParent(child, foreign)).rejects.toThrow();

      expect(await parentOf(child)).toBeNull();
      const foreignEdges = await runInTenant(otherTenant, () => cp.listItemRelations(foreign));
      expect((foreignEdges ?? []).map((entry) => entry.targetItemId)).not.toContain(child);
    });
  });

  describe("recurrence", () => {
    it.each([
      ["a subtask", (task: string, other: string) => setParent(task, other)],
      ["a task with a subtask", (task: string, other: string) => setParent(other, task)],
    ])("refuses to make %s repeat", async (_name, nest) => {
      const task = await newTask({ date: "2026-12-14" });
      await nest(task, await newTask());

      await expectRefusal(startRepeating(task), "taskTreeNotRecurring");

      expect(await seriesCount(task)).toBe(0);
    });

    it("makes a task repeat once it has left its tree", async () => {
      const task = await newTask({ date: "2026-12-14" });
      const parent = await newTask();
      await setParent(task, parent);
      await setParent(task, null);

      await startRepeating(task);

      expect(await seriesCount(task)).toBe(1);
    });
  });

  describe("trash", () => {
    it("takes every task below a trashed parent along, and a restore brings them back", async () => {
      const [root, middle, leaf] = await newChain(3);
      const sibling = await newTask();
      await setParent(sibling, root!);

      await run(() => cp.softDeleteItem(tasksId, root!));
      const trashed = await rows([root!, middle!, leaf!, sibling]);
      const epoch = trashed.get(root!)?.deleted_at?.getTime();
      expect(epoch).toBeTypeOf("number");
      for (const id of [middle!, leaf!, sibling]) expect(trashed.get(id)?.deleted_at?.getTime()).toBe(epoch);

      await run(() => cp.restoreItem(tasksId, root!));
      const restored = await rows([root!, middle!, leaf!, sibling]);
      for (const id of [root!, middle!, leaf!, sibling]) expect(restored.get(id)?.deleted_at).toBeNull();
      expect(await parentOf(leaf!)).toBe(middle);
    });

    it("leaves the parent of a trashed subtask, and a subtask trashed on its own stays trashed on restore", async () => {
      const [root, child] = await newChain(2);

      await run(() => cp.softDeleteItem(tasksId, child!));
      expect((await rows([root!])).get(root!)?.deleted_at).toBeNull();

      await run(() => cp.softDeleteItem(tasksId, root!));
      await run(() => cp.restoreItem(tasksId, root!));

      const after = await rows([root!, child!]);
      expect(after.get(root!)?.deleted_at).toBeNull();
      expect(after.get(child!)?.deleted_at).not.toBeNull();
    });
  });

  describe("completion", () => {
    it("completes every open task below a completed parent on the parent's day, and leaves closed ones", async () => {
      const [root, middle, leaf] = await newChain(3);
      const wontDo = await newTask({ status: "wontDo" });
      await setParent(wontDo, root!);

      await run(() =>
        cp.updateItem(
          { databaseId: tasksId, itemId: root!, propertiesPatch: { status: "done", completedOn: "2026-12-01" } },
          identity.user.id,
          identity.user.id,
          HUMAN,
        ),
      );

      const after = await rows([root!, middle!, leaf!, wontDo]);
      for (const id of [root!, middle!, leaf!]) {
        expect(after.get(id)).toMatchObject({ status: "done", completed_on: "2026-12-01" });
      }
      expect(after.get(wontDo)?.status).toBe("wontDo");
    });

    it("waits for a move holding the tree lock before it locks the completed task", async () => {
      const [root, child] = await newChain(2);
      let release: () => void = () => undefined;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        locked = resolve;
      });
      const move = run(() =>
        withTenantTransaction(pool, tenant, async (client) => {
          await lockTaskTree(client);
          locked();
          await released;
        }),
      );
      await held;

      const completion = run(() =>
        cp.updateItem({ databaseId: tasksId, itemId: root!, propertiesPatch: { status: "done" } }),
      );
      try {
        await waitForTreeLockWaiter();
      } finally {
        release();
        await move;
      }
      await completion;

      expect((await rows([child!])).get(child!)?.status).toBe("done");
    });

    it("leaves the parent open when a subtask is completed, and the subtasks done when the parent reopens", async () => {
      const [root, child] = await newChain(2);

      await run(() => cp.updateItem({ databaseId: tasksId, itemId: child!, propertiesPatch: { status: "done" } }));
      expect((await rows([root!])).get(root!)?.status).toBe("notDone");

      await run(() => cp.updateItem({ databaseId: tasksId, itemId: root!, propertiesPatch: { status: "done" } }));
      await run(() => cp.updateItem({ databaseId: tasksId, itemId: root!, propertiesPatch: { status: "notDone" } }));

      const after = await rows([root!, child!]);
      expect(after.get(root!)?.status).toBe("notDone");
      expect(after.get(child!)?.status).toBe("done");
    });
  });
});

const daily: TaskRecurrenceRule = { kind: "weekdays", days: ["mon"] };
