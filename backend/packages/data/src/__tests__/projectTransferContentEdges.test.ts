// What a transfer does with content in the less common states: files with a transcription preparation or without a
// hash, a transfer that ends without its move, a running export, and items purged or written late in the space.
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import type { Pool } from "pg";
import * as Y from "yjs";
import { readPageBlocks, writeBlock } from "@alldots/block-model";
import { runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBlob, tenantBlobStorageKey } from "../blobs/blobsStore.js";
import { withTransaction } from "../db/pool.js";
import { cleanupExpiredDocHistory, rebaselineDocHistory } from "../docs/docHistory.js";
import { loadDoc } from "../docs/docPersistence.js";
import { createSubpageWithClient } from "../docs/pageOperations.js";
import { ensurePagesDatabase } from "../docs/pagesDatabase.js";
import { LocalFsBlobStorageWriter } from "../mail/blobStorage.js";
import { TRANSFER_STEPS } from "../projectTransfer/transferSteps.js";
import { writePageTextBlocks } from "../testSupport/pageFixtures.js";
import {
  asEditor,
  endShare,
  purgeDeletedTenants,
  shareWithEditor,
  spaceWorld,
} from "../testSupport/projectReturnFixtures.js";
import {
  letLeaseRunOut,
  newShareOwner,
  prepareShare,
  runTransfer,
  runTransferStrictly,
  STEPS_WITH_WAITING_MOVE,
  startShare,
  transfersOf,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

let adminPool: Pool;
let pool: Pool;
let owner: ShareOwner;
let storageRoot: string;
let files: LocalFsBlobStorageWriter;

beforeAll(async () => {
  storageRoot = await mkdtemp(join(tmpdir(), "alldots-transfer-edges-"));
  process.env.FILES_STORAGE_DIR = join(storageRoot, "files");
  process.env.MAIL_ATTACHMENTS_DIR = join(storageRoot, "mail");
  files = new LocalFsBlobStorageWriter(process.env.FILES_STORAGE_DIR);
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  owner = await newShareOwner(adminPool, pool);
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
  await rm(storageRoot, { recursive: true, force: true });
});

const own = <T>(work: () => Promise<T>): Promise<T> => owner.world.run(work);

async function newBlob(text: string, tenantId = owner.tenantId): Promise<string> {
  return runInTenant(tenantId, () =>
    withTransaction(pool, async (client) => {
      const storageKey = await tenantBlobStorageKey(client, `files/${randomUUID()}-note`);
      const written = await files.writeStream(storageKey, Readable.from([Buffer.from(text)]));
      return (await createBlob(client, { mimeType: "audio/mp4", storageKey, ...written })).id;
    }),
  );
}

/** The text of the blob, which must be a row of the tenant. */
async function blobText(tenantId: string, blobId: string): Promise<string> {
  const { rows } = await adminPool.query<{ storage_key: string }>(
    "SELECT storage_key FROM blobs WHERE tenant_id = $1 AND id = $2",
    [tenantId, blobId],
  );
  return (await buffer(files.readStream(rows[0]!.storage_key))).toString();
}

async function fileItem(projectId: string, name: string, blobId: string, alsoIn?: string): Promise<string> {
  const id = await owner.world.newLinkedItem("files", "projects", projectId, { name, file: { blobId } });
  if (alsoIn !== undefined) await owner.world.link("files", "projects", id, alsoIn);
  return id;
}

async function itemsNamed(tenantId: string, name: string) {
  const { rows } = await adminPool.query<{ id: string; blob_id: string; normalized: string | null }>(
    `SELECT id, properties -> 'file' ->> 'blobId' AS blob_id, computed -> 'prepare' ->> 'normalizedBlobId' AS normalized
       FROM items WHERE tenant_id = $1 AND properties ->> 'name' = $2`,
    [tenantId, name],
  );
  return rows;
}

async function filesOf(tenantId: string): Promise<string[]> {
  const entries = await readdir(join(storageRoot, "files", tenantId), { recursive: true, withFileTypes: true }).catch(
    () => [],
  );
  return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
}

async function count(table: string, tenantId: string): Promise<number> {
  const { rows } = await adminPool.query<{ n: number }>(
    // Only the two literal names below are passed.
    `SELECT count(*)::int AS n FROM ${table === "pages" ? "project_transfer_pages" : "project_transfer_blobs"}
      WHERE tenant_id = $1`,
    [tenantId],
  );
  return rows[0]!.n;
}

describe("a file with a transcription preparation", () => {
  it("keeps it, with blobs of the tenant it is in, when it moves and when it is copied", async () => {
    const root = await owner.world.newProject({ name: "Audio" });
    const elsewhere = await owner.world.newProject({ name: "Elsewhere" });
    const moved = await fileItem(root, "own.m4a", await newBlob("own recording"));
    const used = await fileItem(root, "used.m4a", await newBlob("used recording"), elsewhere);
    for (const [itemId, text] of [
      [moved, "own normalized"],
      [used, "used normalized"],
    ] as const) {
      await adminPool.query(
        `UPDATE items SET computed = computed || jsonb_build_object('prepare', jsonb_build_object('normalizedBlobId', $2::text))
          WHERE id = $1`,
        [itemId, await newBlob(text)],
      );
    }

    const shared = await shareWithEditor(adminPool, pool, owner, root);
    for (const [name, text] of [
      ["own.m4a", "own normalized"],
      ["used.m4a", "used normalized"],
    ] as const) {
      const [item] = await itemsNamed(shared.spaceId, name);
      expect(await blobText(shared.spaceId, item!.normalized!)).toBe(text);
    }
    const back = await endShare(pool, owner, root);
    await runTransferStrictly(pool, back.id);

    for (const [name, text] of [
      ["own.m4a", "own normalized"],
      ["used.m4a", "used normalized"],
    ] as const) {
      const items = await itemsNamed(owner.tenantId, name);
      expect(items).toHaveLength(1);
      expect(await blobText(owner.tenantId, items[0]!.normalized!)).toBe(text);
    }
  });
});

describe("an unchanged copy of a file without a hash", () => {
  it("folds into its original and leaves no blob behind", async () => {
    const root = await owner.world.newProject({ name: "Hashless" });
    const elsewhere = await owner.world.newProject({ name: "Also here" });
    const blobId = await newBlob("hashless shared bytes");
    await fileItem(root, "hashless.bin", blobId, elsewhere);
    await adminPool.query("UPDATE blobs SET content_hash = NULL WHERE id = $1", [blobId]);
    const before = await filesOf(owner.tenantId);

    await shareWithEditor(adminPool, pool, owner, root);
    const back = await endShare(pool, owner, root);
    await runTransferStrictly(pool, back.id);

    expect(await itemsNamed(owner.tenantId, "hashless.bin")).toMatchObject([{ blob_id: blobId }]);
    expect(await filesOf(owner.tenantId)).toHaveLength(before.length);
  });
});

describe("a transfer that ends without its move", () => {
  const exhaust = async (transferId: string): Promise<void> => {
    await adminPool.query("UPDATE project_transfers SET attempts = 100 WHERE id = $1", [transferId]);
    await runTransfer(pool, transferId);
    await runTransfer(pool, transferId);
  };

  it("forgets the pages of a share with no files", async () => {
    const root = await owner.world.newProject({ name: "Pages only" });
    await own(() => writePageTextBlocks(pool, root, ["only text"]));
    const share = await prepareShare(adminPool, pool, owner, root);
    expect(await count("pages", owner.tenantId)).toBeGreaterThan(0);
    const before = await count("pages", owner.tenantId);

    await exhaust(share.id);

    expect(await transfersOf(adminPool, root)).toMatchObject([{ state: "failed" }]);
    expect(await count("pages", owner.tenantId)).toBe(before - 1);
  });

  it("deletes what a return copied into the owner's directory", async () => {
    const root = await owner.world.newProject({ name: "Stopped return" });
    await fileItem(root, "kept.bin", await newBlob("bytes of the stopped return"));
    await shareWithEditor(adminPool, pool, owner, root);
    const before = await filesOf(owner.tenantId);
    const back = await endShare(pool, owner, root);
    await runTransfer(pool, back.id, {
      ...STEPS_WITH_WAITING_MOVE,
      return: { ...STEPS_WITH_WAITING_MOVE.return, prepare: TRANSFER_STEPS.return.prepare, move: waiting },
    });
    await letLeaseRunOut(adminPool, back.id);
    expect(await filesOf(owner.tenantId)).toHaveLength(before.length + 1);

    await exhaust(back.id);

    expect(await filesOf(owner.tenantId)).toEqual(before);
    expect(await count("blobs", owner.tenantId)).toBe(0);
  });
});

const waiting = { name: "waitingMove", run: async () => {} };

describe("an export of the owner's tenant that runs during a share", () => {
  it("keeps the old files until it has ended", async () => {
    const root = await owner.world.newProject({ name: "Exported" });
    await fileItem(root, "exported.bin", await newBlob("exported bytes"));
    const share = await startShare(pool, owner, root);
    const before = await filesOf(owner.tenantId);
    const { rows } = await adminPool.query<{ id: string }>(
      "INSERT INTO tenant_exports (tenant_id, requested_by, status) VALUES ($1, $2, 'running') RETURNING id",
      [owner.tenantId, owner.userId],
    );

    await runTransfer(pool, share.id);

    expect(await transfersOf(adminPool, root)).toMatchObject([{ state: "settling" }]);
    expect(await filesOf(owner.tenantId)).toEqual(before);
    await adminPool.query("DELETE FROM tenant_exports WHERE id = $1", [rows[0]!.id]);
    await letLeaseRunOut(adminPool, share.id);
    await runTransferStrictly(pool, share.id);
    expect(await filesOf(owner.tenantId)).toHaveLength(before.length - 1);
  });
});

describe("the history of a detached original", () => {
  it("is left as it is by retention, cleanup and compaction", async () => {
    const root = await owner.world.newProject({ name: "Old history" });
    await own(() => writePageTextBlocks(pool, root, ["written long ago"]));
    const { rows } = await adminPool.query<{ id: string }>("SELECT id FROM docs WHERE item_id = $1", [root]);
    const docId = rows[0]!.id;
    await shareWithEditor(adminPool, pool, owner, root);
    await adminPool.query("UPDATE doc_snapshot_history SET expires_at = now() - interval '1 hour' WHERE doc_id = $1", [
      docId,
    ]);
    await adminPool.query("UPDATE doc_history_updates SET expires_at = now() - interval '1 hour' WHERE doc_id = $1", [
      docId,
    ]);
    const stored = async () =>
      (
        await adminPool.query<Record<string, number>>(
          `SELECT (SELECT count(*)::int FROM doc_updates WHERE doc_id = $1) AS updates,
                  (SELECT count(*)::int FROM doc_history_updates WHERE doc_id = $1) AS history,
                  (SELECT count(*)::int FROM doc_snapshot_history WHERE doc_id = $1) AS versions`,
          [docId],
        )
      ).rows[0];
    const before = await stored();
    expect(before?.updates).toBeGreaterThan(0);

    await own(async () => {
      await rebaselineDocHistory(pool, docId);
      await cleanupExpiredDocHistory(pool);
      await loadDoc(pool, docId, 1);
    });

    expect(await stored()).toEqual(before);
  });
});

describe("an item purged in the space", () => {
  it("has its original deleted on the return, so its trashed subpage can be purged", async () => {
    const root = await owner.world.newProject({ name: "Purged there" });
    const task = await owner.world.newLinkedItem("tasks", "project", root, { name: "Gone soon" });
    await own(() => writePageTextBlocks(pool, task, ["notes of the task"]));
    const subpage = await own(async () => {
      const { pages } = await withTransaction(pool, (client) =>
        createSubpageWithClient(client, { parent: { itemId: task }, title: "Under it" }, "user"),
      );
      const database = await withTransaction(pool, ensurePagesDatabase);
      await owner.world.cp.softDeleteItem(database.id, pages[0]!.pageItemId);
      return pages[0]!.pageItemId;
    });
    const shared = await shareWithEditor(adminPool, pool, owner, root);
    const space = await spaceWorld(pool, shared);
    await asEditor(shared, async () => {
      await space.cp.softDeleteItem(space.databaseId("tasks"), task);
      await space.cp.purgeExpiredTrashSubtree(task, new Date(Date.now() + 1000));
    });

    const back = await endShare(pool, owner, root);
    await runTransferStrictly(pool, back.id);

    const { rows } = await adminPool.query("SELECT 1 FROM docs WHERE detached_item_id = $1", [task]);
    expect(rows).toEqual([]);
    await own(() => owner.world.cp.purgeExpiredTrashSubtree(subpage, new Date(Date.now() + 1000)));
    const left = await adminPool.query("SELECT 1 FROM items WHERE id = $1", [subpage]);
    expect(left.rows).toEqual([]);
  });
});

describe("a file and a page that reach a returned space late", () => {
  it("wait for the transfer to be done and are then brought to the owner", async () => {
    const root = await owner.world.newProject({ name: "Late content" });
    const shared = await shareWithEditor(adminPool, pool, owner, root);
    const back = await endShare(pool, owner, root);
    await runTransferStrictly(pool, back.id);
    const blobId = await newBlob("late bytes", shared.spaceId);
    const late = randomUUID();
    // No write reaches a deleting space, so the rows are planted.
    await adminPool.query(
      `INSERT INTO items (tenant_id, id, database_id, properties)
       SELECT $1, $2, id, jsonb_build_object('name', 'late.bin', 'file', jsonb_build_object('blobId', $3::text))
         FROM databases WHERE tenant_id = $1 AND owner_module_id = 'files'`,
      [shared.spaceId, late, blobId],
    );
    const written = new Y.Doc();
    writeBlock(written, { id: randomUUID(), type: "text", text: "late words" });
    const docId = randomUUID();
    await adminPool.query("INSERT INTO docs (tenant_id, id, item_id, kind) VALUES ($1, $2, $3, 'page')", [
      shared.spaceId,
      docId,
      late,
    ]);
    await adminPool.query(
      "INSERT INTO doc_snapshots (tenant_id, doc_id, state, state_vector) VALUES ($1, $2, $3, $4)",
      [shared.spaceId, docId, Buffer.from(Y.encodeStateAsUpdate(written)), Buffer.from(Y.encodeStateVector(written))],
    );
    await adminPool.query("UPDATE project_transfers SET state = 'settling', finished_at = NULL WHERE id = $1", [
      back.id,
    ]);

    await purgeDeletedTenants(pool);
    expect(await itemsNamed(owner.tenantId, "late.bin")).toEqual([]);

    await adminPool.query("UPDATE project_transfers SET state = 'done', finished_at = now() WHERE id = $1", [back.id]);
    await purgeDeletedTenants(pool);

    const [item] = await itemsNamed(owner.tenantId, "late.bin");
    expect(await blobText(owner.tenantId, item!.blob_id)).toBe("late bytes");
    const { rows } = await adminPool.query<{ state: Buffer }>(
      "SELECT s.state FROM docs d JOIN doc_snapshots s ON s.doc_id = d.id WHERE d.item_id = $1 AND d.tenant_id = $2",
      [late, owner.tenantId],
    );
    const brought = new Y.Doc();
    Y.applyUpdate(brought, rows[0]!.state);
    expect(readPageBlocks(brought).map((block) => block.text.map((run) => run.insert).join(""))).toEqual([
      "late words",
    ]);
  });
});
