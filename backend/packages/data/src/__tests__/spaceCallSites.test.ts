import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { runInTenant } from "@alldots/shared";
import { createAgentRun } from "../agentRuns/agentRunsStore.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import { createUser, SpaceTenantUserLookupError } from "../auth/usersStore.js";
import { withTransaction } from "../db/pool.js";
import { createSempChatThread, listSempThreadMessages } from "../sempThreads/sempThreadsStore.js";
import { createActionRegistry } from "../scheduler/actions.js";
import { createHeartbeat } from "../scheduler/schedulerStore.js";
import { createHeartbeatFireCoreTask } from "../scheduler/sweep.js";
import { seedSystem } from "../seed/seedSystem.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import {
  createRuntimeRolePool,
  createTestSpace,
  createTestTenant,
  getTestPool,
  resetDatabase,
} from "../testSupport/testDb.js";

let adminPool: Pool;
let dataPool: Pool;

interface SeededSpace {
  tenantId: string;
  ownerUserId: string;
}

async function seededSpace(locale: "cs" | "en"): Promise<SeededSpace> {
  const space = await createTestSpace(adminPool, { locale });
  await runInTenant(space.tenantId, () => seedSystem(dataPool, createViewTypeRegistry()));
  return space;
}

beforeAll(async () => {
  adminPool = getTestPool();
  dataPool = await createRuntimeRolePool(adminPool, "alldots_data");
});

afterAll(async () => {
  await dataPool?.end();
  await adminPool?.end();
});

beforeEach(async () => {
  await resetDatabase(adminPool);
});

describe("the search document of a space item", () => {
  async function indexedStatusMatches(space: SeededSpace, text: string): Promise<boolean> {
    return runInTenant(space.tenantId, async () => {
      const database = await withTransaction(dataPool, (client) => getDatabaseByModuleId(client, TASKS_MODULE_ID));
      if (!database) throw new Error("The space has no Tasks database");
      const task = await createChokePoint(dataPool).createItem(
        { databaseId: database.id, properties: { name: "Call", status: "done" } },
        undefined,
        undefined,
        { writerKind: "user" },
      );
      const { rows } = await dataPool.query<{ matches: boolean }>(
        "SELECT search_vector @@ plainto_tsquery('czech', $2) AS matches FROM item_search_index WHERE item_id = $1",
        [task.id, text],
      );
      return rows[0]?.matches ?? false;
    });
  }

  it.each([
    { locale: "cs", present: "Splněno", absent: "Done" },
    { locale: "en", present: "Done", absent: "Splněno" },
  ] as const)("is built in the $locale locale of the space profile", async ({ locale, present, absent }) => {
    const space = await seededSpace(locale);

    expect(await indexedStatusMatches(space, present)).toBe(true);
    expect(await indexedStatusMatches(space, absent)).toBe(false);
  });
});

describe("a heartbeat failure in a space", () => {
  it("writes its notification to the space owner", async () => {
    const space = await seededSpace("en");
    const registry = createActionRegistry();
    registry.set("alwaysFails", async () => {
      throw new Error("boom");
    });
    const heartbeat = await runInTenant(space.tenantId, async () => {
      const { rows } = await dataPool.query<{ id: string }>(
        `SELECT i.id FROM items i JOIN databases d ON d.id = i.database_id
          WHERE d.owner_module_id = 'projects' AND (i.properties->>'systemActive')::boolean`,
      );
      const projectItemId = rows[0]?.id;
      if (!projectItemId) throw new Error("The space has no seeded project");
      return withTransaction(dataPool, (client) =>
        createHeartbeat(client, {
          projectItemId,
          name: "Always fails",
          rule: { kind: "dailyTime", at: "09:00" },
          actionId: "alwaysFails",
        }),
      );
    });
    const task = createHeartbeatFireCoreTask(dataPool, registry);

    await runInTenant(space.tenantId, () =>
      expect(
        task({ heartbeatId: heartbeat.id, itemId: "unused" }, {
          job: { id: "job-1", attempts: 3, max_attempts: 3 },
        } as Parameters<typeof task>[1]),
      ).rejects.toThrow("boom"),
    );

    const { rows } = await adminPool.query<{ user_id: string; kind: string }>(
      "SELECT user_id, kind FROM notifications WHERE source_id = $1",
      [heartbeat.id],
    );
    expect(rows).toEqual([{ user_id: space.ownerUserId, kind: "heartbeat_error" }]);
  });
});

describe("the actor of an agent run in a space", () => {
  it("is the space's owner whatever user or parent run starts it", async () => {
    const space = await seededSpace("en");
    const editor = await createUser(adminPool, {
      email: `${randomUUID()}@example.test`,
      passwordHash: "unused",
      tenantId: await createTestTenant(adminPool),
    });

    const runs = await runInTenant(space.tenantId, async () => {
      const root = await createAgentRun(dataPool, { triggeredBy: "user", task: "Plan", userId: editor.id });
      const unnamed = await createAgentRun(dataPool, { triggeredBy: "heartbeat", task: "Plan" });
      const delegated = await createAgentRun(dataPool, {
        triggeredBy: "supervisor",
        task: "Plan",
        parentRunId: root.id,
      });
      return [root, unnamed, delegated];
    });

    expect(runs.map((run) => run.actorUserId)).toEqual([space.ownerUserId, space.ownerUserId, space.ownerUserId]);
  });
});

describe("the Semp message history of a space", () => {
  it.each([
    { title: "a page with messages", withMessage: true },
    { title: "an empty page", withMessage: false },
  ])(
    "fails $title with SpaceTenantUserLookupError instead of rendering in a default locale",
    async ({ withMessage }) => {
      const space = await seededSpace("en");
      const threadId = await runInTenant(space.tenantId, () => withTransaction(dataPool, createSempChatThread));
      if (withMessage) {
        // A space has no production writer of Semp messages.
        await adminPool.query(
          "INSERT INTO semp_messages (tenant_id, thread_id, role, text) VALUES ($1, $2, 'user', 'hello')",
          [space.tenantId, threadId],
        );
      }

      const error: unknown = await runInTenant(space.tenantId, () =>
        withTransaction(dataPool, (client) => listSempThreadMessages(client, threadId, 10, null)),
      ).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(SpaceTenantUserLookupError);
    },
  );
});
