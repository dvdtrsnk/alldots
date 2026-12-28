import "../../domainWriteHooks.js";
import { Client, type Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createMailProjectTreeWorld,
  type MailProjectTreeWorld,
  type ReceivedThread,
} from "../../testSupport/mailProjectTreeFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { activeProjectsMatchingMailThread, threadProjectSignalsLinkResolver } from "../projectMailSignals.js";

const DOMAIN = "acme.test";
const SENDER = `jana@${DOMAIN}`;

let admin: Pool;
let pool: Pool;
let world: MailProjectTreeWorld;

/** A thread from `SENDER`, which the signals of a project name by their domain. */
const received = (target = world): Promise<ReceivedThread> => target.receive({ from: SENDER });

const matches = (thread: ReceivedThread, target = world): Promise<string[]> =>
  target.read((client) => activeProjectsMatchingMailThread(client, thread.threadId));

/** A project with the signals of the thread's domain. */
async function signalled(name: string, status = "inProgress", target = world): Promise<string> {
  const projectId = await target.project(name, status);
  await target.saveSignals(projectId, { domains: [DOMAIN] });
  return projectId;
}

/** `parent` becomes the parent of each child. */
async function nest(parent: string, ...children: string[]): Promise<void> {
  for (const child of children) await world.tree.setParent(child, parent);
}

const sorted = (ids: readonly string[]): string[] => [...ids].sort();

describe("explicit mail signals in the project tree", () => {
  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data", { max: 8 });
  });
  beforeEach(async () => {
    await resetDatabase(admin);
    world = await createMailProjectTreeWorld(pool, admin, await createTestTenant(admin));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    await pool.end();
    await admin.end();
  });

  describe("matches on one ancestor chain", () => {
    it("gives the child alone when a parent and its child both match", async () => {
      const parent = await signalled("Parent project");
      const child = await signalled("Child project");
      await nest(parent, child);
      expect(await matches(await received())).toEqual([child]);
    });

    it("gives the deepest of a chain of three levels, whichever projects match", async () => {
      const root = await signalled("Root project");
      const middle = await signalled("Middle project");
      const leaf = await signalled("Leaf project");
      await world.tree.setParent(middle, root);
      await world.tree.setParent(leaf, middle);
      expect(await matches(await received())).toEqual([leaf]);
    });

    it("gives the deepest when a level between two matches has no signals", async () => {
      const root = await signalled("Root project");
      const middle = await world.project("Middle project");
      const leaf = await signalled("Leaf project");
      await world.tree.setParent(middle, root);
      await world.tree.setParent(leaf, middle);
      expect(await matches(await received())).toEqual([leaf]);
    });

    it("gives the deepest when one project matches by the address of its people and the other by its own signals", async () => {
      const parent = await world.project("Parent project");
      await world.addPerson(parent, SENDER);
      const child = await signalled("Child project");
      await nest(parent, child);
      expect(await matches(await received())).toEqual([child]);
    });

    it("gives the deepest when a project that is no candidate lies between the matches", async () => {
      const root = await signalled("Root project");
      const finished = await signalled("Finished project", "done");
      const leaf = await signalled("Leaf project", "longTerm");
      await world.tree.setParent(finished, root);
      await world.tree.setParent(leaf, finished);
      expect(await matches(await received())).toEqual([leaf]);
    });

    it("gives the parent when its child no longer is a candidate", async () => {
      const parent = await signalled("Parent project");
      const child = await signalled("Child project", "done");
      await nest(parent, child);
      expect(await matches(await received())).toEqual([parent]);
    });

    it("lets the link rule write the deepest match as an inherited value with that project as its source", async () => {
      const parent = await signalled("Parent project");
      const child = await signalled("Child project");
      await nest(parent, child);
      const thread = await received();

      const resolution = await world.read((client) =>
        threadProjectSignalsLinkResolver.resolve(client, thread.threadItemId),
      );

      expect(resolution).toEqual({
        values: [child],
        sources: [{ kind: "item", sourceItemId: child, sourcePropertyKey: "mailSignals" }],
      });
    });
  });

  describe("matches that are not on one chain", () => {
    it("keeps both of two siblings", async () => {
      const parent = await world.project("Parent project");
      const first = await signalled("First child");
      const second = await signalled("Second child");
      await nest(parent, first, second);
      expect(await matches(await received())).toEqual(sorted([first, second]));
    });

    it("keeps a parent and its two children, which is a tree and no chain", async () => {
      const parent = await signalled("Parent project");
      const first = await signalled("First child");
      const second = await signalled("Second child");
      await nest(parent, first, second);
      expect(await matches(await received())).toEqual(sorted([parent, first, second]));
    });

    it("keeps a chain together with a project outside it", async () => {
      const parent = await signalled("Parent project");
      const child = await signalled("Child project");
      const unrelated = await signalled("Unrelated project");
      await nest(parent, child);
      expect(await matches(await received())).toEqual(sorted([parent, child, unrelated]));
    });

    it("keeps two projects that have no parent", async () => {
      const first = await signalled("First project");
      const second = await signalled("Second project");
      expect(await matches(await received())).toEqual(sorted([first, second]));
    });

    it("keeps a parent and a child when a trashed project between them breaks the chain", async () => {
      const parent = await signalled("Parent project");
      const middle = await world.project("Middle project");
      const child = await signalled("Child project");
      await world.tree.setParent(middle, parent);
      await world.tree.setParent(child, middle);
      await world.tree.trash(middle);
      expect(await matches(await received())).toEqual(sorted([parent, child]));
    });

    it("gives no resolution for the link rule when the matches are not on one chain", async () => {
      const parent = await world.project("Parent project");
      const first = await signalled("First child");
      const second = await signalled("Second child");
      await nest(parent, first, second);
      const thread = await received();

      const resolution = await world.read((client) =>
        threadProjectSignalsLinkResolver.resolve(client, thread.threadItemId),
      );

      expect(resolution).toEqual({ values: [], sources: [] });
    });
  });

  describe("signals are not inherited", () => {
    it("does not match a child by the signals of its parent", async () => {
      const parent = await signalled("Parent project");
      const child = await world.project("Child project");
      await nest(parent, child);
      expect(await matches(await received())).toEqual([parent]);
    });

    it("does not match a parent by the signals of its child", async () => {
      const parent = await world.project("Parent project");
      const child = await signalled("Child project");
      await nest(parent, child);
      expect(await matches(await received())).toEqual([child]);
    });

    it("does not match a project by the address of the people of its parent", async () => {
      const parent = await world.project("Parent project");
      await world.addPerson(parent, SENDER);
      const child = await world.project("Child project");
      await nest(parent, child);
      expect(await matches(await received())).toEqual([parent]);
    });
  });

  describe("the cost per thread", () => {
    const chainStatements = (query: { mock: { calls: unknown[][] } }): number =>
      query.mock.calls.filter(([text]) => typeof text === "string" && text.includes("project_chain")).length;

    it("reads the ancestors of all matches in one statement however many match", async () => {
      const chain: string[] = [];
      for (let level = 1; level <= 6; level += 1) {
        const projectId = await signalled(`Level ${level}`);
        const above = chain.at(-1);
        if (above !== undefined) await world.tree.setParent(projectId, above);
        chain.push(projectId);
      }
      const thread = await received();
      const query = vi.spyOn(Client.prototype, "query");

      expect(await matches(thread)).toEqual([chain.at(-1)]);

      expect(chainStatements(query)).toBe(1);
    });

    it("reads no ancestors when one project matches or none does", async () => {
      await signalled("Only project");
      const matching = await received();
      const stranger = await world.receive({ from: "stranger@other.test" });
      const query = vi.spyOn(Client.prototype, "query");

      expect(await matches(matching)).toHaveLength(1);
      expect(await matches(stranger)).toEqual([]);

      expect(chainStatements(query)).toBe(0);
    });
  });

  describe("tenant isolation", () => {
    it("narrows the matches of each tenant to its own deepest project", async () => {
      const mineParent = await signalled("Parent project");
      const mineChild = await signalled("Child project");
      await nest(mineParent, mineChild);
      const other = await createMailProjectTreeWorld(pool, admin, await createTestTenant(admin));
      const theirParent = await signalled("Parent project", "inProgress", other);
      const theirChild = await signalled("Child project", "inProgress", other);
      await other.tree.setParent(theirChild, theirParent);

      expect(await matches(await received())).toEqual([mineChild]);
      expect(await matches(await received(other), other)).toEqual([theirChild]);
    });
  });
});
