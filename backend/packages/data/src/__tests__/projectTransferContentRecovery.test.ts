import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import type { Pool, PoolClient } from "pg";
import * as Y from "yjs";
import { readPageBlocks } from "@alldots/block-model";
import { runAsSystem } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBlob, tenantBlobStorageKey } from "../blobs/blobsStore.js";
import { withTransaction } from "../db/pool.js";
import { createSubpageWithClient } from "../docs/pageOperations.js";
import { LocalFsBlobStorageWriter } from "../mail/blobStorage.js";
import { readProjectSharing } from "../projectTransfer/sharingState.js";
import { handleProjectTransferTask } from "../projectTransfer/transferJob.js";
import { TransferLeaseLostError, transferStorages } from "../projectTransfer/transferStorage.js";
import { TRANSFER_STEPS, type TransferSteps } from "../projectTransfer/transferSteps.js";
import { holdTransaction } from "../testSupport/heldTransaction.js";
import { beforeStatementsAfter, stoppingAfterCommit } from "../testSupport/lostConnection.js";
import { appendPageText, writePageTextBlocks } from "../testSupport/pageFixtures.js";
import { endShare } from "../testSupport/projectReturnFixtures.js";
import {
  newShareOwner,
  prepareShare,
  runTransfer,
  runTransferStrictly,
  startShare,
  transfersOf,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { snapshotTenant } from "../testSupport/tenantSnapshot.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

const BYTES = "the plan of the beds, line after line\n".repeat(100);

let adminPool: Pool;
let pool: Pool;
let owner: ShareOwner;
let storageRoot: string;
let files: LocalFsBlobStorageWriter;

beforeAll(async () => {
  storageRoot = await mkdtemp(join(tmpdir(), "alldots-transfer-recovery-"));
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

interface Project {
  root: string;
  file: string;
}

/** A project with one file and one page. Every file has bytes of its own, which a tenant holds once. */
async function newProject(): Promise<Project> {
  const root = await owner.world.newProject({ name: "Garden" });
  const bytes = `${BYTES}${randomUUID()}`;
  const blobId = await own(() =>
    withTransaction(pool, async (client) => {
      const storageKey = await tenantBlobStorageKey(client, `files/${randomUUID()}-plan`);
      const written = await files.writeStream(storageKey, Readable.from([Buffer.from(bytes)]));
      return (await createBlob(client, { mimeType: "text/plain", storageKey, ...written })).id;
    }),
  );
  const file = await owner.world.newLinkedItem("files", "projects", root, { name: "plan", file: { blobId } });
  await own(() => writePageTextBlocks(pool, root, ["Sow in May"]));
  return { root, file };
}

/** The tenant of the file, after checking that its bytes are all there and match its row. */
async function checkedFile(file: string): Promise<string> {
  const { rows } = await adminPool.query<{ tenant_id: string; storage_key: string; content_hash: string }>(
    `SELECT b.tenant_id, b.storage_key, b.content_hash FROM items i
       JOIN blobs b ON b.tenant_id = i.tenant_id AND b.id::text = i.properties -> 'file' ->> 'blobId'
      WHERE i.id = $1`,
    [file],
  );
  const row = rows[0];
  if (!row) throw new Error("The file names no blob of its tenant");
  const bytes = await buffer(files.readStream(row.storage_key));
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(row.content_hash);
  expect(bytes.toString().startsWith(BYTES)).toBe(true);
  return row.tenant_id;
}

async function pageTexts(itemId: string): Promise<string[]> {
  const { rows } = await adminPool.query<{ state: Buffer }>(
    `SELECT s.state FROM docs d JOIN doc_snapshots s ON s.doc_id = d.id WHERE d.item_id = $1
     UNION ALL
     SELECT u.update FROM docs d JOIN doc_updates u ON u.doc_id = d.id WHERE d.item_id = $1`,
    [itemId],
  );
  const doc = new Y.Doc();
  for (const row of rows) Y.applyUpdate(doc, row.state);
  return readPageBlocks(doc).map((block) => block.text.map((run) => run.insert).join(""));
}

/** The files of a tenant on disk, by name. */
async function filesOnDisk(tenantId: string): Promise<string[]> {
  try {
    const entries = await readdir(join(storageRoot, "files", tenantId), { recursive: true, withFileTypes: true });
    return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
}

async function expireLease(transferId: string): Promise<void> {
  await adminPool.query("UPDATE project_transfers SET lease_until = now() - interval '1 second' WHERE id = $1", [
    transferId,
  ]);
}

async function stateOf(root: string, transferId: string): Promise<string | undefined> {
  return (await transfersOf(adminPool, root)).find((transfer) => transfer.id === transferId)?.state;
}

/**
 * Runs the transfer on a process that stops after its transaction `stop`, then on a whole one until it is done.
 * Returns whether the process was stopped, so the caller knows when there was no transaction left to stop after.
 */
async function stoppedAndRepeated(root: string, transferId: string, stop: number): Promise<boolean> {
  await runTransfer(stoppingAfterCommit(pool, stop), transferId).catch(() => undefined);
  if ((await stateOf(root, transferId)) === "done") return false;
  await expireLease(transferId);
  await runTransferStrictly(pool, transferId);
  expect(await stateOf(root, transferId), `after transaction ${stop}`).toBe("done");
  return true;
}

describe("a transfer of files and pages that stops after every transaction", () => {
  it("has the bytes and the pages once, in both directions, and loses none", async () => {
    for (const direction of ["share", "return"] as const) {
      let stop = 1;
      for (let stopped = true; stopped; stop++) {
        const { root, file } = await newProject();
        let transfer = await startShare(pool, owner, root);
        const space = transfer.spaceTenantId;
        if (direction === "return") {
          await runTransferStrictly(pool, transfer.id);
          transfer = await endShare(pool, owner, root);
        }
        stopped = await stoppedAndRepeated(root, transfer.id, stop);

        const home = direction === "share" ? space : owner.tenantId;
        expect(await checkedFile(file), `${direction} after ${stop}`).toBe(home);
        expect(await pageTexts(root)).toEqual(["Sow in May"]);
        const names = await filesOnDisk(space);
        // Nothing half written stays, and the old side keeps no file of the project.
        if (direction === "share") expect(names.filter((name) => name.endsWith(".part"))).toEqual([]);
        const { rows } = await adminPool.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM project_transfer_blobs WHERE transfer_id = $1",
          [transfer.id],
        );
        expect(rows[0]?.n).toBe(0);
      }
      expect(stop).toBeGreaterThan(5);
    }
    // One transfer per transaction there is to stop after, so it grows with every part that joins a transfer.
  }, 180_000);
});

describe("a transfer that stops with half a file written", () => {
  it("copies it again and deletes the half", async () => {
    const { root, file } = await newProject();
    const transfer = await startShare(pool, owner, root);
    const storages = transferStorages();
    const halfway = {
      ...storages,
      files: Object.assign(new LocalFsBlobStorageWriter(join(storageRoot, "files")), {
        writeDurably: async (storageKey: string) => {
          await files.writeStream(`${storageKey}.part`, Readable.from([Buffer.from(BYTES.slice(0, 100))]));
          // What a run does that lost its lease: it writes and deletes nothing more.
          throw new TransferLeaseLostError();
        },
      }),
    };
    await runAsSystem("test", () =>
      handleProjectTransferTask(pool, { transferId: transfer.id }, TRANSFER_STEPS, () => halfway),
    );
    expect((await filesOnDisk(transfer.spaceTenantId)).filter((name) => name.endsWith(".part"))).toHaveLength(1);
    await expireLease(transfer.id);

    await runTransferStrictly(pool, transfer.id);

    expect(await checkedFile(file)).toBe(transfer.spaceTenantId);
    expect((await filesOnDisk(transfer.spaceTenantId)).filter((name) => name.endsWith(".part"))).toEqual([]);
  });
});

describe("two workers on one transfer of files and pages", () => {
  it("move it once", async () => {
    const { root, file } = await newProject();
    const transfer = await prepareShare(adminPool, pool, owner, root);

    await Promise.all([runTransfer(pool, transfer.id), runTransfer(pool, transfer.id)]);

    expect(await stateOf(root, transfer.id)).toBe("done");
    expect(await checkedFile(file)).toBe(transfer.spaceTenantId);
    expect(await filesOnDisk(transfer.spaceTenantId)).toHaveLength(1);
  });
});

describe("a disk without enough space", () => {
  it.each(["share", "return"] as const)("ends the %s with storage_full and changes nothing", async (direction) => {
    const { root } = await newProject();
    let transfer = await startShare(pool, owner, root);
    if (direction === "return") {
      await runTransferStrictly(pool, transfer.id);
      transfer = await endShare(pool, owner, root);
    }
    const source = direction === "share" ? owner.tenantId : transfer.spaceTenantId;
    const before = await snapshotTenant(adminPool, source);
    const storages = transferStorages();
    const full = {
      ...storages,
      files: Object.assign(new LocalFsBlobStorageWriter(join(storageRoot, "files")), {
        freeBytes: () => Promise.resolve(10),
      }),
    };

    await runAsSystem("test", () =>
      handleProjectTransferTask(pool, { transferId: transfer.id }, TRANSFER_STEPS, () => full),
    );

    expect((await transfersOf(adminPool, root)).at(-1)).toMatchObject({ state: "failed", error_code: "storage_full" });
    expect(await snapshotTenant(adminPool, source)).toEqual(before);
    const { failure } = await runAsSystem("test", () => readProjectSharing(pool, owner.userId, root));
    expect(failure).toMatchObject({ direction, reason: "storageFull", events: [] });
  });
});

/** What a person does to the pages of a project: each either is confirmed or rejects. */
const EDITS: [string, (client: PoolClient, root: string) => Promise<unknown>][] = [
  ["writes into a page", (client, root) => appendPageText(client, root, "harvest in August")],
  [
    "makes a subpage",
    (client, root) => createSubpageWithClient(client, { parent: { itemId: root }, title: "Beds" }, "user"),
  ],
];

async function arrived(root: string, edit: string, space: string): Promise<boolean> {
  if (edit === "writes into a page") return (await pageTexts(root)).includes("harvest in August");
  const { rows } = await adminPool.query(
    "SELECT 1 FROM items WHERE tenant_id = $1 AND lower(properties ->> 'parentItemId') = $2",
    [space, root],
  );
  return rows.length === 1;
}

describe("a person who edits while the project moves", () => {
  it.each(EDITS)("%s before the move: it is in the space", async (edit, write) => {
    const { root } = await newProject();
    const transfer = await prepareShare(adminPool, pool, owner, root);
    const held = await holdTransaction(own, pool, (client) => write(client, root));
    const move = runTransfer(pool, transfer.id);
    await sleep(300);
    held.release();
    await held.done;
    await move;
    // A move that did not get its lock in time comes again.
    if ((await stateOf(root, transfer.id)) !== "done") {
      await expireLease(transfer.id);
      await runTransferStrictly(pool, transfer.id);
    }

    expect(await arrived(root, edit, transfer.spaceTenantId)).toBe(true);
  });

  it.each(EDITS)("%s during the move: it is in the space or refused", async (edit, write) => {
    const { root } = await newProject();
    const transfer = await prepareShare(adminPool, pool, owner, root);
    let outcome: Promise<boolean> | undefined;
    const paused = beforeStatementsAfter(pool, "FOR UPDATE OF s", async (statement) => {
      if (statement !== "COMMIT" || outcome) return;
      outcome = own(() => withTransaction(pool, (client) => write(client, root))).then(
        () => true,
        () => false,
      );
      await sleep(300);
    });

    await runTransfer(paused, transfer.id);
    if ((await stateOf(root, transfer.id)) !== "done") {
      await expireLease(transfer.id);
      await runTransferStrictly(pool, transfer.id);
    }

    expect(outcome).toBeDefined();
    const confirmed = await outcome;
    expect(await arrived(root, edit, transfer.spaceTenantId)).toBe(confirmed);
  });
});

describe("pages changed since they were prepared", () => {
  it("are written by the move, and prepared again when there are more than fifty", async () => {
    const { root } = await newProject();
    const transfer = await startShare(pool, owner, root);
    const subpages: string[] = [];
    const write = () =>
      own(async () => {
        for (let index = 0; index < 51; index++) {
          const { pages } = await withTransaction(pool, (client) =>
            createSubpageWithClient(client, { parent: { itemId: root }, title: `${index}` }, "user"),
          );
          subpages.push(pages[0]!.pageItemId);
        }
        await writePageTextBlocks(pool, root, ["harvest in August"]);
      });
    const { share } = TRANSFER_STEPS;
    const steps: TransferSteps = {
      ...TRANSFER_STEPS,
      share: { ...share, prepare: [...share.prepare, { name: "writesAfterPreparation", run: write }] },
    };

    await runTransfer(pool, transfer.id, steps);
    expect(await stateOf(root, transfer.id)).toBe("preparing");
    await expireLease(transfer.id);
    await runTransferStrictly(pool, transfer.id);

    expect(await stateOf(root, transfer.id)).toBe("done");
    expect(await pageTexts(root)).toContain("harvest in August");
    const { rows } = await adminPool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM docs WHERE tenant_id = $1 AND item_id = ANY($2::uuid[])",
      [transfer.spaceTenantId, subpages],
    );
    expect(rows[0]?.n).toBe(51);
  });
});
