import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Pool, PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { currentTenantScope, runAsSystem, runInTenant } from "@alldots/shared";
import { runAfterCommit, runBeforeCommitOnce, withSavepoint, withTransaction } from "../db/pool.js";
import { moveBetweenOwnTenants, type TransferHalves } from "../projectTransfer/moveBetweenOwnTenants.js";
import { insertItemTransfer } from "../projectTransfer/transferStore.js";
import { enqueueItemSearchReindex } from "../search/itemSearchFanout.js";
import { shareWithEditor } from "../testSupport/projectReturnFixtures.js";
import {
  clearQueue,
  newShareOwner,
  prepareShare,
  queuedJobs,
  runTransferStrictly,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase, setTestTenantStatus } from "../testSupport/testDb.js";

let adminPool: Pool;
let pool: Pool;
let owner: ShareOwner;

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  owner = await newShareOwner(adminPool, pool);
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

async function newTransfer(from: ShareOwner = owner) {
  return prepareShare(adminPool, pool, from, await from.world.newProject({ name: "Shed" }));
}

const NOTHING: TransferHalves<void, void> = { readHalf: async () => {}, writeHalf: async () => {} };
const inSystem = <T>(fn: () => Promise<T>): Promise<T> => runAsSystem("test", fn);

async function tenantSetting(client: PoolClient): Promise<string | undefined> {
  const { rows } = await client.query<{ tenant: string }>("SELECT current_setting('app.tenant_id') AS tenant");
  return rows[0]?.tenant;
}

describe("moveBetweenOwnTenants", () => {
  it("runs the first half in the tenant the project leaves and the second in the one it comes to", async () => {
    const transfer = await newTransfer();
    const seen: unknown[] = [];

    const moved = await inSystem(() =>
      moveBetweenOwnTenants(pool, transfer.id, {
        readHalf: async ({ client }) => {
          seen.push([currentTenantScope(), await tenantSetting(client)]);
          return "handed over";
        },
        writeHalf: async ({ client }, handed) => {
          seen.push([currentTenantScope(), await tenantSetting(client)]);
          return handed;
        },
      }),
    );

    expect(moved).toEqual({ result: "handed over" });
    expect(seen).toMatchObject([
      [{ kind: "tenant", tenantId: owner.tenantId }, owner.tenantId],
      [{ kind: "tenant", tenantId: transfer.spaceTenantId }, transfer.spaceTenantId],
    ]);
  });

  it("ends each half's work in its own tenant: the first half's before the tenant changes", async () => {
    const transfer = await newTransfer();
    await clearQueue(adminPool);
    const events: unknown[] = [];
    const work =
      (name: string, itemId: string) =>
      async ({ client }: { client: PoolClient }): Promise<void> => {
        runBeforeCommitOnce(client, Symbol(name), async (flushing) => {
          events.push([`${name} flush`, await tenantSetting(flushing)]);
        });
        runAfterCommit(client, () => {
          const scope = currentTenantScope();
          events.push([`${name} callback`, scope?.kind === "tenant" ? scope.tenantId : null]);
        });
        await enqueueItemSearchReindex(client, { kind: "item", itemId });
        events.push([name, await tenantSetting(client)]);
      };
    const [first, second] = [randomUUID(), randomUUID()];

    await inSystem(() =>
      moveBetweenOwnTenants(pool, transfer.id, { readHalf: work("read", first), writeHalf: work("write", second) }),
    );

    expect(events).toEqual([
      ["read", owner.tenantId],
      ["read flush", owner.tenantId],
      ["write", transfer.spaceTenantId],
      ["write flush", transfer.spaceTenantId],
      ["read callback", owner.tenantId],
      ["write callback", transfer.spaceTenantId],
    ]);
    const jobs = await queuedJobs(adminPool);
    const tenantOfJobNaming = (id: string) =>
      jobs.filter((job) => JSON.stringify(job.payload).includes(id)).map((job) => job.tenantId);
    expect(tenantOfJobNaming(first)).toEqual([owner.tenantId]);
    expect(tenantOfJobNaming(second)).toEqual([transfer.spaceTenantId]);
  });

  it("rolls the first half back when the second fails", async () => {
    const transfer = await newTransfer();
    await expect(
      inSystem(() =>
        moveBetweenOwnTenants(pool, transfer.id, {
          readHalf: async ({ client }) => {
            await client.query("DELETE FROM items WHERE tenant_id = app_tenant_default() AND id = $1", [
              transfer.projectItemId,
            ]);
          },
          writeHalf: () => Promise.reject(new Error("The second half failed")),
        }),
      ),
    ).rejects.toThrow("The second half failed");
    const { rows } = await adminPool.query("SELECT tenant_id FROM items WHERE id = $1", [transfer.projectItemId]);
    expect(rows).toEqual([{ tenant_id: owner.tenantId }]);
  });

  it("is refused inside a tenant and inside a transaction or a savepoint of one", async () => {
    const transfer = await newTransfer();
    const move = () => moveBetweenOwnTenants(pool, transfer.id, NOTHING);

    await expect(owner.world.run(move)).rejects.toThrow("starts in a system scope");
    await expect(inSystem(() => withTransaction(pool, move))).rejects.toThrow("opens its own transaction");
    await expect(inSystem(() => withTransaction(pool, (client) => withSavepoint(client, move)))).rejects.toThrow(
      "opens its own transaction",
    );
    await expect(inSystem(move)).resolves.toEqual({ result: undefined });
  });

  it.each([
    [
      "a transfer that has moved",
      "UPDATE project_transfers SET state = 'settling' WHERE id = $1",
      "not waiting for its move",
    ],
    [
      "a space that is active already",
      "UPDATE tenants SET status = 'active' WHERE id = (SELECT space_tenant_id FROM project_transfers WHERE id = $1)",
      "not ready for the move",
    ],
    [
      "a return out of a space that is not active",
      "UPDATE project_transfers SET direction = 'return' WHERE id = $1",
      "not ready for the move",
    ],
    [
      "a space of somebody else",
      `UPDATE tenant_memberships SET role = 'editor'
        WHERE tenant_id = (SELECT space_tenant_id FROM project_transfers WHERE id = $1)`,
      "does not own its space",
    ],
    [
      "a personal tenant of somebody else",
      `UPDATE project_transfers SET owner_user_id = (SELECT id FROM users WHERE tenant_id <> personal_tenant_id LIMIT 1)
        WHERE id = $1`,
      "is not its owner's",
    ],
  ])("refuses %s", async (_label, change, message) => {
    await newShareOwner(adminPool, pool);
    const transfer = await newTransfer();
    await adminPool.query(change, [transfer.id]);
    let started = false;
    const halves = {
      ...NOTHING,
      readHalf: async () => {
        started = true;
      },
    };

    await expect(inSystem(() => moveBetweenOwnTenants(pool, transfer.id, halves))).rejects.toThrow(message);
    expect(started).toBe(false);
  });

  it("refuses an unknown transfer", async () => {
    await expect(inSystem(() => moveBetweenOwnTenants(pool, randomUUID(), NOTHING))).rejects.toThrow(
      "not waiting for its move",
    );
  });

  it("starts no half for an owner whose account is not active", async () => {
    const other = await newShareOwner(adminPool, pool);
    const transfer = await newTransfer(other);
    await setTestTenantStatus(adminPool, other.tenantId, "suspended");
    const failing = { ...NOTHING, readHalf: () => Promise.reject(new Error("The half started")) };

    expect(await inSystem(() => moveBetweenOwnTenants(pool, transfer.id, failing))).toBeNull();
    await setTestTenantStatus(adminPool, other.tenantId, "active");
    await runTransferStrictly(pool, transfer.id);
  });
});

describe("moveBetweenOwnTenants, of a single item", () => {
  /** An editor of a shared project and the transfer of a task of theirs into it. */
  async function newItemTransfer() {
    const root = await owner.world.newProject({ name: "Shed" });
    const { spaceId, editor } = await shareWithEditor(adminPool, pool, owner, root);
    const task = await editor.world.newLinkedItem("tasks", "project", await editor.world.newProject(), { name: "Saw" });
    const transfer = await runInTenant(editor.tenantId, () =>
      withTransaction(pool, (client) =>
        insertItemTransfer(client, {
          userId: editor.userId,
          personalTenantId: editor.tenantId,
          spaceTenantId: spaceId,
          leaving: false,
          itemId: task,
          targetProjectId: root,
        }),
      ),
    );
    return { transfer, editor, spaceId };
  }

  it("runs the first half in the person's tenant and the second in the space, for an editor", async () => {
    const { transfer, editor, spaceId } = await newItemTransfer();
    const seen: unknown[] = [];

    await inSystem(() =>
      moveBetweenOwnTenants(pool, transfer.id, {
        readHalf: async ({ client }) => void seen.push(await tenantSetting(client)),
        writeHalf: async ({ client }) => void seen.push(await tenantSetting(client)),
      }),
    );

    expect(seen).toEqual([editor.tenantId, spaceId]);
  });

  it.each([
    [
      "a person who only reads the space",
      "UPDATE tenant_memberships SET role = 'viewer' WHERE tenant_id = $1 AND user_id = $2",
      "space_closed",
    ],
    [
      "a person who is no member any more",
      "UPDATE tenant_memberships SET state = 'removed' WHERE tenant_id = $1 AND user_id = $2",
      "space_closed",
    ],
    [
      "a source that is not the person's personal tenant",
      "UPDATE project_transfers SET source_tenant_id = gen_random_uuid() WHERE space_tenant_id = $1 AND owner_user_id = $2",
      "personal tenant and the space",
    ],
    [
      "a target that is not the space",
      "UPDATE project_transfers SET target_tenant_id = gen_random_uuid() WHERE space_tenant_id = $1 AND owner_user_id = $2",
      "personal tenant and the space",
    ],
  ])("enters no tenant for %s", async (_label, change, message) => {
    const { transfer, editor, spaceId } = await newItemTransfer();
    await adminPool.query(change, [spaceId, editor.userId]);
    let started = false;
    const halves = {
      ...NOTHING,
      readHalf: async () => {
        started = true;
      },
    };

    await expect(inSystem(() => moveBetweenOwnTenants(pool, transfer.id, halves))).rejects.toThrow(message);
    expect(started).toBe(false);
  });
});

it("no other source than the pool and this move sets the tenant of a connection", async () => {
  const backend = fileURLToPath(new URL("../../../../", import.meta.url));
  const setting: string[] = [];
  for (const workspace of ["packages", "services"]) {
    for (const { name } of (await readdir(`${backend}${workspace}`, { withFileTypes: true })).filter((entry) =>
      entry.isDirectory(),
    )) {
      const entries = await readdir(`${backend}${workspace}/${name}/src`, { recursive: true, withFileTypes: true });
      for (const entry of entries) {
        const path = `${entry.parentPath}/${entry.name}`;
        if (!entry.isFile() || !/\.(ts|mjs|js|sql)$/.test(entry.name)) continue;
        if (/\/(node_modules|dist|__tests__|testSupport)\/|\.test\.ts$/.test(path)) continue;
        const source = await readFile(path, "utf8");
        if (/set_config\(\s*'app\.tenant_id'|\bSET\s+(LOCAL\s+|SESSION\s+)?app\.tenant_id/i.test(source)) {
          setting.push(path.slice(backend.length));
        }
      }
    }
  }
  expect(setting.sort()).toEqual([
    "packages/data/src/db/pool.ts",
    "packages/data/src/projectTransfer/moveBetweenOwnTenants.ts",
  ]);
});

describe("moveBetweenOwnTenants, of a single item leaving a space", () => {
  /** The owner of a shared project and the transfer of a task of it back to them. */
  async function newLeavingTransfer() {
    const root = await owner.world.newProject({ name: "Shed" });
    const task = await owner.world.newLinkedItem("tasks", "project", root, { name: "Saw" });
    const { spaceId } = await shareWithEditor(adminPool, pool, owner, root);
    const transfer = await runInTenant(owner.tenantId, () =>
      withTransaction(pool, (client) =>
        insertItemTransfer(client, {
          userId: owner.userId,
          personalTenantId: owner.tenantId,
          spaceTenantId: spaceId,
          leaving: true,
          itemId: task,
          targetProjectId: null,
        }),
      ),
    );
    return { transfer, spaceId };
  }

  it("runs the first half in the space and the second in the person's tenant", async () => {
    const { transfer, spaceId } = await newLeavingTransfer();
    const seen: unknown[] = [];

    await inSystem(() =>
      moveBetweenOwnTenants(pool, transfer.id, {
        readHalf: async ({ client }) => void seen.push(await tenantSetting(client)),
        writeHalf: async ({ client }) => void seen.push(await tenantSetting(client)),
      }),
    );

    expect(seen).toEqual([spaceId, owner.tenantId]);
  });

  it.each([
    [
      "a person who owns the space no more",
      "UPDATE tenant_memberships SET role = 'editor' WHERE tenant_id = $1 AND user_id = $2",
      "space_closed",
    ],
    [
      "a person who is no member any more",
      "UPDATE tenant_memberships SET state = 'removed' WHERE tenant_id = $1 AND user_id = $2",
      "space_closed",
    ],
  ])("enters no tenant for %s", async (_label, change, message) => {
    const { transfer, spaceId } = await newLeavingTransfer();
    await adminPool.query(change, [spaceId, owner.userId]);
    let started = false;
    const halves = {
      ...NOTHING,
      readHalf: async () => {
        started = true;
      },
    };

    await expect(inSystem(() => moveBetweenOwnTenants(pool, transfer.id, halves))).rejects.toThrow(message);
    expect(started).toBe(false);
  });
});
