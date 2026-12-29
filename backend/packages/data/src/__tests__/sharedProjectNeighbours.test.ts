import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import type { AiGatewayClientPort, AiGatewayCompletionInput } from "@alldots/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { withTransaction } from "../db/pool.js";
import { createInboxItemWithClient } from "../inbox/inboxStore.js";
import {
  createConfirmProposalRouteHandler,
  createProposalOptionsRouteHandler,
  createReopenProposalRouteHandler,
  createUpdateProposalValuesRouteHandler,
} from "../inbox/inboxRouteHandlers.js";
import { createAlldotsTickAction, type ProposalComputationResult } from "../inbox/inboxTickAction.js";
import { createInboxTypeWithClient } from "../inbox/inboxTypesStore.js";
import { createMailThreadListRouteHandler } from "../mail/mailThreadRoutes.js";
import { createMailThreadSpaceProjectSetRouteHandler } from "../mail/mailThreadSpaceProjectRoutes.js";
import { triageThreadProject } from "../mail/threadProjectTriage.js";
import { recomputePersonLastContact } from "../people/lastContact.js";
import {
  INBOX_ITEM_TYPES_MODULE_ID,
  INBOX_MODULE_ID,
  PROCESSING_PROPOSALS_MODULE_ID,
} from "../seed/inboxPipelineKeys.js";
import { createMailProjectTreeWorld, type MailProjectTreeWorld } from "../testSupport/mailProjectTreeFixtures.js";
import { asEditor, endShare, shareWithEditor, spaceWorld } from "../testSupport/projectReturnFixtures.js";
import { newShareOwner, runTransferStrictly, type ShareOwner } from "../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

let admin: Pool;
let pool: Pool;
let owner: ShareOwner;
let mail: MailProjectTreeWorld;

beforeAll(async () => {
  admin = getTestPool();
  pool = await createRuntimeRolePool(admin, "alldots_data");
});
beforeEach(async () => {
  await resetDatabase(admin);
  owner = await newShareOwner(admin, pool);
  mail = await createMailProjectTreeWorld(pool, admin, owner.tenantId);
});
afterAll(async () => {
  await pool?.end();
  await admin?.end();
});

const asOwner = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(owner.tenantId, fn);

function gatewayAnswering(projectId: string | null) {
  const calls: AiGatewayCompletionInput[] = [];
  const client: AiGatewayClientPort = {
    async complete(input) {
      calls.push(input);
      return { content: { projectId, confidence: 0.95 }, usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };
  return { calls, client };
}

const triage = (threadItemId: string, gateway = gatewayAnswering(null).client) =>
  asOwner(() => triageThreadProject({ pool, gateway }, threadItemId));

const listedRow = z.object({
  threadId: z.string(),
  suggestedProject: z.object({ projectId: z.string(), spaceId: z.string() }).nullable(),
});

/** The thread list of a tenant, as its route answers it. */
async function listedThreads(tenantId: string) {
  const answer = await runInTenant(tenantId, () =>
    createMailThreadListRouteHandler(pool)({ req: { url: "/api/mail/threads" } }),
  );
  return z.object({ threads: z.array(listedRow) }).parse(answer.body).threads;
}

const suggestionOf = async (threadId: string) =>
  (await listedThreads(owner.tenantId)).find((thread) => thread.threadId === threadId)?.suggestedProject;

async function endAndMoveBack(projectId: string): Promise<void> {
  const transfer = await endShare(pool, owner, projectId);
  await runTransferStrictly(pool, transfer.id);
}

describe("mail of a company with a shared project", () => {
  it("is given no personal project and suggests the shared one to its person alone, until the sharing ends", async () => {
    const staying = await mail.project("Kitchen");
    const shared = await mail.project("Garden");
    const company = await mail.newCompany("Acme", "acme.test");
    await mail.addProjectToCompany(staying, company);
    await mail.addProjectToCompany(shared, company);
    await mail.saveSignals(staying, { domains: ["acme.test"] });
    const receiveAndSort = async () => {
      const thread = await mail.receive({ from: "jana@acme.test" });
      await mail.runPropagation();
      const outcome = await triage(thread.threadItemId);
      return { ...thread, outcome, projects: await mail.threadProjects(thread.threadItemId) };
    };

    const before = await receiveAndSort();
    expect(before.projects).toEqual([staying]);

    const { spaceId, editor } = await shareWithEditor(admin, pool, owner, shared);
    const during = await receiveAndSort();
    expect(during).toMatchObject({ outcome: "suggestedShared", projects: [] });
    expect(await suggestionOf(during.threadId)).toEqual({ projectId: shared, spaceId });
    expect(await listedThreads(editor.tenantId)).toEqual([]);
    // What was sorted before the sharing stays as it was.
    expect(await mail.threadProjects(before.threadItemId)).toEqual([staying]);

    await endAndMoveBack(shared);
    expect(await suggestionOf(during.threadId)).toBeNull();
    const after = await receiveAndSort();
    expect(after).toMatchObject({ outcome: "assignedFromSignals", projects: [staying] });
  });

  it("that gets the company later gets neither a project nor a suggestion", async () => {
    const staying = await mail.project("Kitchen");
    const shared = await mail.project("Garden");
    const company = await mail.newCompany("Acme", "acme.test");
    await mail.addProjectToCompany(staying, company);
    await mail.addProjectToCompany(shared, company);
    await shareWithEditor(admin, pool, owner, shared);
    const thread = await mail.receive({ from: "jana@elsewhere.test" });
    await mail.runPropagation();

    await mail.setThreadCompany(thread.threadItemId, company);
    await mail.runPropagation();

    expect(await mail.threadProjects(thread.threadItemId)).toEqual([]);
    expect(await suggestionOf(thread.threadId)).toBeNull();
  });

  it("keeps the project it has when the company rule would now give another one", async () => {
    const held = await mail.project("Kitchen");
    const parent = await mail.project("House");
    await mail.tree.setParent(held, parent);
    const shared = await mail.project("Garden");
    await mail.saveSignals(shared, { domains: ["acme.test"] });
    const company = await mail.newCompany("Acme", "acme.test");
    await mail.addProjectToCompany(held, company);
    const thread = await mail.receive({ from: "jana@acme.test" });
    await mail.setThreadCompany(thread.threadItemId, company);
    await mail.runPropagation();
    expect(await mail.threadProjects(thread.threadItemId)).toEqual([held]);
    await shareWithEditor(admin, pool, owner, shared);

    await mail.addProjectToCompany(parent, company);
    await mail.runPropagation();

    expect(await mail.threadProjects(thread.threadItemId)).toEqual([held]);
  });

  it.each([
    {
      evidence: "the parked mail signals of",
      prepare: async (shared: string) => mail.saveSignals(shared, { domains: ["acme.test"] }),
    },
    { evidence: "a person of", prepare: async (shared: string) => mail.addPerson(shared, "jana@acme.test") },
  ])("that matches $evidence a shared project gets no personal one", async ({ prepare }) => {
    const personal = await mail.project("Website");
    await mail.saveSignals(personal, { domains: ["acme.test"] });
    const shared = await mail.project("Garden");
    await prepare(shared);
    const { spaceId } = await shareWithEditor(admin, pool, owner, shared);
    const thread = await mail.receive({ from: "jana@acme.test" });

    expect(await triage(thread.threadItemId, gatewayAnswering(shared).client)).toBe("suggestedShared");

    expect(await mail.threadProjects(thread.threadItemId)).toEqual([]);
    expect(await suggestionOf(thread.threadId)).toEqual({ projectId: shared, spaceId });
  });

  it.each(["a project of one's own", "the shared project"])("offers no suggestion once it is at %s", async (where) => {
    const personal = await mail.project("Kitchen");
    const shared = await mail.project("Garden");
    const { spaceId } = await shareWithEditor(admin, pool, owner, shared);
    const thread = await mail.receive();
    await triage(thread.threadItemId, gatewayAnswering(shared).client);
    expect(await suggestionOf(thread.threadId)).not.toBeNull();

    if (where === "the shared project") {
      await asOwner(() =>
        createMailThreadSpaceProjectSetRouteHandler(pool)({
          params: { threadId: thread.threadId },
          body: { spaceId, projectId: shared },
          identity: { user: { id: owner.userId } },
        }),
      );
    } else {
      await asOwner(async () => {
        const { cp } = owner.world;
        const property = await cp.getPropertyByKey(owner.world.databaseId("threads"), "project");
        await cp.createRelation({
          relationPropertyId: property!.id,
          callerItemId: thread.threadItemId,
          targetItemId: personal,
        });
      });
    }

    expect(await suggestionOf(thread.threadId)).toBeNull();
  });

  it("that was added to the shared one gets no personal project, and is at it once the sharing ended", async () => {
    const shared = await mail.project("Garden");
    const personal = await mail.project("Website");
    await mail.saveSignals(personal, { domains: ["acme.test"] });
    const { spaceId } = await shareWithEditor(admin, pool, owner, shared);
    const thread = await mail.receive({ from: "jana@acme.test" });
    await asOwner(() =>
      createMailThreadSpaceProjectSetRouteHandler(pool)({
        params: { threadId: thread.threadId },
        body: { spaceId, projectId: shared },
        identity: { user: { id: owner.userId } },
      }),
    );

    await mail.runPropagation();
    expect(await triage(thread.threadItemId)).toBe("leftForShared");
    expect(await mail.threadProjects(thread.threadItemId)).toEqual([]);

    await endAndMoveBack(shared);
    expect(await mail.threadProjects(thread.threadItemId)).toEqual([shared]);
  });

  it("keeps the model's choice of a shared project as a suggestion and gives the thread no project", async () => {
    await mail.project("Kitchen");
    const shared = await mail.project("Garden");
    const { spaceId } = await shareWithEditor(admin, pool, owner, shared);
    const thread = await mail.receive();
    const gateway = gatewayAnswering(shared);

    expect(await triage(thread.threadItemId, gateway.client)).toBe("suggestedShared");

    expect(await mail.threadProjects(thread.threadItemId)).toEqual([]);
    expect(await suggestionOf(thread.threadId)).toEqual({ projectId: shared, spaceId });
    expect(JSON.stringify(gateway.calls[0]?.messages)).toContain("Garden");
  });
});

describe("a card for a shared project", () => {
  async function databaseId(moduleId: string): Promise<string> {
    const database = await asOwner(() => withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId)));
    if (!database) throw new Error(`Missing ${moduleId}`);
    return database.id;
  }

  /** The card the tick writes when the computed task names `projectId`. */
  async function taskCard(projectId: string, operations?: ProposalComputationResult["operations"]): Promise<string> {
    const config = {
      inboxDatabaseId: await databaseId(INBOX_MODULE_ID),
      inboxItemTypesDatabaseId: await databaseId(INBOX_ITEM_TYPES_MODULE_ID),
      processingProposalsDatabaseId: await databaseId(PROCESSING_PROPOSALS_MODULE_ID),
    };
    return asOwner(async () => {
      const sourceId = await withTransaction(pool, async (client) => {
        const type = await createInboxTypeWithClient(client, {
          inboxItemTypesDatabaseId: config.inboxItemTypesDatabaseId,
          name: "Errand",
          emoji: "x",
          status: "active",
          processingMethod: "database",
          targetDatabase: "tasks",
        });
        const source = await createInboxItemWithClient(client, {
          inboxDatabaseId: config.inboxDatabaseId,
          date: "2026-12-20",
          time: "09:00",
          text: "Order soil for the Garden",
          type: type.id,
        });
        return source.id;
      });
      await createAlldotsTickAction(pool, async () => ({
        properties: { name: "Order soil" },
        relations: { project: [projectId] },
        ...(operations ? { operations } : {}),
      }))(config, { heartbeatId: "hb", projectItemId: "proj", itemId: sourceId });
      const { rows } = await admin.query<{ id: string }>(
        "SELECT p.id FROM items p JOIN item_relations r ON r.item_a = p.id AND r.item_b = $2 WHERE p.database_id = $1",
        [config.processingProposalsDatabaseId, sourceId],
      );
      const cardId = rows[0]?.id;
      if (!cardId) throw new Error("The tick stored no card");
      return cardId;
    });
  }

  const context = (cardId: string, url = "/") => ({
    params: { id: cardId },
    body: {},
    identity: { user: { id: owner.userId, locale: "en" } },
    req: { url, headers: {} },
  });

  const liveTasks = async (tenantId: string): Promise<string[]> => {
    const { rows } = await admin.query<{ name: string }>(
      `SELECT i.properties ->> 'name' AS name FROM items i JOIN databases d ON d.id = i.database_id
        WHERE i.tenant_id = $1 AND d.owner_module_id = 'tasks' AND i.deleted_at IS NULL`,
      [tenantId],
    );
    return rows.map((row) => row.name);
  };

  it.each([
    { how: "without a space in the request", named: false },
    { how: "with the space named", named: true },
  ])("is made by the tick for the shared project it names and confirmed $how", async ({ named }) => {
    const shared = await mail.project("Garden");
    const { spaceId } = await shareWithEditor(admin, pool, owner, shared);
    const cardId = await taskCard(shared);
    const body = named ? { space: { spaceId, projectId: shared } } : {};

    await asOwner(() => createConfirmProposalRouteHandler(pool)({ ...context(cardId), body }));

    expect(await liveTasks(spaceId)).toEqual(["Order soil"]);
  });

  it("refuses a plain confirmation of a card that also names a personal project, and writes nothing", async () => {
    const shared = await mail.project("Garden");
    const staying = await mail.project("Kitchen");
    const { spaceId } = await shareWithEditor(admin, pool, owner, shared);
    const task = (projectId: string, name: string) => ({
      op: "create" as const,
      database: "tasks",
      properties: { name },
      relations: { project: [projectId] },
    });
    const cardId = await taskCard(staying, [task(staying, "Order soil"), task(shared, "Plant roses")]);

    await expect(asOwner(() => createConfirmProposalRouteHandler(pool)(context(cardId)))).rejects.toMatchObject({
      status: 409,
      code: "proposal_not_for_space",
    });

    expect(await liveTasks(spaceId)).toEqual([]);
    expect(await liveTasks(owner.tenantId)).toEqual([]);
  });

  it("offers it with its space, creates the task there on a plain confirmation and removes it on undo", async () => {
    const shared = await mail.project("Garden");
    const staying = await mail.project("Kitchen");
    const { spaceId } = await shareWithEditor(admin, pool, owner, shared);
    const cardId = await taskCard(staying);

    const offered = await asOwner(() =>
      createProposalOptionsRouteHandler(pool)(context(cardId, `/api/proposals/${cardId}/options?field=project`)),
    );
    const option = z.object({ id: z.string().nullable(), spaceId: z.string().nullish() });
    const { options } = z.object({ body: z.object({ options: z.array(option) }) }).parse(offered).body;
    expect(options).toContainEqual(expect.objectContaining({ id: shared, spaceId }));
    expect(options).toContainEqual(expect.objectContaining({ id: staying, spaceId: null }));

    await asOwner(() =>
      createUpdateProposalValuesRouteHandler(pool)({
        ...context(cardId),
        body: { relations: { primary: { project: [shared] } } },
      }),
    );
    await asOwner(() => createConfirmProposalRouteHandler(pool)(context(cardId)));
    expect(await liveTasks(spaceId)).toEqual(["Order soil"]);
    expect(await liveTasks(owner.tenantId)).toEqual([]);

    await asOwner(() => createReopenProposalRouteHandler(pool)(context(cardId)));
    expect(await liveTasks(spaceId)).toEqual([]);
  });

  it.each([{ includeDone: false }, { includeDone: true }])(
    "offers the subprojects of an own shared project with its space, with includeDone $includeDone",
    async ({ includeDone }) => {
      const root = await mail.project("Garden");
      const sub = await mail.project("Beds");
      const deeper = await mail.project("Herbs");
      const archived = await mail.project("Shed");
      const trashed = await mail.project("Pond");
      const done = await mail.project("Fence");
      for (const [parent, child] of [
        [root, sub],
        [sub, deeper],
        [root, archived],
        [root, trashed],
        [root, done],
      ] as const) {
        await owner.world.addSubproject(parent, child);
      }
      const share = await shareWithEditor(admin, pool, owner, root);
      const space = await spaceWorld(pool, share);
      const projects = space.databaseId("projects");
      await asEditor(share, async () => {
        await space.cp.updateItem({ databaseId: projects, itemId: archived, propertiesPatch: { status: "archived" } });
        await space.cp.updateItem({ databaseId: projects, itemId: done, propertiesPatch: { status: "done" } });
        await space.cp.softDeleteItem(projects, trashed);
      });
      // A project somebody else owns, of which the owner is an editor.
      const other = await newShareOwner(admin, pool);
      const theirs = await other.world.newProject({ name: "Theirs" });
      const theirSub = await other.world.newProject({ name: "Theirs below" });
      await other.world.addSubproject(theirs, theirSub);
      await shareWithEditor(admin, pool, other, theirs, owner);
      const staying = await mail.project("Kitchen");
      const cardId = await taskCard(staying);

      const answer = await asOwner(() =>
        createProposalOptionsRouteHandler(pool)(
          context(cardId, `/api/proposals/${cardId}/options?field=project${includeDone ? "&includeDone=true" : ""}`),
        ),
      );
      const option = z.object({ id: z.string().nullable(), label: z.string(), spaceId: z.string().nullish() });
      const { options } = z.object({ body: z.object({ options: z.array(option) }) }).parse(answer).body;

      expect(
        options
          .filter((entry) => entry.spaceId === share.spaceId)
          .map((entry) => entry.label)
          .sort(),
      ).toEqual(["Beds", "Garden", "Herbs", ...(includeDone ? ["Fence"] : [])].sort());
      expect(options.filter((entry) => [theirs, theirSub, trashed, archived].includes(entry.id ?? ""))).toEqual([]);

      await asOwner(() =>
        createConfirmProposalRouteHandler(pool)({
          ...context(cardId),
          body: { space: { spaceId: share.spaceId, projectId: deeper } },
        }),
      );
      const { rows } = await admin.query<{ name: string }>(
        `SELECT task.properties ->> 'name' AS name FROM item_relations r
           JOIN items task ON task.id IN (r.item_a, r.item_b) AND task.id <> $1
          WHERE $1 IN (r.item_a, r.item_b) AND task.tenant_id = $2 AND task.properties ->> 'name' = 'Order soil'`,
        [deeper, share.spaceId],
      );
      expect(rows).toEqual([{ name: "Order soil" }]);
    },
  );

  it.each([
    { when: "is not the card's project", current: false, offered: [] },
    { when: "is the card's project", current: true, offered: [{ disabled: true }] },
  ])("offers an archived shared project disabled or not at all when it $when", async ({ current, offered }) => {
    const shared = await mail.project("Garden");
    const staying = await mail.project("Kitchen");
    const share = await shareWithEditor(admin, pool, owner, shared);
    const cardId = await taskCard(current ? shared : staying);
    const space = await spaceWorld(pool, share);
    await asEditor(share, () =>
      space.cp.updateItem({
        databaseId: space.databaseId("projects"),
        itemId: shared,
        propertiesPatch: { status: "archived" },
      }),
    );

    const answer = await asOwner(() =>
      createProposalOptionsRouteHandler(pool)(context(cardId, `/api/proposals/${cardId}/options?field=project`)),
    );
    const option = z.object({ id: z.string().nullable(), disabled: z.boolean() });
    const { options } = z.object({ body: z.object({ options: z.array(option) }) }).parse(answer).body;

    expect(options.filter((entry) => entry.id === shared)).toEqual(offered.map((entry) => ({ id: shared, ...entry })));
  });
});

describe("the last contact of a person", () => {
  it("does not go back when their only event is shared, and moves forward with a newer one", async () => {
    const { cp } = owner.world;
    const shared = await mail.project("Garden");
    const eventsId = owner.world.databaseId("events");
    const peopleId = owner.world.databaseId("people");
    const person = await asOwner(async () => {
      const created = await cp.createItem({ databaseId: peopleId, properties: { name: "Jana" } });
      return created.id;
    });
    const meet = (date: string, projectId?: string) =>
      asOwner(async () => {
        const event = await cp.createItem({ databaseId: eventsId, properties: { name: "Meeting", date } });
        for (const [key, targetItemId] of [["people", person], ...(projectId ? [["project", projectId]] : [])]) {
          const property = await cp.getPropertyByKey(eventsId, key!);
          await cp.createRelation({
            relationPropertyId: property!.id,
            callerItemId: event.id,
            targetItemId: targetItemId!,
          });
        }
      });
    const lastContact = async () => {
      await asOwner(() => recomputePersonLastContact(pool, person));
      const stored = await asOwner(() => cp.getItem(peopleId, person));
      return stored?.properties.lastContact;
    };

    await meet("2026-03-10", shared);
    const before = await lastContact();
    expect(before).toContain("2026-03-10");

    await shareWithEditor(admin, pool, owner, shared);
    expect(await lastContact()).toBe(before);

    await meet("2026-04-20");
    expect(await lastContact()).toContain("2026-04-20");
  });
});
