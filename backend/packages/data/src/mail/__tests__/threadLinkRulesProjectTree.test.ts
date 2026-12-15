import "../../domainWriteHooks.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import {
  createMailProjectTreeWorld,
  type MailProjectTreeWorld,
  type ReceivedThread,
} from "../../testSupport/mailProjectTreeFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { threadProjectLinkResolver } from "../threadLinkRules.js";

let admin: Pool;
let pool: Pool;
let world: MailProjectTreeWorld;

/** A project of the status that belongs to `company`. */
async function companyProject(name: string, company: string, status = "inProgress"): Promise<string> {
  const projectId = await world.project(name, status);
  await world.addProjectToCompany(projectId, company);
  return projectId;
}

/** A thread of a sender nobody knows, whose company the user sets, and the propagation that follows. */
async function threadOf(company: string): Promise<ReceivedThread> {
  const thread = await world.receive({ from: "stranger@elsewhere.test" });
  await world.setThreadCompany(thread.threadItemId, company);
  await world.runPropagation();
  return thread;
}

const projectsOf = (thread: ReceivedThread): Promise<string[]> => world.threadProjects(thread.threadItemId);

const resolve = (thread: ReceivedThread) =>
  world.read((client) => threadProjectLinkResolver.resolve(client, thread.threadItemId));

const affected = (changed: string, afterId: string | null = null, limit = 100) =>
  world.read((client) => threadProjectLinkResolver.affectedItemIds(client, changed, afterId, limit));

async function projectLink(thread: ReceivedThread) {
  const links = await world.tree.run(() => world.tree.cp.getValueLinksForItems([thread.threadItemId]));
  return links.get(thread.threadItemId)?.project;
}

describe("the thread project rule in the project tree", () => {
  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data", { max: 8 });
  });
  beforeEach(async () => {
    await resetDatabase(admin);
    world = await createMailProjectTreeWorld(pool, admin, await createTestTenant(admin));
  });
  afterAll(async () => {
    await pool.end();
    await admin.end();
  });

  describe("the topmost project of a company", () => {
    it("gives the parent when the company's only active projects are a parent and its child, as an inherited value with the company as its source", async () => {
      const company = await world.newCompany("Acme");
      const parent = await companyProject("Parent project", company);
      const child = await companyProject("Child project", company);
      await world.tree.setParent(child, parent);

      const thread = await threadOf(company);

      expect(await projectsOf(thread)).toEqual([parent]);
      expect(await projectLink(thread)).toMatchObject({
        valueKind: "inherited",
        sources: [{ kind: "item", itemId: company, databaseKey: "companies", propertyKey: "projects" }],
      });
    });

    it("resolves to that project and the company as its source", async () => {
      const company = await world.newCompany("Acme");
      const parent = await companyProject("Parent project", company);
      await world.tree.setParent(await companyProject("Child project", company), parent);
      const thread = await world.receive();
      await world.setThreadCompany(thread.threadItemId, company);

      expect(await resolve(thread)).toEqual({
        values: [parent],
        sources: [{ kind: "item", sourceItemId: company, sourcePropertyKey: "projects" }],
      });
    });

    it("gives the root of a chain of three levels", async () => {
      const company = await world.newCompany("Acme");
      const root = await companyProject("Root project", company);
      const middle = await companyProject("Middle project", company);
      const leaf = await companyProject("Leaf project", company);
      await world.tree.setParent(middle, root);
      await world.tree.setParent(leaf, middle);

      expect(await projectsOf(await threadOf(company))).toEqual([root]);
    });

    it("gives the parent of several children, which are siblings of each other", async () => {
      const company = await world.newCompany("Acme");
      const parent = await companyProject("Parent project", company);
      const first = await companyProject("First child", company);
      const second = await companyProject("Second child", company);
      await world.tree.setParent(first, parent);
      await world.tree.setParent(second, parent);

      expect(await projectsOf(await threadOf(company))).toEqual([parent]);
    });

    it("gives the parent when a project between the parent and a child is not the company's", async () => {
      const company = await world.newCompany("Acme");
      const parent = await companyProject("Parent project", company);
      const middle = await world.project("Middle project");
      const leaf = await companyProject("Leaf project", company);
      await world.tree.setParent(middle, parent);
      await world.tree.setParent(leaf, middle);

      expect(await projectsOf(await threadOf(company))).toEqual([parent]);
    });

    it("counts only the active projects, so that a finished parent gives way to its active child", async () => {
      const company = await world.newCompany("Acme");
      const finished = await companyProject("Finished project", company, "done");
      const child = await companyProject("Child project", company);
      await world.tree.setParent(child, finished);

      expect(await projectsOf(await threadOf(company))).toEqual([child]);
    });

    it("gives the root of a chain when a project of the chain between its ends is finished, and for a long-term parent", async () => {
      const company = await world.newCompany("Acme");
      const root = await companyProject("Root project", company, "longTerm");
      const finished = await companyProject("Finished project", company, "done");
      const leaf = await companyProject("Leaf project", company);
      await world.tree.setParent(finished, root);
      await world.tree.setParent(leaf, finished);

      expect(await projectsOf(await threadOf(company))).toEqual([root]);
    });
  });

  describe("no project", () => {
    it("gives none for two siblings, as neither is an ancestor of the other", async () => {
      const company = await world.newCompany("Acme");
      const parent = await world.project("Parent project");
      const first = await companyProject("First child", company);
      const second = await companyProject("Second child", company);
      await world.tree.setParent(first, parent);
      await world.tree.setParent(second, parent);
      const thread = await threadOf(company);

      expect(await projectsOf(thread)).toEqual([]);
      expect(await projectLink(thread)).toBeUndefined();
    });

    it("gives none for a parent with its child and a project that lies in another tree", async () => {
      const company = await world.newCompany("Acme");
      const parent = await companyProject("Parent project", company);
      await world.tree.setParent(await companyProject("Child project", company), parent);
      await companyProject("Unrelated project", company);

      expect(await projectsOf(await threadOf(company))).toEqual([]);
    });

    it("gives none for two projects without a parent", async () => {
      const company = await world.newCompany("Acme");
      await companyProject("First project", company);
      await companyProject("Second project", company);

      expect(await projectsOf(await threadOf(company))).toEqual([]);
    });

    it("gives none when a trashed project between a parent and a child breaks the chain", async () => {
      const company = await world.newCompany("Acme");
      const parent = await companyProject("Parent project", company);
      const middle = await world.project("Middle project");
      const leaf = await companyProject("Leaf project", company);
      await world.tree.setParent(middle, parent);
      await world.tree.setParent(leaf, middle);
      await world.tree.trash(middle);

      expect(await projectsOf(await threadOf(company))).toEqual([]);
    });

    it("still gives the single active project of a company that has one, with or without a parent", async () => {
      const company = await world.newCompany("Acme");
      const parent = await world.project("Parent project");
      const only = await companyProject("Only project", company);
      await world.tree.setParent(only, parent);

      expect(await projectsOf(await threadOf(company))).toEqual([only]);

      const rootCompany = await world.newCompany("Acme root");
      const root = await companyProject("Root project", rootCompany);
      expect(await projectsOf(await threadOf(rootCompany))).toEqual([root]);
    });
  });

  describe("a change of the tree recomputes the threads", () => {
    it("gives a thread the parent once two projects of its company are nested, and takes it away when they no longer are", async () => {
      const company = await world.newCompany("Acme");
      const parent = await companyProject("Parent project", company);
      const child = await companyProject("Child project", company);
      const thread = await threadOf(company);
      expect(await projectsOf(thread)).toEqual([]);

      await world.tree.setParent(child, parent);
      await world.runPropagation();
      expect(await projectsOf(thread)).toEqual([parent]);
      expect(await projectLink(thread)).toMatchObject({ valueKind: "inherited" });

      await world.tree.setParent(child, null);
      await world.runPropagation();
      expect(await projectsOf(thread)).toEqual([]);
      expect(await projectLink(thread)).toBeUndefined();
    });

    it("recomputes when the edge is written from the parent's side too", async () => {
      const company = await world.newCompany("Acme");
      const parent = await companyProject("Parent project", company);
      const child = await companyProject("Child project", company);
      const thread = await threadOf(company);

      await world.tree.addSubproject(parent, child);
      await world.runPropagation();
      expect(await projectsOf(thread)).toEqual([parent]);

      await world.tree.removeSubproject(parent, child);
      await world.runPropagation();
      expect(await projectsOf(thread)).toEqual([]);
    });

    it("recomputes when a project that is not the company's carries a subproject of the company under another project of it", async () => {
      const company = await world.newCompany("Acme");
      const top = await companyProject("Top project", company);
      const outsider = await world.project("Outsider project");
      const deep = await companyProject("Deep project", company);
      await world.tree.setParent(deep, outsider);
      const thread = await threadOf(company);
      expect(await projectsOf(thread)).toEqual([]);

      await world.tree.setParent(outsider, top);
      await world.runPropagation();
      expect(await projectsOf(thread)).toEqual([top]);

      await world.tree.setParent(outsider, null);
      await world.runPropagation();
      expect(await projectsOf(thread)).toEqual([]);
    });
  });

  describe("the threads a change names", () => {
    it("names the threads of the companies of a project and of every project below it, in ascending order", async () => {
      const firstCompany = await world.newCompany("First company");
      const secondCompany = await world.newCompany("Second company");
      const thirdCompany = await world.newCompany("Third company");
      const parent = await companyProject("Parent project", firstCompany);
      const child = await companyProject("Child project", secondCompany);
      const grandchild = await world.project("Grandchild project");
      await world.tree.setParent(child, parent);
      await world.tree.setParent(grandchild, child);
      await companyProject("Elsewhere project", thirdCompany);
      const firstThread = await world.receive();
      const secondThread = await world.receive();
      const thirdThread = await world.receive();
      await world.setThreadCompany(firstThread.threadItemId, firstCompany);
      await world.setThreadCompany(secondThread.threadItemId, secondCompany);
      await world.setThreadCompany(thirdThread.threadItemId, thirdCompany);
      const ids = (...threads: ReceivedThread[]) => threads.map((thread) => thread.threadItemId).sort();

      expect(await affected(parent)).toEqual(ids(firstThread, secondThread));
      expect(await affected(child)).toEqual(ids(secondThread));
      expect(await affected(grandchild)).toEqual([]);
    });

    it("names a thread once however many of the companies' projects it reaches, and pages by id", async () => {
      const company = await world.newCompany("Acme");
      const parent = await companyProject("Parent project", company);
      const child = await companyProject("Child project", company);
      await world.tree.setParent(child, parent);
      const first = await world.receive();
      const second = await world.receive();
      await world.setThreadCompany(first.threadItemId, company);
      await world.setThreadCompany(second.threadItemId, company);
      const ids = [first.threadItemId, second.threadItemId].sort();

      expect(await affected(parent)).toEqual(ids);
      expect(await affected(parent, null, 1)).toEqual(ids.slice(0, 1));
      expect(await affected(parent, ids[0] ?? null, 1)).toEqual(ids.slice(1));
    });

    it("names the threads of a project's own companies when it has no subproject", async () => {
      const company = await world.newCompany("Acme");
      const project = await companyProject("Project", company);
      const thread = await world.receive();
      await world.setThreadCompany(thread.threadItemId, company);

      expect(await affected(project)).toEqual([thread.threadItemId]);
    });

    it("names no thread for a project without a company", async () => {
      expect(await affected(await world.project("Project"))).toEqual([]);
    });
  });

  describe("tenant isolation", () => {
    it("gives each tenant the topmost project of its own tree for the same company name", async () => {
      const company = await world.newCompany("Acme");
      const parent = await companyProject("Parent project", company);
      await world.tree.setParent(await companyProject("Child project", company), parent);
      const other = await createMailProjectTreeWorld(pool, admin, await createTestTenant(admin));
      const theirCompany = await other.newCompany("Acme");
      const theirParent = await other.project("Parent project");
      const theirChild = await other.project("Child project");
      await other.addProjectToCompany(theirParent, theirCompany);
      await other.addProjectToCompany(theirChild, theirCompany);
      await other.tree.setParent(theirChild, theirParent);
      const theirThread = await other.receive();
      await other.setThreadCompany(theirThread.threadItemId, theirCompany);
      await other.runPropagation();

      expect(await projectsOf(await threadOf(company))).toEqual([parent]);
      expect(await other.threadProjects(theirThread.threadItemId)).toEqual([theirParent]);
    });
  });
});
