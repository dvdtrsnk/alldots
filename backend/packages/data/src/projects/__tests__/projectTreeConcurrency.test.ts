import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import * as relationsStore from "../../chokePoint/relationsStore.js";
import { setRelationWithClient } from "../../chokePoint/relationOps.js";
import { withTransaction } from "../../db/pool.js";
import { ValidationError } from "../../errors.js";
import { createProjectTreeWorld, type ProjectTreeWorld } from "../../testSupport/projectTreeFixtures.js";
import { holdTransaction, outcomeOf } from "../../testSupport/heldTransaction.js";
import { waitForBackendBlockedBy } from "../../testSupport/lockWaits.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { lockProjectTree, PROJECT_TREE_MAX_DEPTH } from "../projectTree.js";

// Seeding the system databases of one tenant is the slow part of this file.
const SEEDING_TEST_TIMEOUT_MS = 120_000;
// Enough connections for the ring below, the held transaction and the writes that wait behind it.
const POOL_SIZE = 12;

let admin: Pool;
let pool: Pool;
let world: ProjectTreeWorld;
let definitionId: string;

/** Runs `work` in a transaction of the tenant and keeps it open afterwards. */
const hold = (work: (client: PoolClient) => Promise<unknown>) => holdTransaction((fn) => world.run(fn), pool, work);

function expectRefusalCode(outcome: unknown, code: string): void {
  expect(outcome).toBeInstanceOf(ValidationError);
  expect(outcome).toMatchObject({ details: { code } });
}

/** Moves `child` under `parent` inside the caller's transaction, as the production write of a move does. */
function moveInTransaction(client: PoolClient, child: string, parent: string) {
  return setRelationWithClient(client, {
    relationPropertyId: world.parentPropertyId,
    callerItemId: child,
    targetItemId: parent,
  });
}

describe("concurrent writes of the project tree", () => {
  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data", { max: POOL_SIZE });
    await resetDatabase(admin);
    world = await createProjectTreeWorld(pool, await createTestTenant(admin));
    const property = await world.run(() => world.cp.getProperty(world.subprojectsPropertyId));
    const id = property?.config.relationDefinitionId;
    if (typeof id !== "string") throw new Error("Projects.subprojects has no relation definition");
    definitionId = id;
  }, SEEDING_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await pool.end();
    await admin.end();
  });

  /**
   * Two moves that are fine alone and not together. The first stays open after its write; the second then starts and
   * has to wait for it, so it decides against the first one's result instead of the tree it saw before.
   */
  async function runOverlapping(
    first: (client: PoolClient) => Promise<unknown>,
    second: () => Promise<unknown>,
  ): Promise<unknown> {
    const held = await hold(first);
    const secondOutcome = outcomeOf(second());
    try {
      // The second write waits for a lock the first holds; it has not committed or been refused yet.
      await waitForBackendBlockedBy(admin, held.pid);
    } finally {
      held.release();
    }
    await held.done;
    return secondOutcome;
  }

  describe.each([
    ["the first move holds", "a"],
    ["the second move holds", "b"],
  ] as const)("when %s the tree while the other waits", (_label, firstMover) => {
    it("lets only one of two moves that together close a cycle commit", async () => {
      // a -> b and c -> d. `c` under `b` and `a` under `d` are each fine alone; together they close a ring.
      const [a, b] = await world.newChain(2);
      const [c, d] = await world.newChain(2);
      const moveC = (client: PoolClient) => moveInTransaction(client, c!, b!);
      const moveA = (client: PoolClient) => moveInTransaction(client, a!, d!);
      const [first, second] = firstMover === "a" ? [moveA, moveC] : [moveC, moveA];

      const outcome = await runOverlapping(first, () => world.run(() => withTransaction(pool, second)));

      expectRefusalCode(outcome, "projectParentCycle");
      const committed = firstMover === "a" ? { child: a!, parent: d! } : { child: c!, parent: b! };
      const refused = firstMover === "a" ? { child: c!, parent: b! } : { child: a!, parent: d! };
      expect(await world.parentOf(committed.child)).toBe(committed.parent);
      expect(await world.parentOf(refused.child)).toBeNull();
    });

    it("lets only one of two moves that together pass the deepest level commit", async () => {
      // Six levels above, a subtree of four below, one more project: 6 + 4 + 1 = 11 levels together, 10 at most alone.
      const upper = await world.newChain(PROJECT_TREE_MAX_DEPTH - 4);
      const lower = await world.newChain(4);
      const extra = await world.newProject();
      const moveSubtree = (client: PoolClient) => moveInTransaction(client, lower[0]!, upper.at(-1)!);
      const moveExtra = (client: PoolClient) => moveInTransaction(client, extra, lower.at(-1)!);
      const [first, second] = firstMover === "a" ? [moveSubtree, moveExtra] : [moveExtra, moveSubtree];

      const outcome = await runOverlapping(first, () => world.run(() => withTransaction(pool, second)));

      expect(outcome).toBeInstanceOf(ValidationError);
      expect(outcome).toMatchObject({ details: { code: "projectDepthExceeded", maxDepth: PROJECT_TREE_MAX_DEPTH } });
      const subtreeUnder = await world.parentOf(lower[0]!);
      const extraUnder = await world.parentOf(extra);
      if (firstMover === "a") {
        expect(subtreeUnder).toBe(upper.at(-1));
        expect(extraUnder).toBeNull();
      } else {
        expect(subtreeUnder).toBeNull();
        expect(extraUnder).toBe(lower.at(-1));
      }
    });
  });

  it("lets a ring of moves commit all but the one that closes it, whichever order they run in", async () => {
    const ring = await Promise.all(Array.from({ length: 6 }, () => world.newProject()));
    const results = await Promise.allSettled(
      ring.map((project, index) => world.setParent(project, ring[(index + 1) % ring.length]!)),
    );

    const refused = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(ring.length - 1);
    expect(refused).toHaveLength(1);
    expectRefusalCode(refused[0]?.reason, "projectParentCycle");
    const parents = await Promise.all(ring.map((project) => world.parentOf(project)));
    expect(parents.filter((parent) => parent === null)).toHaveLength(1);
  });

  it("does not make a write of a relation that does not reach Projects wait", async () => {
    const project = await world.newProject();
    const person = await world.newLinkedItem("people", "projects", project);
    const event = (
      await world.run(() =>
        world.cp.createItem({
          databaseId: world.databaseId("events"),
          properties: { name: "Meeting", date: "2026-12-15" },
        }),
      )
    ).id;
    const held = await hold(async (client) => {
      await moveInTransaction(client, await world.newProject(), project);
    });
    try {
      // An event's people are an edge of another relation that reaches no project: the tree's locks are not its
      // business. A task's project is, see `projectTreeAnnouncementRace.test.ts`.
      await world.link("events", "people", event, person);
    } finally {
      held.release();
    }
    await held.done;
  });

  describe("a write that removes an edge takes the locks of the tree before it touches the edge row", () => {
    const removals = [
      ["a move to null", (child: string) => world.setParent(child, null)],
      ["a delete from the child's side", (child: string, parent: string) => world.removeParent(child, parent)],
      ["a delete from the parent's side", (child: string, parent: string) => world.removeSubproject(parent, child)],
    ] as const;

    it.each(removals)("%s", async (_name, remove) => {
      const [parent, child] = await world.newChain(2);
      // The holder owns the cardinality lock of the definition, as any edge write does for its whole transaction.
      const holder = await hold((client) => relationsStore.lockRelationDefinition(client, definitionId));
      const removal = outcomeOf(remove(child!, parent!));
      let rowFree = false;
      try {
        await waitForBackendBlockedBy(admin, holder.pid);
        // The write waits at the lock: it has not deleted, so nobody else's lock on the edge row is in its way.
        await world.run(() =>
          withTransaction(pool, async (client) => {
            const { rows } = await client.query<{ id: string }>(
              `SELECT id FROM item_relations WHERE relation_definition_id = $1 AND item_a = $2 AND item_b = $3
                 FOR UPDATE NOWAIT`,
              [definitionId, parent, child],
            );
            rowFree = rows.length === 1;
          }),
        );
      } finally {
        holder.release();
      }
      await holder.done;

      expect(await removal).toBe("committed");
      expect(rowFree).toBe(true);
      expect(await world.parentOf(child!)).toBeNull();
    });
  });

  it("makes a write of an edge wait for the projects tree lock of its tenant, already holding the definition's lock", async () => {
    const parent = await world.newProject();
    const child = await world.newProject();
    const holder = await hold((client) => lockProjectTree(client));
    const write = outcomeOf(world.setParent(child, parent));
    let definitionLockHeld: boolean | undefined;
    try {
      await waitForBackendBlockedBy(admin, holder.pid);
      // The holder owns the tree lock alone, so the definition's lock is held by the write that waits for the tree
      // lock: the guard takes the definition's lock first.
      definitionLockHeld = !(await world.run(() =>
        withTransaction(admin, (client) => relationsStore.tryLockRelationDefinition(client, definitionId)),
      ));
    } finally {
      holder.release();
    }
    await holder.done;

    expect(definitionLockHeld).toBe(true);

    expect(await write).toBe("committed");
    expect(await world.parentOf(child)).toBe(parent);
  });
});
