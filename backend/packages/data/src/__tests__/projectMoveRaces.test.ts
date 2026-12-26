import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { createItemWithClient } from "../chokePoint/itemWrites.js";
import { withTransaction } from "../db/pool.js";
import { ConflictError, NotFoundError, ValidationError } from "../errors.js";
import { createTaskOccurrenceMaterializeRouteHandler } from "../tasks/taskOccurrenceRoutes.js";
import { createTaskSeriesPatchRouteHandler } from "../tasks/taskSeriesRoutes.js";
import { outcomeOf } from "../testSupport/heldTransaction.js";
import { backendPid, waitForBackendBlockedBy } from "../testSupport/lockWaits.js";
import { beforeStatementsAfter } from "../testSupport/lostConnection.js";
import {
  MOVE_MARK,
  newShareOwner,
  prepareShare,
  runTransferStrictly,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { startTaskSeries } from "../testSupport/taskSeriesFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

let adminPool: Pool;
let pool: Pool;
let owner: ShareOwner;
let other: ShareOwner;

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  owner = await newShareOwner(adminPool, pool);
  other = await newShareOwner(adminPool, pool);
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

interface Paused {
  /** The backend whose transaction is about to commit. */
  pid: number;
  release: () => void;
  outcome: Promise<unknown>;
}

/**
 * Runs `work` on a pool whose first transaction that sent a statement containing `text` stops in its commit: with
 * `checked` after the deferred foreign keys have locked what they refer to, otherwise before.
 */
async function pausedInCommit(
  text: string,
  work: (paused: Pool) => Promise<unknown>,
  { checked = true }: { checked?: boolean } = {},
): Promise<Paused> {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reached: (pid: number) => void = () => {};
  const commit = new Promise<number>((resolve) => {
    reached = resolve;
  });
  let stopped = false;
  const pausing = beforeStatementsAfter(pool, text, async (statement, client) => {
    if (statement !== "COMMIT" || stopped) return;
    stopped = true;
    if (checked) await client.query("SET CONSTRAINTS ALL IMMEDIATE");
    reached(await backendPid(client));
    await gate;
  });
  const outcome = outcomeOf(work(pausing));
  const pid = await Promise.race([
    commit,
    outcome.then((ended) => {
      throw new Error("The work ended before its commit", { cause: ended });
    }),
  ]);
  return { pid, release, outcome };
}

/** A project with a subproject, a task, a repeating task and an inline database, and what the writers need around it. */
async function newRace() {
  const { world } = owner;
  const { cp } = world;
  const run = <T>(fn: () => Promise<T>): Promise<T> => world.run(fn);
  const tasksId = world.databaseId("tasks");
  const root = await world.newProject({ name: "Shed" });
  const sub = await world.newProject({ name: "Roof" });
  await world.setParent(sub, root);
  const task = await world.newLinkedItem("tasks", "project", root, { name: "Paint" });
  const subTask = await world.newLinkedItem("tasks", "project", sub, { name: "Tiles" });
  const repeating = await world.newLinkedItem("tasks", "project", root, { name: "Sweep", date: "2027-01-04" });
  const seriesId = await run(() =>
    startTaskSeries(pool, {
      databaseId: tasksId,
      itemId: repeating,
      mode: "fixed",
      rule: { kind: "days", interval: 1 },
    }),
  );
  const tools = await run(() => cp.createDatabase({ name: "Tools", parentItemId: root }));
  await run(() => cp.createProperty({ databaseId: tools.id, key: "name", name: "Name", type: "title" }));
  const kind = await run(() => cp.createProperty({ databaseId: tools.id, key: "kind", name: "Kind", type: "select" }));
  const saw = await run(() => cp.createItem({ databaseId: tools.id, properties: { name: "Saw" } }));
  const view = await run(() => cp.createView({ databaseId: tools.id, type: "table", name: "All", config: {} }));
  const elsewhere = await world.newProject({ name: "Elsewhere" });
  const person = await run(() =>
    cp.createItem({ databaseId: world.databaseId("people"), properties: { name: "Ida" } }),
  );
  const cards = (await run(() => cp.listDatabases())).find((found) => found.ownerModuleId === "processingProposals");
  if (!cards) throw new Error("The tenant has no Inbox cards");
  const linkedPerson = await world.newLinkedItem("people", "tasks", subTask, { name: "Ota" });
  const relationOf = async (databaseKey: string, key: string): Promise<string> => {
    const property = await run(() => cp.getPropertyByKey(world.databaseId(databaseKey), key));
    if (!property) throw new Error(`Missing ${databaseKey}.${key}`);
    return property.id;
  };
  return {
    transfer: await prepareShare(adminPool, pool, owner, root),
    tasksId,
    root,
    sub,
    task,
    subTask,
    repeating,
    seriesId,
    tools: { id: tools.id, kindId: kind.id, saw: saw.id, viewId: view.id },
    elsewhere,
    viewName: `View ${randomUUID()}`,
    person: person.id,
    linkedPerson,
    cardsId: cards.id,
    subtask: (await run(() => cp.createItem({ databaseId: tasksId, properties: { name: "Sand it" } }))).id,
    relations: {
      taskProject: await relationOf("tasks", "project"),
      taskParent: await relationOf("tasks", "parent"),
      taskPeople: await relationOf("tasks", "people"),
    },
  };
}

type Race = Awaited<ReturnType<typeof newRace>>;

/** Waits until `waiting` waits for a lock of `paused` and lets that one commit; fails at once when it does not wait. */
async function releaseOnceBlocked(paused: Paused, waiting: Promise<unknown>): Promise<void> {
  try {
    await Promise.race([
      waitForBackendBlockedBy(adminPool, paused.pid),
      waiting.then((outcome) => {
        throw new Error("It did not wait", { cause: outcome });
      }),
    ]);
  } finally {
    paused.release();
  }
}

/** A refusal of the choke point, or the one of the foreign key a row waited for. */
function isRefusal(outcome: unknown): boolean {
  if ([NotFoundError, ConflictError, ValidationError].some((refusal) => outcome instanceof refusal)) return true;
  return outcome instanceof Error && "code" in outcome && outcome.code === "23503";
}

/** The tenant of an item, `null` when it is in none. */
async function homeOf(itemId: string): Promise<string | null> {
  const { rows } = await adminPool.query<{ tenant_id: string }>("SELECT tenant_id FROM items WHERE id = $1", [itemId]);
  return rows[0]?.tenant_id ?? null;
}

async function propertiesOf(itemId: string): Promise<Record<string, unknown> | undefined> {
  const { rows } = await adminPool.query<{ properties: Record<string, unknown> }>(
    "SELECT properties FROM items WHERE id = $1",
    [itemId],
  );
  return rows[0]?.properties;
}

/** The items at the other end of the edges of `itemId`, in whichever tenant. */
async function linkedTo(itemId: string): Promise<string[]> {
  const { rows } = await adminPool.query<{ id: string }>(
    `SELECT CASE WHEN item_a = $1 THEN item_b ELSE item_a END AS id FROM item_relations
      WHERE item_a = $1 OR item_b = $1 ORDER BY 1`,
    [itemId],
  );
  return rows.map((row) => row.id);
}

async function seriesOf(itemId: string) {
  const { rows } = await adminPool.query<{ tenant_id: string; template: Record<string, unknown> }>(
    "SELECT tenant_id, template FROM task_recurrence WHERE item_id = $1",
    [itemId],
  );
  return rows;
}

async function viewsOf(databaseId: string) {
  const { rows } = await adminPool.query<{ tenant_id: string; name: string }>(
    "SELECT tenant_id, name FROM views WHERE database_id = $1 ORDER BY name",
    [databaseId],
  );
  return rows;
}

async function daysOf(race: Race) {
  const { rows } = await adminPool.query<{ tenant_id: string; day: string }>(
    `SELECT tenant_id, properties ->> 'occurrenceDate' AS day FROM items
      WHERE properties ->> 'seriesId' = $1 ORDER BY 2`,
    [race.seriesId],
  );
  return rows;
}

async function copiesOf(itemId: string): Promise<string[]> {
  const { rows } = await adminPool.query<{ copy_id: string }>(
    "SELECT copy_id FROM project_transfer_copies WHERE original_id = $1",
    [itemId],
  );
  return rows.map((row) => row.copy_id);
}

async function cardsNaming(itemId: string) {
  const { rows } = await adminPool.query<{ tenant_id: string; status: string; code: string | null }>(
    `SELECT tenant_id, properties ->> 'status' AS status, properties -> 'invalidReason' ->> 'code' AS code FROM items
      WHERE properties -> 'referencedItemIds' ? $1`,
    [itemId],
  );
  return rows;
}

interface Writer {
  name: string;
  /** What its transaction sends, for one that opens another before it. */
  statement?: string;
  /** The write as a client or a job of the owner sends it. */
  write: (race: Race, cp: ChokePoint, writerPool: Pool) => Promise<unknown>;
  /** What is stored when the write was committed first. */
  arrives: (race: Race, space: string) => Promise<void>;
  /** A write that has nothing to do for an item that is not there is no error. */
  idempotent?: true;
  /** What is stored when the write came while the move held its locks, and was refused. */
  refused: (race: Race, space: string) => Promise<void>;
}

const identity = { user: { id: randomUUID() } };

const WRITERS: Writer[] = [
  {
    name: "an update of a task",
    write: ({ tasksId, task }, cp) =>
      cp.updateItem({ databaseId: tasksId, itemId: task, propertiesPatch: { name: "Varnish" } }),
    arrives: async ({ task }, space) => {
      expect(await homeOf(task)).toBe(space);
      expect(await propertiesOf(task)).toMatchObject({ name: "Varnish" });
    },
    refused: async ({ task }) => expect(await propertiesOf(task)).toMatchObject({ name: "Paint" }),
  },
  {
    name: "a new subtask",
    write: ({ relations, task, subtask }, cp) =>
      cp.createRelation({ relationPropertyId: relations.taskParent, callerItemId: subtask, targetItemId: task }),
    arrives: async ({ task, subtask }, space) => {
      expect(await homeOf(subtask)).toBe(space);
      expect(await linkedTo(subtask)).toEqual([task]);
    },
    refused: async ({ subtask }) => {
      expect(await homeOf(subtask)).toBe(owner.tenantId);
      expect(await linkedTo(subtask)).toEqual([]);
    },
  },
  {
    name: "a new edge to a person",
    statement: "INSERT INTO item_relations",
    write: ({ relations, task, person }, cp) =>
      cp.createRelation({ relationPropertyId: relations.taskPeople, callerItemId: task, targetItemId: person }),
    arrives: async ({ person, task }, space) => {
      expect(await homeOf(person)).toBe(owner.tenantId);
      const { rows } = await adminPool.query<{ tenant_id: string; copy_id: string }>(
        "SELECT tenant_id, copy_id FROM project_transfer_copies WHERE original_id = $1",
        [person],
      );
      expect(rows).toMatchObject([{ tenant_id: owner.tenantId }]);
      const copy = rows[0]?.copy_id ?? "";
      expect(await homeOf(copy)).toBe(space);
      expect(await linkedTo(copy)).toEqual([task]);
    },
    refused: async ({ person }) => expect(await linkedTo(person)).toEqual([]),
  },
  {
    name: "a new option of a column",
    write: ({ tools }, cp) => cp.addPropertyOption(tools.kindId, { label: "Sharp" }),
    arrives: async ({ tools }, space) => {
      const { rows } = await adminPool.query("SELECT tenant_id, config FROM properties WHERE id = $1", [tools.kindId]);
      expect(rows).toMatchObject([{ tenant_id: space, config: { options: [{ label: "Sharp" }] } }]);
    },
    refused: async ({ tools }) => {
      const { rows } = await adminPool.query<{ config: { options?: unknown[] } }>(
        "SELECT config FROM properties WHERE id = $1",
        [tools.kindId],
      );
      expect(rows.map((row) => row.config.options ?? [])).toEqual([[]]);
    },
  },
  {
    name: "a new view",
    write: ({ tools }, cp) => cp.createView({ databaseId: tools.id, type: "table", name: "Sharp ones", config: {} }),
    arrives: async ({ tools }, space) =>
      expect(await viewsOf(tools.id)).toEqual([
        { tenant_id: space, name: "All" },
        { tenant_id: space, name: "Sharp ones" },
      ]),
    refused: async ({ tools }, space) => expect(await viewsOf(tools.id)).toEqual([{ tenant_id: space, name: "All" }]),
  },
  {
    name: "a change of a view",
    write: ({ tools }, cp) => cp.patchView({ id: tools.viewId, actor: { type: "user" }, name: "Everything" }),
    arrives: async ({ tools }, space) =>
      expect(await viewsOf(tools.id)).toEqual([{ tenant_id: space, name: "Everything" }]),
    refused: async ({ tools }, space) => expect(await viewsOf(tools.id)).toEqual([{ tenant_id: space, name: "All" }]),
  },
  {
    name: "a view elsewhere that names the project",
    write: ({ tasksId, root, viewName }, cp) =>
      cp.createView({
        databaseId: tasksId,
        type: "table",
        name: viewName,
        config: { sort: [], filter: { type: "relation_in_project_subtree", property: "project", value: root } },
      }),
    arrives: async ({ tasksId, viewName, root }) => {
      const { rows } = await adminPool.query(
        "SELECT config -> 'filter' ->> 'value' AS named FROM views WHERE name = $1",
        [viewName],
      );
      expect(rows).toEqual([{ named: root }]);
      expect(await viewsOf(tasksId)).toContainEqual({ tenant_id: owner.tenantId, name: viewName });
    },
    refused: async ({ tasksId, viewName }) =>
      expect((await viewsOf(tasksId)).map((view) => view.name)).not.toContain(viewName),
  },
  {
    name: "a task that goes to another project",
    write: ({ relations, task, elsewhere }, cp) =>
      cp.setRelation({ relationPropertyId: relations.taskProject, callerItemId: task, targetItemId: elsewhere }),
    arrives: async ({ task, elsewhere }) => {
      expect(await homeOf(task)).toBe(owner.tenantId);
      expect(await linkedTo(task)).toEqual([elsewhere]);
    },
    refused: async ({ task, elsewhere, root }, space) => {
      expect(await homeOf(task)).toBe(space);
      expect(await linkedTo(task)).toEqual([root]);
      expect(await linkedTo(elsewhere)).toEqual([]);
    },
  },
  {
    name: "a task that is taken out of the project",
    write: ({ relations, task }, cp) =>
      cp.setRelation({ relationPropertyId: relations.taskProject, callerItemId: task, targetItemId: null }),
    arrives: async ({ task }) => {
      expect(await homeOf(task)).toBe(owner.tenantId);
      expect(await linkedTo(task)).toEqual([]);
    },
    refused: async ({ task, root }, space) => {
      expect(await homeOf(task)).toBe(space);
      expect(await linkedTo(task)).toEqual([root]);
    },
  },
  {
    // A removal by its edge locks neither end.
    name: "a task whose edge to the project is removed",
    idempotent: true,
    write: ({ relations, task, root }, cp) =>
      cp.deleteRelation({ relationPropertyId: relations.taskProject, callerItemId: task, targetItemId: root }),
    arrives: async ({ task }) => {
      expect(await homeOf(task)).toBe(owner.tenantId);
      expect(await linkedTo(task)).toEqual([]);
    },
    refused: async ({ task, root }, space) => {
      expect(await homeOf(task)).toBe(space);
      expect(await linkedTo(task)).toEqual([root]);
    },
  },
  {
    name: "a person whose edge to a task is removed",
    idempotent: true,
    write: ({ relations, subTask, linkedPerson }, cp) =>
      cp.deleteRelation({
        relationPropertyId: relations.taskPeople,
        callerItemId: subTask,
        targetItemId: linkedPerson,
      }),
    arrives: async ({ linkedPerson, subTask, sub }) => {
      expect(await copiesOf(linkedPerson)).toEqual([]);
      expect(await linkedTo(subTask)).toEqual([sub]);
    },
    refused: async ({ linkedPerson, subTask, sub }) => {
      const copies = await copiesOf(linkedPerson);
      expect(copies).toHaveLength(1);
      expect(await linkedTo(subTask)).toEqual([sub, ...copies].sort());
    },
  },
  {
    name: "a new Inbox card that names the project",
    write: ({ root, cardsId }, _cp, writerPool) =>
      withTransaction(writerPool, (client) =>
        createItemWithClient(
          client,
          { databaseId: cardsId, properties: { kind: "inbox", status: "proposed", referencedItemIds: [root] } },
          { allowedSystemKeys: ["kind", "status", "referencedItemIds"] },
        ),
      ),
    arrives: async ({ root }) =>
      expect(await cardsNaming(root)).toEqual([
        { tenant_id: owner.tenantId, status: "rejected", code: "projectShared" },
      ]),
    refused: async ({ root }) => expect(await cardsNaming(root)).toEqual([]),
  },
  {
    name: "a subproject that goes to the trash",
    idempotent: true,
    write: ({ sub }, cp) => cp.softDeleteItem(owner.world.projectsDatabaseId, sub),
    arrives: async ({ sub, subTask, root }, space) => {
      expect(await homeOf(root)).toBe(space);
      expect(await homeOf(sub)).toBe(owner.tenantId);
      expect(await homeOf(subTask)).toBe(owner.tenantId);
    },
    refused: async ({ sub, subTask }, space) => {
      expect(await homeOf(sub)).toBe(space);
      expect(await homeOf(subTask)).toBe(space);
      const { rows } = await adminPool.query("SELECT deleted_at FROM items WHERE id = $1", [sub]);
      expect(rows).toEqual([{ deleted_at: null }]);
    },
  },
  {
    name: "a new occurrence of a series",
    write: ({ seriesId }, _cp, writerPool) =>
      createTaskOccurrenceMaterializeRouteHandler(writerPool)({
        params: { seriesId, date: "2027-01-09" },
        body: {},
        identity,
      }),
    arrives: async (race, space) =>
      expect(await daysOf(race)).toEqual([
        { tenant_id: space, day: "2027-01-04" },
        { tenant_id: space, day: "2027-01-09" },
      ]),
    refused: async (race, space) => expect(await daysOf(race)).toEqual([{ tenant_id: space, day: "2027-01-04" }]),
  },
  {
    name: "a change of a series",
    write: ({ seriesId }, _cp, writerPool) =>
      createTaskSeriesPatchRouteHandler(writerPool)({ params: { seriesId }, body: { timeFrom: "08:00" }, identity }),
    arrives: async ({ repeating }, space) => {
      expect(await seriesOf(repeating)).toMatchObject([{ tenant_id: space, template: { timeFrom: "08:00" } }]);
      expect(await propertiesOf(repeating)).toMatchObject({ timeFrom: "08:00" });
    },
    refused: async ({ repeating }, space) =>
      expect(await seriesOf(repeating)).toMatchObject([{ tenant_id: space, template: { timeFrom: null } }]),
  },
];

describe("a write beside the move", () => {
  it.each(WRITERS)("$name committed right before the locks counts", async ({ statement = "", write, arrives }) => {
    const race = await newRace();
    const writing = await pausedInCommit(statement, (paused) =>
      owner.world.run(() => write(race, createChokePoint(paused), paused)),
    );
    const move = outcomeOf(runTransferStrictly(pool, race.transfer.id));
    await releaseOnceBlocked(writing, move);

    expect(await writing.outcome).toBe("committed");
    expect(await move).toBe("committed");
    await arrives(race, race.transfer.spaceTenantId);
  });

  it.each(WRITERS)("$name during the move waits for it and is refused", async ({ write, idempotent, refused }) => {
    const race = await newRace();
    const move = await pausedInCommit(MOVE_MARK, (paused) => runTransferStrictly(paused, race.transfer.id));
    const writing = outcomeOf(owner.world.run(() => write(race, owner.world.cp, pool)));
    await releaseOnceBlocked(move, writing);

    expect(await move.outcome).toBe("committed");
    const outcome = await writing;
    expect(idempotent ? outcome === "committed" : isRefusal(outcome), String(outcome)).toBe(true);
    await refused(race, race.transfer.spaceTenantId);
  });
});

it("an edge whose foreign keys are checked after the move has committed is refused", async () => {
  const race = await newRace();
  const linking = await pausedInCommit(
    "INSERT INTO item_relations",
    (paused) =>
      owner.world.run(() =>
        createChokePoint(paused).createRelation({
          relationPropertyId: race.relations.taskPeople,
          callerItemId: race.task,
          targetItemId: race.person,
        }),
      ),
    { checked: false },
  );
  const moving = outcomeOf(runTransferStrictly(pool, race.transfer.id));
  try {
    // What follows the move queues search work, for which it waits for the writer; the move itself does not.
    await vi.waitFor(async () => expect(await homeOf(race.task)).toBe(race.transfer.spaceTenantId), 10_000);
  } finally {
    linking.release();
  }
  expect(await moving).toBe("committed");

  expect(await linking.outcome).toMatchObject({ code: "23503" });
  expect(await linkedTo(race.person)).toEqual([]);
  expect(await homeOf(race.task)).toBe(race.transfer.spaceTenantId);
});

it("a change of only the stored series right before it is taken arrives changed", async () => {
  const race = await newRace();
  // No writer changes the series row alone; raw SQL stands in for one that would.
  const changing = await pausedInCommit("", (paused) =>
    owner.world.run(() =>
      paused.connect().then(async (client) => {
        try {
          await client.query("BEGIN");
          await client.query("SELECT set_config('app.tenant_id', $1, true)", [owner.tenantId]);
          await client.query(
            `UPDATE task_recurrence SET template = jsonb_set(template, '{description}', '"With the big broom"')
                WHERE item_id = $1`,
            [race.repeating],
          );
          await client.query("COMMIT");
        } finally {
          client.release();
        }
      }),
    ),
  );
  const move = outcomeOf(runTransferStrictly(pool, race.transfer.id));
  await releaseOnceBlocked(changing, move);

  expect(await move).toBe("committed");
  expect(await seriesOf(race.repeating)).toMatchObject([
    { tenant_id: race.transfer.spaceTenantId, template: { description: "With the big broom" } },
  ]);
});

it("other work of the same person and of a second user does not wait for the move", async () => {
  const race = await newRace();
  const elsewhere = await other.world.newProject({ name: "Elsewhere" });
  const move = await pausedInCommit(MOVE_MARK, (paused) => runTransferStrictly(paused, race.transfer.id));
  try {
    const inside = outcomeOf(
      owner.world.run(() =>
        owner.world.cp.updateItem({
          databaseId: race.tasksId,
          itemId: race.task,
          propertiesPatch: { name: "Varnish" },
        }),
      ),
    );
    // The one that waits shows that the move holds its locks while the others go on.
    const waiting = await waitForBackendBlockedBy(adminPool, move.pid);

    const created = await Promise.all([
      owner.world.newLinkedItem("tasks", "project", race.elsewhere, { name: "Unrelated" }),
      other.world.newLinkedItem("tasks", "project", elsewhere, { name: "Unrelated" }),
    ]);

    expect(await linkedTo(created[0])).toEqual([race.elsewhere]);
    expect(await linkedTo(created[1])).toEqual([elsewhere]);
    expect(await waitForBackendBlockedBy(adminPool, move.pid)).toBe(waiting);
    move.release();
    expect(await inside).toBeInstanceOf(NotFoundError);
  } finally {
    move.release();
  }
  expect(await move.outcome).toBe("committed");
  await vi.waitFor(async () => expect(await homeOf(race.task)).toBe(race.transfer.spaceTenantId));
});
