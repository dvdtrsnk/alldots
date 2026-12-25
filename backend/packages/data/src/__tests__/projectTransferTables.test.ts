import { readFile } from "node:fs/promises";
import type { Pool, PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { withTransaction } from "../db/pool.js";
import type { ColumnClass } from "../projectTransfer/parts/part.js";
import {
  GLOBAL_ITEM_COLUMNS,
  listUnclassified,
  listUnclassifiedTasks,
  TRANSFER_COMPUTED_KEYS,
  TRANSFER_PROPERTIES,
  TRANSFER_TABLES,
} from "../projectTransfer/transferTables.js";
import { newShareOwner, type ShareOwner } from "../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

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

/** What the lists do not know after `change`, which is rolled back. */
async function unclassifiedAfter(change: string): Promise<string[]> {
  const client: PoolClient = await adminPool.connect();
  try {
    await client.query("BEGIN");
    await client.query(change);
    return await listUnclassified(client);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
}

describe("the classification of the move", () => {
  it("knows every tenant table, column and unique key of the catalog, and no other", async () => {
    expect(await runAsSystem("test", () => withTransaction(pool, listUnclassified))).toEqual([]);
  });

  it.each([
    [
      "a table with an item column",
      `CREATE TABLE project_badges (tenant_id uuid NOT NULL, item_id uuid NOT NULL, PRIMARY KEY (tenant_id, item_id));
       COMMENT ON TABLE project_badges IS 'alldots:tenancy=tenant'`,
      ["table project_badges"],
    ],
    ["an id column", "ALTER TABLE views ADD COLUMN pinned_item_id uuid", ["column views.pinned_item_id"]],
    ["a JSON column", "ALTER TABLE task_recurrence ADD COLUMN extra jsonb", ["column task_recurrence.extra"]],
    [
      "a unique key that does not begin with the tenant",
      "CREATE UNIQUE INDEX views_name_uq ON views (name, id)",
      ["unique key views.views_name_uq"],
    ],
    [
      "a listed column that is gone",
      "ALTER TABLE project_mail_signals DROP COLUMN project_item_id CASCADE",
      ["no column project_mail_signals.project_item_id"],
    ],
  ])("reports %s", async (_label, change, problems) => {
    expect(await unclassifiedAfter(change)).toEqual(expect.arrayContaining(problems));
  });

  it("knows every queue task, and reports one it does not", () => {
    expect(listUnclassifiedTasks()).toEqual([]);
    expect(listUnclassifiedTasks(["reminderSweep2", "projectTransfer"])).toEqual(["reminderSweep2"]);
  });

  it("knows every seeded property whose value is JSON, a file or an id", async () => {
    const seeded = await runInTenant(owner.tenantId, () =>
      withTransaction(pool, async (client) => {
        const { rows } = await client.query<{ name: string }>(
          `SELECT coalesce(d.key, d.owner_module_id) || '.' || p.key AS name
             FROM properties p JOIN databases d ON d.id = p.database_id
            WHERE d.system AND (p.type IN ('json', 'file', 'files', 'image', 'member') OR p.key ~ '(Id|Ids)$')
            ORDER BY 1`,
        );
        return rows.map((row) => row.name);
      }),
    );
    expect(seeded.filter((name) => !TRANSFER_PROPERTIES.has(name))).toEqual([]);
  });

  it("names writers that exist", async () => {
    const classes: ColumnClass[] = [
      ...[...TRANSFER_TABLES.values()].flatMap((entry) => Object.values(entry.columns)),
      ...TRANSFER_PROPERTIES.values(),
      ...TRANSFER_COMPUTED_KEYS.values(),
      ...Object.values(GLOBAL_ITEM_COLUMNS),
    ];
    const writers = new Set(
      classes.flatMap((entry) => (typeof entry === "object" && "writer" in entry ? [entry.writer] : [])),
    );
    const missing: string[] = [];
    for (const writer of writers) {
      const [file, name] = writer.split("#");
      const source = await readFile(new URL(`../${file}`, import.meta.url), "utf8").catch(() => "");
      const declaration = new RegExp(`^( {2}async |(export )?(async )?function |export const )${name}\\b`, "m");
      if (!declaration.test(source)) missing.push(writer);
    }
    expect(writers.size).toBeGreaterThan(0);
    expect(missing).toEqual([]);
  });
});
