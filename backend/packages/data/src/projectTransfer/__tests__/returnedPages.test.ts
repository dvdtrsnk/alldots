import type { Pool } from "pg";
import { deleteBlocks, readPageBlocks } from "@alldots/block-model";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runAsSystem } from "@alldots/shared";
import type { BlobStorageWriter } from "../../mail/blobStorage.js";
import { withTransaction } from "../../db/pool.js";
import { handleDocHistoryCleanupTask } from "../../docs/docHistory.js";
import { mutateDoc } from "../../docs/docPersistence.js";
import { getDocByItemId } from "../../docs/docsStore.js";
import { createSubpageWithClient } from "../../docs/pageOperations.js";
import { sweepOrphanedPages } from "../../docs/pageOrphanSweep.js";
import { purgeExpiredTrash } from "../../trash/purgeExpiredTrash.js";
import { writePageTextBlocks } from "../../testSupport/pageFixtures.js";
import { asEditor, endShare, returnedPagesOf } from "../../testSupport/projectReturnFixtures.js";
import {
  letLeaseRunOut,
  MOVE_MARK,
  newShareOwner,
  runTransfer,
  runTransferStrictly,
  type ShareOwner,
} from "../../testSupport/projectTransferFixtures.js";
import { failingStatement, losingAnswerOfCommitAfter } from "../../testSupport/lostConnection.js";
import {
  drainSyncJobs,
  endA,
  memberWorksInA,
  shareA,
  twoProjects,
  type ProjectASpace,
  type TwoProjects,
} from "../../testSupport/returnedContentFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../../testSupport/testDb.js";

/** No item of these tests has a file. */
const storage: BlobStorageWriter = {
  writeStream: () => Promise.reject(new Error("Nothing is stored here")),
  delete: () => Promise.resolve(),
  readStream: () => {
    throw new Error("Nothing is read here");
  },
};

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

/** A person in project A, which is shared with a member. */
async function sharedPerson(): Promise<{ world: TwoProjects; a: ProjectASpace }> {
  const world = await twoProjects(adminPool, pool, owner);
  return { world, a: await shareA(adminPool, pool, world) };
}

/** The person's project has come back with a member's sentence and subpage on it. */
async function returnedPerson() {
  const { world, a } = await sharedPerson();
  await memberWorksInA(pool, a);
  await drainSyncJobs(adminPool, pool);
  await endA(pool, world);
  const [page] = await returnedPagesOf(adminPool, owner.tenantId, world.person);
  if (page === undefined) throw new Error("There is no returned page");
  return { world, page };
}

/** Every stored byte of the documents of the item and its subpages, but for the pages a sharing left. */
async function documentsOf(itemId: string): Promise<string[]> {
  const { rows } = await adminPool.query<{ stored: string }>(
    `WITH RECURSIVE tree AS (
       SELECT id FROM items WHERE tenant_id = $1 AND id = $2
       UNION ALL
       SELECT i.id FROM items i JOIN tree ON i.tenant_id = $1 AND i.properties ->> 'parentItemId' = tree.id::text
        WHERE NOT EXISTS (SELECT 1 FROM project_returned_pages r WHERE r.tenant_id = $1 AND r.page_id = i.id)),
     document AS (SELECT d.id FROM docs d JOIN tree ON d.item_id = tree.id WHERE d.tenant_id = $1)
     SELECT stored FROM (
       SELECT doc_id::text || encode(state, 'hex') AS stored FROM doc_snapshots WHERE doc_id IN (SELECT id FROM document)
       UNION ALL
       SELECT doc_id::text || encode(update, 'hex') FROM doc_updates WHERE doc_id IN (SELECT id FROM document)
       UNION ALL
       SELECT doc_id::text || encode(update, 'hex') FROM doc_history_updates WHERE doc_id IN (SELECT id FROM document)
       UNION ALL
       SELECT doc_id::text || encode(state, 'hex') FROM doc_snapshot_history WHERE doc_id IN (SELECT id FROM document)
     ) documents ORDER BY stored`,
    [owner.tenantId, itemId],
  );
  return rows.map((row) => row.stored);
}

async function deletedAt(itemId: string): Promise<string | null> {
  const { rows } = await adminPool.query<{ deleted_at: string | null }>(
    "SELECT deleted_at::text FROM items WHERE tenant_id = $1 AND id = $2",
    [owner.tenantId, itemId],
  );
  const item = rows[0];
  if (!item) throw new Error("There is no item");
  return item.deleted_at;
}

async function databaseOf(itemId: string): Promise<string> {
  const { rows } = await adminPool.query<{ database_id: string }>(
    "SELECT database_id FROM items WHERE tenant_id = $1 AND id = $2",
    [owner.tenantId, itemId],
  );
  const item = rows[0];
  if (!item) throw new Error("There is no item");
  return item.database_id;
}

const trash = async (itemId: string) => {
  const databaseId = await databaseOf(itemId);
  await owner.world.run(() => owner.world.cp.softDeleteItem(databaseId, itemId));
};
const restore = async (itemId: string) => {
  const databaseId = await databaseOf(itemId);
  await owner.world.run(() => owner.world.cp.restoreItem(databaseId, itemId));
};

describe("a returned page", () => {
  it("leaves the original's document, subpages and history as they were, also after trash and restore", async () => {
    const { world, a } = await sharedPerson();
    await memberWorksInA(pool, a);
    await drainSyncJobs(adminPool, pool);
    const before = await documentsOf(world.person);
    expect(before).not.toEqual([]);

    await endA(pool, world);
    expect(await documentsOf(world.person)).toEqual(before);
    const [page] = await returnedPagesOf(adminPool, owner.tenantId, world.person);
    if (page === undefined) throw new Error("There is no returned page");
    await trash(page);
    await restore(page);
    expect(await documentsOf(world.person)).toEqual(before);
  });

  const copyText = async (a: ProjectASpace, edit: (docId: string) => Promise<void>) => {
    await asEditor(a.shared, async () => {
      const doc = await withTransaction(pool, (client) => getDocByItemId(client, a.person));
      if (!doc) throw new Error("The copy has no page");
      await edit(doc.id);
    });
  };

  it.each([
    [
      "only syncs wrote on the copy's page",
      0,
      async (world: TwoProjects) => {
        await owner.world.run(() => writePageTextBlocks(pool, world.person, ["Later from the owner"]));
      },
    ],
    [
      "a member only deleted a sentence",
      1,
      async (_world: TwoProjects, a: ProjectASpace) =>
        copyText(a, (docId) =>
          mutateDoc(pool, docId, "user", (ydoc) => {
            const block = readPageBlocks(ydoc).find((entry) => !entry.synthetic);
            if (!block?.id) throw new Error("There is no block");
            deleteBlocks(ydoc, [block.id]);
          }),
        ),
    ],
    [
      "a member wrote more than 30 days ago",
      1,
      async (world: TwoProjects, a: ProjectASpace) => {
        await asEditor(a.shared, () => writePageTextBlocks(pool, a.person, ["Written long ago"]));
        // No writer back-dates a document or its history, so the time that passed is set directly.
        for (const table of ["doc_history_updates", "doc_updates"]) {
          await adminPool.query(`UPDATE ${table} SET created_at = now() - interval '40 days' WHERE tenant_id = $1`, [
            a.shared.spaceId,
          ]);
        }
        await adminPool.query(
          "UPDATE docs SET written_at = now() - interval '40 days' WHERE tenant_id = $1 AND written_at IS NOT NULL",
          [a.shared.spaceId],
        );
        await runAsSystem("test", () => handleDocHistoryCleanupTask(pool));
        await owner.world.run(() => writePageTextBlocks(pool, world.person, ["Later from the owner"]));
      },
    ],
    [
      "a member only changed a value",
      1,
      async (_world: TwoProjects, a: ProjectASpace) => {
        await asEditor(a.shared, () =>
          a.space.cp.updateItem({
            databaseId: a.space.databaseId("people"),
            itemId: a.person,
            propertiesPatch: { phones: "+420 999 000 111" },
          }),
        );
      },
    ],
    [
      "a member only made an empty subpage",
      1,
      async (_world: TwoProjects, a: ProjectASpace) => {
        await asEditor(a.shared, () =>
          withTransaction(pool, (client) =>
            createSubpageWithClient(client, { parent: { itemId: a.person }, title: "Empty" }, "user"),
          ),
        );
      },
    ],
    [
      "a member put the addresses the owner has in another order",
      0,
      async (world: TwoProjects, a: ProjectASpace) => {
        await owner.world.run(() =>
          owner.world.cp.updateItem({
            databaseId: owner.world.databaseId("people"),
            itemId: world.person,
            propertiesPatch: { emails: "one@green.example, two@green.example" },
          }),
        );
        await drainSyncJobs(adminPool, pool);
        await asEditor(a.shared, () =>
          a.space.cp.updateItem({
            databaseId: a.space.databaseId("people"),
            itemId: a.person,
            propertiesPatch: { emails: "two@green.example, one@green.example" },
          }),
        );
      },
    ],
  ])("is made as %s decides", async (_name, pages, write) => {
    const { world, a } = await sharedPerson();
    await drainSyncJobs(adminPool, pool);
    await write(world, a);
    await drainSyncJobs(adminPool, pool);

    await endA(pool, world);

    expect(await returnedPagesOf(adminPool, owner.tenantId, world.person)).toHaveLength(pages);
  });

  it("is not made for an own subpage nobody wrote on, whose copy leaves with the space", async () => {
    const world = await twoProjects(adminPool, pool, owner);
    await owner.world.run(() =>
      withTransaction(pool, (client) =>
        createSubpageWithClient(client, { parent: { itemId: world.person }, title: "Own" }, "user"),
      ),
    );
    const subpages = async () => {
      const { rows } = await adminPool.query<{ id: string }>(
        "SELECT id FROM items WHERE tenant_id = $1 AND properties ->> 'parentItemId' = $2",
        [owner.tenantId, world.person],
      );
      return rows.map((row) => row.id);
    };
    const before = await subpages();
    expect(before).toHaveLength(1);
    await shareA(adminPool, pool, world);
    await drainSyncJobs(adminPool, pool);

    await endA(pool, world);

    expect(await returnedPagesOf(adminPool, owner.tenantId, world.person)).toEqual([]);
    expect(await subpages()).toEqual(before);
  });

  it("forgets on restore a filled value that left its person in the trash", async () => {
    const { world } = await returnedPerson();
    const filled = async () => {
      const { rows } = await adminPool.query<{ property_id: string; value: string }>(
        `SELECT v.property_id, v.value #>> '{}' AS value FROM project_returned_values v
           JOIN properties p ON p.tenant_id = v.tenant_id AND p.id = v.property_id
          WHERE v.tenant_id = $1 AND v.item_id = $2 AND p.key = 'relationship'`,
        [owner.tenantId, world.person],
      );
      return rows;
    };
    const [value] = await filled();
    if (!value) throw new Error("The return filled no relationship");

    await trash(world.person);
    // Writes the trashed item directly, past the hooks of an update.
    await owner.world.run(() => owner.world.cp.removePropertyOption(value.property_id, value.value));
    expect(await filled()).toEqual([value]);
    await restore(world.person);

    expect(await filled()).toEqual([]);
  });

  it("is left alone by the orphan sweep however old, which trashes an orphan below it", async () => {
    const { page } = await returnedPerson();
    const { rows } = await adminPool.query<{ id: string }>(
      "SELECT id FROM items WHERE tenant_id = $1 AND properties ->> 'parentItemId' = $2",
      [owner.tenantId, page],
    );
    const [below] = rows;
    if (!below) throw new Error("The returned page has no subpage");
    await owner.world.run(async () => {
      const doc = await withTransaction(pool, (client) => getDocByItemId(client, page));
      if (!doc) throw new Error("The returned page has no document");
      await mutateDoc(pool, doc.id, "user", (ydoc) => {
        deleteBlocks(
          ydoc,
          readPageBlocks(ydoc).flatMap((block) => (block.pageId === below.id && block.id ? [block.id] : [])),
        );
      });
    });
    // No writer back-dates a document or a page, so the idle time is set directly.
    await adminPool.query("UPDATE docs SET last_edited_at = now() - interval '3 years' WHERE tenant_id = $1", [
      owner.tenantId,
    ]);
    await adminPool.query("UPDATE items SET created_at = now() - interval '3 years' WHERE tenant_id = $1", [
      owner.tenantId,
    ]);

    await runAsSystem("test", () => sweepOrphanedPages(pool));

    expect(await deletedAt(page)).toBeNull();
    expect(await deletedAt(below.id)).not.toBeNull();
  });

  it("goes to the trash, back and away with its person", async () => {
    const { world, page } = await returnedPerson();

    await trash(world.person);
    expect(await deletedAt(page)).not.toBeNull();
    await restore(world.person);
    expect(await deletedAt(page)).toBeNull();

    await trash(world.person);
    // The retention sweep of the trash, with no days left to wait.
    await owner.world.run(() => purgeExpiredTrash(pool, storage, 0));
    const { rows } = await adminPool.query<{ n: number }>(
      `SELECT ((SELECT count(*) FROM items WHERE tenant_id = $1 AND id = $2)
             + (SELECT count(*) FROM project_returned_pages WHERE tenant_id = $1 AND item_id = $3))::int AS n`,
      [owner.tenantId, page, world.person],
    );
    expect(rows[0]?.n).toBe(0);
  });

  it("goes into the trash of an original that is in the trash, and comes out with it", async () => {
    const { world, a } = await sharedPerson();
    await memberWorksInA(pool, a);
    await drainSyncJobs(adminPool, pool);
    await trash(world.person);

    await endA(pool, world);

    const [page] = await returnedPagesOf(adminPool, owner.tenantId, world.person);
    if (page === undefined) throw new Error("There is no returned page");
    const { rows: below } = await adminPool.query<{ id: string }>(
      "SELECT id FROM items WHERE tenant_id = $1 AND properties ->> 'parentItemId' = $2",
      [owner.tenantId, page],
    );
    expect(below).toHaveLength(1);
    const tree = [page, ...below.map((row) => row.id)];
    for (const id of tree) expect(await deletedAt(id)).toBe(await deletedAt(world.person));
    await restore(world.person);
    for (const id of tree) expect(await deletedAt(id)).toBeNull();
  });

  it.each([
    [
      "before the commit",
      (target: Pool) => failingStatement(target, "INSERT INTO project_returned_pages", { times: 1 }),
    ],
    ["at the commit", (target: Pool) => losingAnswerOfCommitAfter(target, MOVE_MARK)],
  ])("is one, with one row for each value, when the return stops %s and repeats", async (_name, stopping) => {
    const { world, a } = await sharedPerson();
    await memberWorksInA(pool, a);
    await drainSyncJobs(adminPool, pool);
    const transfer = await endShare(pool, owner, world.projectA);

    await runTransfer(stopping(pool), transfer.id);
    await letLeaseRunOut(adminPool, transfer.id);
    await runTransferStrictly(pool, transfer.id);

    expect(await returnedPagesOf(adminPool, owner.tenantId, world.person)).toHaveLength(1);
    const { rows } = await adminPool.query<{ n: number; distinct: number }>(
      `SELECT count(*)::int AS n, count(DISTINCT (item_id, property_id, value))::int AS distinct
         FROM project_returned_values WHERE tenant_id = $1 AND project_id = $2`,
      [owner.tenantId, world.projectA],
    );
    // The birthday, its flag, the relationship, the company's number and the link of the new company.
    expect(rows[0]).toEqual({ n: 5, distinct: 5 });
  });
});
