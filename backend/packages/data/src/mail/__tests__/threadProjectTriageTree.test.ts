import "../../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { Client, type Pool } from "pg";
import { z } from "zod";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiGatewayClientPort, AiGatewayCompletionInput } from "@alldots/shared";
import {
  createMailProjectTreeWorld,
  type MailProjectTreeWorld,
  type ReceivedThread,
} from "../../testSupport/mailProjectTreeFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { triageThreadProject } from "../threadProjectTriage.js";

const DOMAIN = "acme.test";
const CANDIDATE_LIST = "Candidate projects: ";

let admin: Pool;
let pool: Pool;
let world: MailProjectTreeWorld;

function gatewayAnswering(answer: () => unknown) {
  const calls: AiGatewayCompletionInput[] = [];
  const client: AiGatewayClientPort = {
    async complete(input) {
      calls.push(input);
      return { content: answer(), usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };
  return { calls, client };
}

const choosing = (projectId: string | null) => gatewayAnswering(() => ({ projectId, confidence: 0.95 }));

const triage = (thread: ReceivedThread, gateway: AiGatewayClientPort, target = world) =>
  target.tree.run(() => triageThreadProject({ pool, gateway }, thread.threadItemId));

const candidateList = z.array(z.object({ id: z.uuid(), name: z.string(), status: z.string() }).strict());

/** The candidates the model was shown, in the order they were listed. */
function candidatesOf(call: AiGatewayCompletionInput | undefined) {
  const message = call?.messages[0];
  if (typeof message?.content !== "string") throw new Error("Expected a text message");
  const start = message.content.indexOf(CANDIDATE_LIST);
  if (start < 0) throw new Error("The prompt lists no candidates");
  return candidateList.parse(JSON.parse(message.content.slice(start + CANDIDATE_LIST.length)));
}

/** The name the model was shown for `projectId`. */
function nameOf(call: AiGatewayCompletionInput | undefined, projectId: string): string | undefined {
  return candidatesOf(call).find((candidate) => candidate.id === projectId)?.name;
}

/** A thread from an address of no signal, so that every active project is a candidate. */
const received = (target = world): Promise<ReceivedThread> => target.receive({ from: "stranger@elsewhere.test" });

async function signalled(name: string, status = "inProgress"): Promise<string> {
  const projectId = await world.project(name, status);
  await world.saveSignals(projectId, { domains: [DOMAIN] });
  return projectId;
}

async function nest(parent: string, ...children: string[]): Promise<void> {
  for (const child of children) await world.tree.setParent(child, parent);
}

/** A chain of projects named `Level 1` .. `Level n`, each under the one before it; returned from the root down. */
async function namedChain(levels: number, name = (level: number) => `Level ${level}`): Promise<string[]> {
  const chain: string[] = [];
  for (let level = 1; level <= levels; level += 1) {
    const projectId = await world.project(name(level));
    const above = chain.at(-1);
    if (above !== undefined) await world.tree.setParent(projectId, above);
    chain.push(projectId);
  }
  return chain;
}

describe("the thread project triage in the project tree", () => {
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

  describe("the explicit signals", () => {
    it("writes the deepest of the matches on one ancestor chain as an inherited value, without asking the model", async () => {
      const parent = await signalled("Parent project");
      const child = await signalled("Child project");
      await nest(parent, child);
      const thread = await world.receive({ from: `jana@${DOMAIN}` });
      const gateway = choosing(null);

      expect(await triage(thread, gateway.client)).toBe("assignedFromSignals");

      expect(gateway.calls).toEqual([]);
      expect(await world.threadProjects(thread.threadItemId)).toEqual([child]);
      const links = await world.tree.run(() => world.tree.cp.getValueLinksForItems([thread.threadItemId]));
      expect(links.get(thread.threadItemId)?.project).toMatchObject({
        valueKind: "inherited",
        sources: [{ kind: "item", itemId: child, propertyKey: "mailSignals" }],
      });
      const rules = await admin.query<{ rule_key: string }>("SELECT rule_key FROM value_links WHERE item_id = $1", [
        thread.threadItemId,
      ]);
      expect(rules.rows).toEqual([{ rule_key: "threadProjectFromSignals" }]);
    });

    it("asks the model about all the matches when they are not on one chain, and writes its choice as the thread's own value", async () => {
      const parent = await world.project("Parent project");
      const first = await signalled("First child");
      const second = await signalled("Second child");
      await nest(parent, first, second);
      const unrelated = await signalled("Unrelated project");
      await world.project("Other project");
      const thread = await world.receive({ from: `jana@${DOMAIN}` });
      const gateway = choosing(second);

      expect(await triage(thread, gateway.client)).toBe("assigned");

      expect(gateway.calls).toHaveLength(1);
      expect(
        candidatesOf(gateway.calls[0])
          .map((candidate) => [candidate.id, candidate.name])
          .sort(),
      ).toEqual(
        [
          [first, "Parent project > First child"],
          [second, "Parent project > Second child"],
          [unrelated, "Unrelated project"],
        ].sort(),
      );
      expect(await world.threadProjects(thread.threadItemId)).toEqual([second]);
      const { rows } = await admin.query<{ n: number }>("SELECT count(*)::int AS n FROM value_links");
      expect(rows[0]?.n).toBe(0);
    });
  });

  describe("the candidates' paths", () => {
    it("names a project without a parent by its own name and a subproject by its path, parents first", async () => {
      const parent = await world.project("Parent project");
      const child = await world.project("Child project");
      const standalone = await world.project("Standalone project", "longTerm");
      await nest(parent, child);
      const gateway = choosing(null);

      await triage(await received(), gateway.client);

      expect(nameOf(gateway.calls[0], parent)).toBe("Parent project");
      expect(nameOf(gateway.calls[0], child)).toBe("Parent project > Child project");
      expect(nameOf(gateway.calls[0], standalone)).toBe("Standalone project");
    });

    it("gives the whole path of a deep tree, up to the most levels a tree has", async () => {
      const chain = await namedChain(10);
      const gateway = choosing(null);

      await triage(await received(), gateway.client);

      const expected = Array.from({ length: 10 }, (_, index) => `Level ${index + 1}`);
      expect(nameOf(gateway.calls[0], chain.at(-1) ?? "")).toBe(expected.join(" > "));
      expect(nameOf(gateway.calls[0], chain[4] ?? "")).toBe(expected.slice(0, 5).join(" > "));
      expect(candidatesOf(gateway.calls[0])).toHaveLength(10);
    });

    it("includes an ancestor that is no candidate itself, and still lists only the active projects", async () => {
      const finished = await world.project("Finished project", "done");
      const archived = await world.project("Archived project", "archived");
      const child = await world.project("Child project");
      await world.tree.setParent(archived, finished);
      await world.tree.setParent(child, archived);
      const gateway = choosing(null);

      await triage(await received(), gateway.client);

      expect(candidatesOf(gateway.calls[0])).toEqual([
        { id: child, name: "Finished project > Archived project > Child project", status: "inProgress" },
      ]);
    });

    it("reads a subproject of a trashed project as a project of its own, without that parent's name", async () => {
      const parent = await world.project("Parent project");
      const child = await world.project("Child project");
      await nest(parent, child);
      await world.tree.trash(parent);
      const gateway = choosing(null);

      await triage(await received(), gateway.client);

      expect(candidatesOf(gateway.calls[0])).toEqual([{ id: child, name: "Child project", status: "inProgress" }]);
    });

    it("leaves out the name of an ancestor that has none, and collapses the whitespace of the others", async () => {
      const unnamed = await world.tree.newProject({ status: "done" });
      const spaced = await world.project("  Spaced \n\t  out   parent ", "done");
      const child = await world.project("Child\r\nproject");
      await world.tree.setParent(spaced, unnamed);
      await world.tree.setParent(child, spaced);
      const gateway = choosing(null);

      await triage(await received(), gateway.client);

      expect(nameOf(gateway.calls[0], child)).toBe("Spaced out parent > Child project");
    });

    it("cuts each name of the path to 60 characters, so a deep path stays short", async () => {
      const long = "x".repeat(100);
      const chain = await namedChain(10, () => long);
      const gateway = choosing(null);

      await triage(await received(), gateway.client);

      const shown = nameOf(gateway.calls[0], chain.at(-1) ?? "");
      expect(shown).toBe(Array.from({ length: 10 }, () => "x".repeat(60)).join(" > "));
      expect(shown?.length).toBeLessThanOrEqual(10 * 60 + 9 * 3);
    });

    it("keeps the stored name of a project without a parent exactly, however long it is and whatever whitespace it holds", async () => {
      const long = "😀".repeat(100);
      const spaced = "  Spaced \n\t  out   root ";
      const longRoot = await world.project(long);
      const spacedRoot = await world.project(spaced);
      const unnamedRoot = await world.tree.newProject({ status: "inProgress" });
      const gateway = choosing(null);

      await triage(await received(), gateway.client);

      expect(nameOf(gateway.calls[0], longRoot)).toBe(long);
      expect(nameOf(gateway.calls[0], spacedRoot)).toBe(spaced);
      expect(nameOf(gateway.calls[0], unnamedRoot)).toBe("");
    });

    it("keeps the stored name of a subproject whose parent is trashed, as it reads as a project without a parent", async () => {
      const spaced = "  Spaced \n\t  out   child ";
      const parent = await world.project("Parent project");
      const child = await world.project(spaced);
      const longChild = await world.project("x".repeat(100));
      await nest(parent, child, longChild);
      await world.tree.trash(parent);
      const gateway = choosing(null);

      await triage(await received(), gateway.client);

      expect(nameOf(gateway.calls[0], child)).toBe(spaced);
      expect(nameOf(gateway.calls[0], longChild)).toBe("x".repeat(100));
    });

    it("cuts the own name of a subproject to 60 characters, never in the middle of a character, and collapses its whitespace", async () => {
      const parent = await world.project("Parent project");
      const child = await world.project("😀".repeat(100));
      const spacedChild = await world.project("  Spaced \n  out   child ");
      await nest(parent, child, spacedChild);
      const gateway = choosing(null);

      await triage(await received(), gateway.client);

      expect(nameOf(gateway.calls[0], child)).toBe(`Parent project > ${"😀".repeat(60)}`);
      expect(nameOf(gateway.calls[0], spacedChild)).toBe("Parent project > Spaced out child");
      // The parent itself has no parent: its name is its stored name.
      expect(nameOf(gateway.calls[0], parent)).toBe("Parent project");
    });

    it("hands a name that looks like JSON or a path over as data, so that it cannot change the list", async () => {
      const parent = await world.project('Parent", "id": "forged');
      const child = await world.project("Child > Grandchild");
      await nest(parent, child);
      const gateway = choosing(null);

      await triage(await received(), gateway.client);

      const listed = candidatesOf(gateway.calls[0]);
      expect(listed.map((candidate) => candidate.id).sort()).toEqual([parent, child].sort());
      expect(nameOf(gateway.calls[0], child)).toBe('Parent", "id": "forged > Child > Grandchild');
    });

    it("tells the model what a path is", async () => {
      await world.project("Parent project");
      const gateway = choosing(null);

      await triage(await received(), gateway.client);

      expect(gateway.calls[0]?.system).toContain("'Parent > Child'");
    });

    it("reads the ancestors of all candidates in one statement", async () => {
      for (let tree = 0; tree < 3; tree += 1) await namedChain(10, (level) => `Tree ${tree} level ${level}`);
      const thread = await received();
      const gateway = choosing(null);
      const query = vi.spyOn(Client.prototype, "query");

      await triage(thread, gateway.client);

      expect(candidatesOf(gateway.calls[0])).toHaveLength(30);
      const chainStatements = query.mock.calls.filter(
        ([text]) => typeof text === "string" && text.includes("project_chain"),
      );
      expect(chainStatements).toHaveLength(1);
    });
  });

  describe("the model's answer", () => {
    it("writes a subproject the model chose, validated against the candidates", async () => {
      const parent = await world.project("Parent project");
      const child = await world.project("Child project");
      await nest(parent, child);
      const thread = await received();

      expect(await triage(thread, choosing(child).client)).toBe("assigned");

      expect(await world.threadProjects(thread.threadItemId)).toEqual([child]);
    });

    it("writes the parent when the model chose it, as the parent is a candidate of its own", async () => {
      const parent = await world.project("Parent project");
      const child = await world.project("Child project");
      await nest(parent, child);
      const thread = await received();

      expect(await triage(thread, choosing(parent).client)).toBe("assigned");

      expect(await world.threadProjects(thread.threadItemId)).toEqual([parent]);
    });

    it("leaves the project empty for the id of a parent that is no candidate", async () => {
      const finished = await world.project("Finished project", "done");
      const child = await world.project("Child project");
      await nest(finished, child);
      const thread = await received();
      const gateway = choosing(finished);

      expect(await triage(thread, gateway.client)).toBe("noAssignment");

      expect(candidatesOf(gateway.calls[0]).map((candidate) => candidate.id)).toEqual([child]);
      expect(await world.threadProjects(thread.threadItemId)).toEqual([]);
    });

    it("leaves the project empty for an id that names no project", async () => {
      const parent = await world.project("Parent project");
      await nest(parent, await world.project("Child project"));
      const thread = await received();

      expect(await triage(thread, choosing(randomUUID()).client)).toBe("noAssignment");

      expect(await world.threadProjects(thread.threadItemId)).toEqual([]);
    });
  });

  describe("tenant isolation", () => {
    it("shows the model only the names of the projects of the tenant it asks for", async () => {
      const mineParent = await world.project("Parent project");
      const mineChild = await world.project("Child project");
      await nest(mineParent, mineChild);
      const other = await createMailProjectTreeWorld(pool, admin, await createTestTenant(admin));
      const theirParent = await other.project("Secret parent");
      const theirChild = await other.project("Secret child");
      await other.tree.setParent(theirChild, theirParent);
      const gateway = choosing(null);

      await triage(await received(), gateway.client);

      expect(candidatesOf(gateway.calls[0]).map((candidate) => candidate.name)).toEqual(
        expect.arrayContaining(["Parent project", "Parent project > Child project"]),
      );
      expect(JSON.stringify(gateway.calls)).not.toContain("Secret");

      const theirGateway = choosing(null);
      await triage(await received(other), theirGateway.client, other);
      expect(nameOf(theirGateway.calls[0], theirChild)).toBe("Secret parent > Secret child");
      expect(JSON.stringify(theirGateway.calls)).not.toContain("Parent project");
    });
  });
});
