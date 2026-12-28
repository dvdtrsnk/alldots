import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBlob, tenantBlobStorageKey } from "../../blobs/blobsStore.js";
import { withTransaction } from "../../db/pool.js";
import { LocalFsBlobStorageWriter } from "../../mail/blobStorage.js";
import { activateMembership } from "../../tenancy/membershipsStore.js";
import { afterEachStatement, beforeStatementsAfter } from "../../testSupport/lostConnection.js";
import { writePageTextBlocks } from "../../testSupport/pageFixtures.js";
import { asEditor, endShare, spaceWorld } from "../../testSupport/projectReturnFixtures.js";
import {
  MOVE_MARK,
  newShareOwner,
  runTransferStrictly,
  startShare,
  transfersOf,
  type ShareOwner,
} from "../../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../../testSupport/testDb.js";

/**
 * Measures the move of a big project both ways. Run by hand, since it takes minutes and depends on the machine:
 * `ALLDOTS_SIZE_TEST=1 npx vitest run --config vitest.integration.config.ts <this file>` in `backend/`.
 */
const BY_HAND = process.env.ALLDOTS_SIZE_TEST === "1";

const ITEMS = 5_000;
const PAGES = 200;
const PAGE_BLOCKS = 100;
const MEGABYTE = 1_000_000;
const FILES = 50;
const FILE_BYTES = 5 * MEGABYTE;
const LONGEST_LOCKS_MS = 10_000;

interface Measured {
  prepareMs: number;
  /** From the first statement of the move's transaction to the answer of its commit. */
  moveMs: number;
  settleMs: number;
  statements: number;
  moveWalMb: number;
  longestWriteInProjectMs: number;
  longestWriteElsewhereMs: number;
  /** In the project, which refuses them while its space changes hands. */
  refusals: Record<string, number>;
  memoryBeforeMb: number;
  memoryPeakMb: number;
}

/** Runs `work` on eight items at a time. */
async function inParallel<T>(items: readonly T[], work: (item: T, index: number) => Promise<unknown>): Promise<void> {
  const queue = items.entries();
  const worker = async () => {
    for (const [index, item] of queue) await work(item, index);
  };
  await Promise.all(Array.from({ length: 8 }, worker));
}

interface Writes {
  longestMs: number;
  /** How often each error refused one. */
  refusals: Record<string, number>;
}

/** Repeats `write` until stopped, and returns the longest time one took and what refused others. */
function writing(write: () => Promise<unknown>): () => Promise<Writes> {
  let stopped = false;
  let longestMs = 0;
  const refusals: Record<string, number> = {};
  const loop = (async () => {
    while (!stopped) {
      const started = performance.now();
      await write().catch((error: unknown) => {
        const reason = String(error);
        refusals[reason] = (refusals[reason] ?? 0) + 1;
      });
      longestMs = Math.max(longestMs, performance.now() - started);
      await sleep(20);
    }
  })();
  return async () => {
    stopped = true;
    await loop;
    return { longestMs: Math.round(longestMs), refusals };
  };
}

const residentMb = (): number => Math.round(process.memoryUsage().rss / MEGABYTE);

describe.runIf(BY_HAND)("the size of a project", () => {
  let adminPool: Pool;
  let pool: Pool;
  let owner: ShareOwner;
  let storageRoot: string;

  beforeAll(async () => {
    storageRoot = await mkdtemp(join(tmpdir(), "alldots-transfer-size-"));
    process.env.FILES_STORAGE_DIR = join(storageRoot, "files");
    process.env.MAIL_ATTACHMENTS_DIR = join(storageRoot, "mail");
    adminPool = getTestPool();
    await resetDatabase(adminPool);
    pool = await createRuntimeRolePool(adminPool, "alldots_data", { max: 12 });
    owner = await newShareOwner(adminPool, pool);
  });

  afterAll(async () => {
    await pool?.end();
    await adminPool?.end();
    await rm(storageRoot, { recursive: true, force: true });
  });

  async function addFile(root: string): Promise<string> {
    const files = new LocalFsBlobStorageWriter(join(storageRoot, "files"));
    const blobId = await owner.world.run(() =>
      withTransaction(pool, async (client) => {
        const storageKey = await tenantBlobStorageKey(client, `files/${randomUUID()}-plan`);
        const written = await files.writeStream(storageKey, Readable.from([randomBytes(FILE_BYTES)]));
        return (await createBlob(client, { mimeType: "application/octet-stream", storageKey, ...written })).id;
      }),
    );
    return owner.world.newLinkedItem("files", "projects", root, { name: "plan", file: { blobId } });
  }

  /** Runs the transfer until it is done, with a writer in the project and one in the owner's other work beside it. */
  async function measure(
    transferId: string,
    root: string,
    inProject: () => Promise<unknown>,
    elsewhere: () => Promise<unknown>,
  ): Promise<Measured> {
    const walAt = async (): Promise<number> => {
      const { rows } = await adminPool.query<{ at: string }>("SELECT pg_current_wal_insert_lsn() - '0/0' AS at");
      return Number(rows[0]?.at);
    };
    // Of the attempt that committed: one that rolled back began anew.
    const move = { startedAt: 0, endedAt: 0, statements: 0, walBefore: 0, walAfter: 0, committing: false };
    const marked = beforeStatementsAfter(pool, MOVE_MARK, async (statement) => {
      if (move.statements++ === 0) {
        move.startedAt = performance.now();
        move.walBefore = await walAt();
      }
      if (statement === "ROLLBACK") move.statements = 0;
      if (statement === "COMMIT") move.committing = true;
    });
    const observed = afterEachStatement(marked, async (statement) => {
      if (statement !== "COMMIT" || !move.committing) return;
      move.committing = false;
      move.endedAt = performance.now();
      move.walAfter = await walAt();
    });
    const memoryBeforeMb = residentMb();
    let memoryPeakMb = memoryBeforeMb;
    const memory = setInterval(() => (memoryPeakMb = Math.max(memoryPeakMb, residentMb())), 50);
    const stopInProject = writing(inProject);
    const stopElsewhere = writing(elsewhere);
    const started = performance.now();
    const stateOf = async () =>
      (await transfersOf(adminPool, root)).find((transfer) => transfer.id === transferId)?.state;
    let ended: number;
    let project: Writes;
    let other: Writes;
    try {
      for (let state = await stateOf(); state !== "done"; state = await stateOf()) {
        if (state !== "preparing" && state !== "settling") throw new Error(`The transfer is ${state}`);
        await runTransferStrictly(observed, transferId);
      }
      ended = performance.now();
    } finally {
      clearInterval(memory);
      [project, other] = await Promise.all([stopInProject(), stopElsewhere()]);
    }
    expect(move.statements, "statements of the move").toBeGreaterThan(0);
    expect(other.refusals, "writes outside the project").toEqual({});
    return {
      prepareMs: Math.round(move.startedAt - started),
      moveMs: Math.round(move.endedAt - move.startedAt),
      settleMs: Math.round(ended - move.endedAt),
      statements: move.statements,
      moveWalMb: Math.round((move.walAfter - move.walBefore) / MEGABYTE),
      longestWriteInProjectMs: project.longestMs,
      longestWriteElsewhereMs: other.longestMs,
      refusals: project.refusals,
      memoryBeforeMb,
      memoryPeakMb,
    };
  }

  it("moves there and back without holding its locks for more than ten seconds", { timeout: 3_600_000 }, async () => {
    const { world } = owner;
    const root = await world.newProject({ name: "Garden" });
    const tasks: string[] = [];
    await inParallel(Array.from({ length: ITEMS - FILES }), async (_none, index) => {
      tasks.push(await world.newLinkedItem("tasks", "project", root, { name: `Bed ${index}` }));
    });
    await inParallel(tasks.slice(0, PAGES), async (task) => {
      const blocks = Array.from({ length: PAGE_BLOCKS }, () => randomBytes(MEGABYTE / PAGE_BLOCKS / 2).toString("hex"));
      await world.run(() => writePageTextBlocks(pool, task, blocks));
    });
    await inParallel(Array.from({ length: FILES }), () => addFile(root));
    const otherTask = await world.run(() =>
      world.cp.createItem({ databaseId: world.databaseId("tasks"), properties: { name: "Elsewhere" } }),
    );
    await adminPool.query("VACUUM ANALYZE");

    const rename = (itemId: string) =>
      world.run(() =>
        world.cp.updateItem({ databaseId: world.databaseId("tasks"), itemId, propertiesPatch: { name: randomUUID() } }),
      );
    const share = await startShare(pool, owner, root);
    const there = await measure(
      share.id,
      root,
      () => rename(tasks[0] ?? ""),
      () => rename(otherTask.id),
    );

    const shared = { spaceId: share.spaceTenantId, editor: await newShareOwner(adminPool, pool) };
    await runInTenant(shared.spaceId, () =>
      withTransaction(pool, (client) => activateMembership(client, shared.spaceId, shared.editor.userId, "editor")),
    );
    const space = await spaceWorld(pool, shared);
    const end = await endShare(pool, owner, root);
    const back = await measure(
      end.id,
      root,
      () =>
        asEditor(shared, () =>
          space.cp.updateItem({
            databaseId: space.databaseId("tasks"),
            itemId: tasks[0] ?? "",
            propertiesPatch: { name: randomUUID() },
          }),
        ),
      () => rename(otherTask.id),
    );
    // The numbers are what the run is for.
    process.stdout.write(`${JSON.stringify({ there, back }, null, 2)}\n`);
    expect(there.moveMs).toBeLessThan(LONGEST_LOCKS_MS);
    expect(back.moveMs).toBeLessThan(LONGEST_LOCKS_MS);
  });
});
