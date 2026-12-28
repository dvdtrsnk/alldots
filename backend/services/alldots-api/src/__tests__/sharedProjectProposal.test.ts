import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAlldotsTickAction } from "@alldots/data";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import { shareWithEditor } from "@alldots/data/testSupport/projectReturnFixtures";
import { newShareOwner, type ShareOwner } from "@alldots/data/testSupport/projectTransferFixtures";
import { runInTenant, type AiGatewayClientPort, type AiGatewayCompletionInput } from "@alldots/shared";
import { parseJournalEntryAnswer } from "../journalEntryProposal.js";
import { createProposalComputation } from "../proposalComputation.js";

let admin: Pool;
let pool: Pool;
let owner: ShareOwner;
let systemProjectId: string;
let shared: string;

beforeAll(async () => {
  admin = getTestPool();
  pool = await createRuntimeRolePool(admin, "alldots_data");
});
beforeEach(async () => {
  await resetDatabase(admin);
  owner = await newShareOwner(admin, pool);
  const { rows } = await admin.query<{ id: string }>(
    "SELECT id FROM items WHERE tenant_id = $1 AND database_id = $2 ORDER BY created_at LIMIT 1",
    [owner.tenantId, owner.world.databaseId("projects")],
  );
  systemProjectId = rows[0]!.id;
  shared = await owner.world.newProject({ name: "Garden", status: "inProgress" });
  await shareWithEditor(admin, pool, owner, shared);
});
afterAll(async () => {
  await pool?.end();
  await admin?.end();
});

async function databaseId(moduleId: string): Promise<string> {
  const { rows } = await admin.query<{ id: string }>(
    "SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = $2",
    [owner.tenantId, moduleId],
  );
  return rows[0]!.id;
}

/** Runs the tick over a captured text whose type targets `targetDatabase`, and returns what it stored and asked. */
async function capture(targetDatabase: "tasks" | "projects", answer: unknown) {
  const calls: AiGatewayCompletionInput[] = [];
  const gateway: AiGatewayClientPort = {
    async complete(input) {
      calls.push(input);
      return { content: answer, usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };
  const compute = createProposalComputation({
    pool,
    gateway,
    openBlob: () => {
      throw new Error("The capture has no attachment");
    },
    aresClient: { lookupCompanyByIco: async () => null },
  });
  const { cp } = owner.world;
  const inboxDatabaseId = await databaseId("inbox");
  const config = {
    inboxDatabaseId,
    inboxItemTypesDatabaseId: await databaseId("inboxItemTypes"),
    processingProposalsDatabaseId: await databaseId("processingProposals"),
  };
  return runInTenant(owner.tenantId, async () => {
    const type = await cp.createItem({
      databaseId: config.inboxItemTypesDatabaseId,
      properties: { name: "Typed", emoji: "x", processingMethod: "database", targetDatabase },
    });
    const item = await cp.createItem({
      databaseId: inboxDatabaseId,
      properties: { text: "Order soil for the Garden", date: "2026-12-20", time: "09:00" },
    });
    const typeProperty = await cp.getPropertyByKey(inboxDatabaseId, "type");
    await cp.createRelation({ relationPropertyId: typeProperty!.id, callerItemId: item.id, targetItemId: type.id });
    await createAlldotsTickAction(pool, compute)(config, {
      heartbeatId: "hb",
      projectItemId: systemProjectId,
      itemId: item.id,
    });
    const { rows } = await admin.query<{ properties: Record<string, unknown> }>(
      "SELECT properties FROM items WHERE tenant_id = $1 AND database_id = $2",
      [owner.tenantId, config.processingProposalsDatabaseId],
    );
    return { card: rows[0]?.properties, asked: JSON.stringify(calls[0]?.messages) };
  });
}

describe("a captured text beside a shared project", () => {
  it("lists the shared project to the model and proposes a task in it", async () => {
    const { card, asked } = await capture("tasks", {
      properties: { name: "Order soil" },
      relations: { project: [shared] },
    });

    expect(asked).toContain("Garden");
    expect(card).toMatchObject({ status: "proposed", proposal: { relations: { project: [shared] } } });
  });

  it("drops the shared project from an answer that also names a personal one", async () => {
    const staying = await owner.world.newProject({ name: "Kitchen", status: "inProgress" });
    const task = (projectId: string, name: string) => ({
      op: "create",
      database: "tasks",
      properties: { name },
      relations: { project: [projectId] },
    });

    const { card } = await capture("tasks", {
      properties: { name: "Order soil" },
      operations: [task(staying, "Order soil"), task(shared, "Plant roses")],
    });

    expect(JSON.stringify(card?.proposal)).toContain(staying);
    expect(JSON.stringify(card?.proposal)).not.toContain(shared);
  });

  it("drops the shared project from an answer that creates two companies", async () => {
    const company = (name: string) => ({ op: "create", database: "companies", properties: { name } });

    const { card } = await capture("tasks", {
      properties: { name: "Order soil" },
      operations: [
        { op: "create", database: "tasks", properties: { name: "Order soil" }, relations: { project: [shared] } },
        company("Soil Ltd"),
        company("Seed Ltd"),
      ],
    });

    expect(JSON.stringify(card?.proposal)).toContain("Seed Ltd");
    expect(JSON.stringify(card?.proposal)).not.toContain(shared);
  });

  it("lets a journal entry name a project of one's own and never a shared one", () => {
    const own = "0f8c1a52-7c0e-4d0b-9a43-1d6f2f1c9a10";
    const workspace = [
      {
        moduleId: "projects" as const,
        databaseId: "projects",
        items: [
          { id: own, name: "Kitchen", status: "inProgress" },
          { id: shared, name: "Garden", status: "inProgress", shared: true as const },
        ],
      },
    ];
    const named = (projectId: string) => parseJournalEntryAnswer({ markdown: "Dug.", projectId }, workspace).properties;

    expect(named(own)).toMatchObject({ projectId: own });
    expect(named(shared)).not.toHaveProperty("projectId");
  });

  it.each([
    { name: " garden ", status: "needsClarification" },
    { name: "Shed", status: "proposed" },
  ])("leaves a new project named '$name' $status", async ({ name, status }) => {
    const { card } = await capture("projects", { properties: { name } });

    expect(card).toMatchObject({ status });
  });
});
