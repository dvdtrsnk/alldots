import "../../domainWriteHooks.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { createChokePoint, type ChokePoint } from "../../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { createViewTypeRegistry } from "../../chokePoint/viewTypeRegistry.js";
import { withTransaction } from "../../db/pool.js";
import { seedSystem } from "../../seed/seedSystem.js";
import { TASKS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";

let admin: Pool;
let pool: Pool;
let cp: ChokePoint;
let tenantId: string;
let tasksId: string;

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  cp = createChokePoint(pool);
}, 120_000);

beforeEach(async () => {
  await resetDatabase(admin);
  tenantId = await createTestTenant(admin);
  await runInTenant(tenantId, () => seedSystem(pool, createViewTypeRegistry()));
  tasksId = await runInTenant(tenantId, () =>
    withTransaction(pool, async (client) => {
      const tasks = await getDatabaseByModuleId(client, TASKS_MODULE_ID);
      if (!tasks) throw new Error("Tasks not seeded");
      return tasks.id;
    }),
  );
});

afterAll(async () => {
  await resetDatabase(admin);
  await pool?.end();
  await admin?.end();
});

describe("the manual order of a task", () => {
  it("is written with the task's day in one patch and read back", async () => {
    const task = await runInTenant(tenantId, () =>
      cp.createItem({ databaseId: tasksId, properties: { name: "Task", date: "2026-10-16" } }),
    );

    await runInTenant(tenantId, () =>
      cp.updateItem({
        databaseId: tasksId,
        itemId: task.id,
        propertiesPatch: { manualOrder: 1.5, date: "2026-10-17" },
      }),
    );

    const read = await runInTenant(tenantId, () => cp.getItem(tasksId, task.id));
    expect(read?.properties).toMatchObject({ manualOrder: 1.5, date: "2026-10-17" });
  });
});
