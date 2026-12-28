import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { itemDeleteWithClient } from "../../chokePoint/itemTrash.js";
import { createRelationWithClient, setRelationWithClient } from "../../chokePoint/relationOps.js";
import { setInvalidationHook, type InvalidationEvent } from "../../realtimeHook.js";
import { createActionQueueAffinity } from "../../scheduler/actions.js";
import { holdTransaction, outcomeOf } from "../../testSupport/heldTransaction.js";
import { waitForBackendBlockedBy } from "../../testSupport/lockWaits.js";
import { createProjectTreeWorld, type ProjectTreeWorld } from "../../testSupport/projectTreeFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";

// Seeding the system databases of one tenant is the slow part of this file.
const SEEDING_TEST_TIMEOUT_MS = 120_000;
// Enough connections for the held transaction and the writes that wait behind it.
const POOL_SIZE = 12;
// How long a write that must not wait is given before the test calls it stuck.
const NOT_WAITING_PATIENCE_MS = 5_000;

type RelationEvent = Extract<InvalidationEvent, { scope: "relation" }>;

let admin: Pool;
let pool: Pool;
let world: ProjectTreeWorld;
let tasksProjectPropertyId: string;
let events: InvalidationEvent[] = [];

beforeAll(async () => {
  admin = getTestPool();
  pool = await createRuntimeRolePool(admin, "alldots_data", { max: POOL_SIZE });
  await resetDatabase(admin);
  world = await createProjectTreeWorld(pool, await createTestTenant(admin));
  const properties = await world.run(() => world.cp.listProperties(world.databaseId("tasks")));
  const property = properties.find((candidate) => candidate.key === "project");
  if (!property) throw new Error("Missing tasks property project");
  tasksProjectPropertyId = property.id;
}, SEEDING_TEST_TIMEOUT_MS);

afterAll(async () => {
  await pool.end();
  await admin.end();
});

beforeEach(() => {
  events = [];
  setInvalidationHook((event) => events.push(event));
});

afterEach(() => {
  setInvalidationHook(() => {});
});

const hold = (work: (client: PoolClient) => Promise<unknown>) => holdTransaction((fn) => world.run(fn), pool, work);

/** Moves `child` under `parent`, or out of its parent for `null`, inside the caller's transaction. */
function moveInTransaction(client: PoolClient, child: string, parent: string | null) {
  return setRelationWithClient(client, {
    relationPropertyId: world.parentPropertyId,
    callerItemId: child,
    targetItemId: parent,
  });
}

/** The relation events in the order they went out. */
const relationEvents = (): RelationEvent[] =>
  events.filter((event): event is RelationEvent => event.scope === "relation");

const eventsAbout = (itemId: string): RelationEvent[] => relationEvents().filter((event) => event.itemId === itemId);

/** `propertyKey/op` of each event about `itemId`, in the order they went out. */
const saidAbout = (itemId: string): string[] => eventsAbout(itemId).map((event) => `${event.propertyKey}/${event.op}`);

/** The event an ancestor gets for an edge between one of its subprojects and a record of `counterpartDatabaseId`. */
function ancestorEvent(
  itemId: string,
  counterpartDatabaseId: string,
  propertyKey: string,
  op: "put" | "delete",
): RelationEvent {
  return { scope: "relation", databaseId: world.projectsDatabaseId, counterpartDatabaseId, itemId, propertyKey, op };
}

/** Where the first event about `itemId` for a record of `counterpartDatabaseId` stands in the order, -1 for none. */
const positionOf = (itemId: string, counterpartDatabaseId: string): number =>
  relationEvents().findIndex(
    (event) => event.itemId === itemId && event.counterpartDatabaseId === counterpartDatabaseId,
  );

const newTask = async (): Promise<string> =>
  (await world.run(() => world.cp.createItem({ databaseId: world.databaseId("tasks"), properties: {} }))).id;

/**
 * A project D below a project A, and a project B that A is not part of yet: the move of A under B gives D the ancestor
 * B. A writer that reads D's ancestors before the move commits sees A alone, one that reads after it A and B.
 */
async function newRaceTree() {
  const [a, d] = await world.newChain(2);
  const b = await world.newProject();
  return { a: a!, b, d: d! };
}

/**
 * Starts `write` while `held` is open and has not committed, checks that it waits for a lock the held transaction
 * owns, lets the held transaction commit and returns how the write ended. The events are cleared first, so what is
 * checked is what the two transactions announce.
 */
async function writeWhile(
  openTransaction: (client: PoolClient) => Promise<unknown>,
  write: () => Promise<unknown>,
): Promise<unknown> {
  events = [];
  const held = await hold(openTransaction);
  const outcome = outcomeOf(write());
  try {
    await waitForBackendBlockedBy(admin, held.pid);
    // Neither transaction has committed: nothing went out.
    expect(relationEvents()).toEqual([]);
  } finally {
    held.release();
  }
  await held.done;
  return outcome;
}

describe("a project's ancestors are announced against the tree a concurrent move leaves", () => {
  describe("a content edge written while a move of an ancestor is open", () => {
    it("waits for the move and then announces the ancestor the move added, after the move's own announcements", async () => {
      const { a, b, d } = await newRaceTree();
      const task = await newTask();

      const outcome = await writeWhile(
        (client) => moveInTransaction(client, a, b),
        () => world.link("tasks", "project", task, d),
      );

      expect(outcome).toBe("committed");
      const tasksDatabaseId = world.databaseId("tasks");
      expect(eventsAbout(a)).toContainEqual(ancestorEvent(a, tasksDatabaseId, "tasks", "put"));
      expect(eventsAbout(b)).toContainEqual(ancestorEvent(b, tasksDatabaseId, "tasks", "put"));
      // B hears of the move first and of the task after: the task is committed when the second announcement arrives.
      const moveForB = positionOf(b, world.projectsDatabaseId);
      expect(moveForB).toBeGreaterThanOrEqual(0);
      expect(positionOf(b, tasksDatabaseId)).toBeGreaterThan(moveForB);
    });

    it("waits for the move and then announces the ancestors it left when the edge is removed", async () => {
      const { a, b, d } = await newRaceTree();
      await world.setParent(a, b);
      const task = await world.newLinkedItem("tasks", "project", d);

      // The move takes A out of B again; the writer that unlinks the task reads D's chain after it: A alone.
      const outcome = await writeWhile(
        (client) => moveInTransaction(client, a, null),
        () =>
          world.run(() =>
            world.cp.deleteRelation({
              relationPropertyId: tasksProjectPropertyId,
              callerItemId: task,
              targetItemId: d,
            }),
          ),
      );

      expect(outcome).toBe("committed");
      const tasksDatabaseId = world.databaseId("tasks");
      expect(eventsAbout(a)).toContainEqual(ancestorEvent(a, tasksDatabaseId, "tasks", "delete"));
      // B was announced by the move that took A out of it, and is no ancestor of D any more.
      expect(positionOf(b, tasksDatabaseId)).toBe(-1);
    });

    it("waits and announces the same for an edge written from the project's side", async () => {
      const { a, b, d } = await newRaceTree();
      const task = await newTask();
      const projectProperties = await world.run(() => world.cp.listProperties(world.projectsDatabaseId));
      const tasksOfProject = projectProperties.find((property) => property.key === "tasks");
      if (!tasksOfProject) throw new Error("Missing Projects property tasks");

      const outcome = await writeWhile(
        (client) => moveInTransaction(client, a, b),
        () =>
          world.run(() =>
            world.cp.createRelation({ relationPropertyId: tasksOfProject.id, callerItemId: d, targetItemId: task }),
          ),
      );

      expect(outcome).toBe("committed");
      expect(eventsAbout(b)).toContainEqual(ancestorEvent(b, world.databaseId("tasks"), "tasks", "put"));
    });
  });

  describe("a project trashed or restored while a move of its parent is open", () => {
    it.each([
      ["trashed", ["subprojects/put", "subprojects/delete"]],
      ["restored", ["subprojects/put", "subprojects/put"]],
    ] as const)("waits for the move and then announces the new ancestors when it is %s", async (action, expected) => {
      const [parent, project] = await world.newChain(2);
      const newGrandparent = await world.newProject();
      if (action === "restored") await world.trash(project!);

      const outcome = await writeWhile(
        (client) => moveInTransaction(client, parent!, newGrandparent),
        () => (action === "trashed" ? world.trash(project!) : world.restore(project!)),
      );

      expect(outcome).toBe("committed");
      // The move announced the new grandparent first; the new ancestor of the project follows, after the commit.
      expect(saidAbout(newGrandparent)).toEqual(expected);
    });
  });

  describe("a move started while a writer that reads the ancestors has not committed", () => {
    it("waits for a content edge to commit, so the record is committed before the move announces", async () => {
      const { a, b, d } = await newRaceTree();
      const task = await newTask();
      events = [];
      const held = await hold((client) =>
        createRelationWithClient(client, {
          relationPropertyId: tasksProjectPropertyId,
          callerItemId: task,
          targetItemId: d,
        }),
      );
      const move = outcomeOf(world.setParent(a, b));
      try {
        await waitForBackendBlockedBy(admin, held.pid);
        expect(await world.parentOf(a)).toBeNull();
        expect(relationEvents()).toEqual([]);
      } finally {
        held.release();
      }
      await held.done;

      expect(await move).toBe("committed");
      expect(await world.parentOf(a)).toBe(b);
      // The record's announcement went out when its transaction committed, the move's after it.
      const forTask = positionOf(a, world.databaseId("tasks"));
      expect(forTask).toBeGreaterThanOrEqual(0);
      expect(positionOf(b, world.projectsDatabaseId)).toBeGreaterThan(forTask);
    });

    it("waits for a trash to commit, so the project is trashed before the move announces", async () => {
      const [parent, project] = await world.newChain(2);
      const newGrandparent = await world.newProject();
      events = [];
      const held = await hold((client) =>
        itemDeleteWithClient(client, world.projectsDatabaseId, project!, {
          queueAffinity: createActionQueueAffinity(),
        }),
      );
      const move = outcomeOf(world.setParent(parent!, newGrandparent));
      try {
        await waitForBackendBlockedBy(admin, held.pid);
        expect(await world.parentOf(parent!)).toBeNull();
        expect(relationEvents()).toEqual([]);
      } finally {
        held.release();
      }
      await held.done;

      expect(await move).toBe("committed");
      expect(await world.parentOf(parent!)).toBe(newGrandparent);
      // The trash announced the parent it saw; the move, after the trash committed, announced the new grandparent.
      expect(saidAbout(parent!)).toEqual(["subprojects/delete", "parent/put"]);
      expect(saidAbout(newGrandparent)).toEqual(["subprojects/put"]);
    });
  });

  it("lets two writers of content edges to projects go on side by side, as the lock is shared", async () => {
    const { d } = await newRaceTree();
    const first = await newTask();
    const file = (await world.run(() => world.cp.createItem({ databaseId: world.databaseId("files"), properties: {} })))
      .id;
    const held = await hold((client) =>
      createRelationWithClient(client, {
        relationPropertyId: tasksProjectPropertyId,
        callerItemId: first,
        targetItemId: d,
      }),
    );
    let settled: unknown;
    try {
      // The first writer holds the tree lock shared and has not committed. The second writes an edge of another
      // relation, so the definition's own lock is not in its way, and takes the tree lock shared as well.
      const outcome = outcomeOf(world.link("files", "projects", file, d));
      settled = await Promise.race([
        outcome,
        new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), NOT_WAITING_PATIENCE_MS)),
      ]);
    } finally {
      held.release();
    }
    await held.done;

    expect(settled).toBe("committed");
  });
});
