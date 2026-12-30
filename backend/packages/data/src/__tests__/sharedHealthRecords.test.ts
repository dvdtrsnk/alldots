import { moveItemToProject } from "../projectTransfer/moveItemToProject.js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { deleteBlocks, getBlocksMap, readPageBlocks } from "@alldots/block-model";
import { CORE_TASK_NAMES, registerTask, runOnce } from "@alldots/queue";
import { runAsSystem, runInSpace, runInTenant, runMemberlessContentWork } from "@alldots/shared";
import { escapeIdentifier, type Pool, type PoolClient } from "pg";
import * as Y from "yjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  assertAgentDatabaseAccess,
  assertReaderDatabaseAccess,
  type DatabaseReader,
} from "../agentGrants/agentDatabaseAccess.js";
import { setAgentDatabaseGrant } from "../agentGrants/agentDatabaseGrantsAdminStore.js";
import { sensitiveSourceDatabaseIds } from "../agentGrants/inheritedSensitivity.js";
import { createBlob, tenantBlobStorageKey } from "../blobs/blobsStore.js";
import { ingestUploadedBlob, ingestUploadedFileWithTransaction } from "../blobs/fileUploadStore.js";
import { insertValueLink } from "../chokePoint/valueLinksStore.js";
import { LocalFsBlobStorageWriter } from "../mail/blobStorage.js";
import { withTransaction } from "../db/pool.js";
import { NotFoundError } from "../errors.js";
import { mutateDoc } from "../docs/docPersistence.js";
import { getOrCreateDoc } from "../docs/docsStore.js";
import { getItemById } from "../chokePoint/itemsStore.js";
import { expandItemRelations } from "../chokePoint/relationExpansion.js";
import type { CollectionMetadataResolver } from "../manifest/collectionMetadata.js";
import { readSyncChangesSince } from "../sync/syncChangeLog.js";
import { handleItemSearchPageTextTask } from "../search/pageTextJob.js";
import { createSubpageWithClient } from "../docs/pageOperations.js";
import { removePointerEdge, writePointerEdge } from "../projectTransfer/pointerEdges.js";
import { listOwnSharedCopies } from "../projects/sharedProjectViews.js";
import {
  eraseRecordsOfMember,
  handleEraseSharedHealthOfAccountTask,
} from "../projectTransfer/sharedHealthRecords/lifecycle.js";
import { followHealthRecord } from "../projectTransfer/sharedHealthRecords/follow.js";
import { handleDeleteSharedHealthBytesTask } from "../projectTransfer/sharedHealthRecords/bytesJob.js";
import { bringIntoSharedProject, handleSyncSharedCopyTask } from "../projectTransfer/syncSharedCopy.js";
import { writePageTextBlocks } from "../testSupport/pageFixtures.js";
import { readZip } from "../testSupport/readZip.js";
import {
  asEditor,
  endShare,
  shareWithEditor,
  spaceWorld,
  type SharedProject,
  type SpaceWorld,
} from "../testSupport/projectReturnFixtures.js";
import {
  clearQueue,
  letLeaseRunOut,
  newShareOwner,
  prepareShare,
  runTransfer,
  queuedJobs,
  runTransferStrictly,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { createCreateTranscriptionRouteHandler } from "../transcription/transcriptionRouteHandlers.js";
import { setTestTenantStatus } from "../testSupport/tenantFixtures.js";
import { logger } from "../tenancy/logger.js";
import { handleTenantPurgeTask, replayTenantDeletions } from "../tenancy/tenantPurgeJob.js";
import { failingStatement, runningAfterCommit, stoppingAfterCommit } from "../testSupport/lostConnection.js";
import { shareProjectHealthRecords, removeOwnRecordLink } from "../projectTransfer/sharedHealthRecords/lifecycle.js";
import {
  TRANSFER_STEPS,
  type TransferRun,
  type TransferStep,
  type TransferSteps,
} from "../projectTransfer/transferSteps.js";
import { addShownProjects, lockShownRows } from "../projectTransfer/sharedHealthRecords/store.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { deleteAccountAsAdmin } from "../tenancy/deleteAccount.js";
import { activateMembership, endMembership } from "../tenancy/membershipsStore.js";
import { handleTenantExportTask } from "../tenancy/tenantExportJob.js";
import { requestTenantExport } from "../tenancy/tenantExportsStore.js";

/** Every logger the process made, by name, so a test can watch the queue's, which its package keeps to itself. */
const loggers = vi.hoisted(() => new Map<string, { error: (...args: unknown[]) => void }>());
vi.mock("@alldots/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@alldots/shared")>();
  return {
    ...actual,
    createLogger(name: string) {
      const made = actual.createLogger(name);
      loggers.set(name, made);
      return made;
    },
  };
});

const PLANTED = {
  otherRecord: "PLANTED second record",
  otherProject: "PLANTED other project",
  outsideTask: "PLANTED outside task",
  taskOnlyRecord: "PLANTED task only record",
  erasedBefore: "PLANTED erased before the sharing",
} as const;

let adminPool: Pool;
let pool: Pool;
let storageRoot: string;
let files: LocalFsBlobStorageWriter;

beforeAll(async () => {
  storageRoot = await mkdtemp(join(tmpdir(), "alldots-shared-health-"));
  process.env.FILES_STORAGE_DIR = join(storageRoot, "files");
  process.env.MAIL_ATTACHMENTS_DIR = join(storageRoot, "mail");
  files = new LocalFsBlobStorageWriter(process.env.FILES_STORAGE_DIR);
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
  await rm(storageRoot, { recursive: true, force: true });
});

interface Scene {
  owner: ShareOwner;
  shared: SharedProject;
  space: SpaceWorld;
  root: string;
  sub: string;
  record: string;
  file: string;
  subpage: string;
  task: string;
  copy: string;
  other: string;
  /** A record the notes link to and the sharing does not take. */
  linked: string;
}

const HEALTH_JOBS = new Map<string, (pool: Pool, payload: unknown) => Promise<void>>([
  [CORE_TASK_NAMES.SYNC_SHARED_COPY, handleSyncSharedCopyTask],
  [CORE_TASK_NAMES.DELETE_SHARED_HEALTH_BYTES, handleDeleteSharedHealthBytesTask],
  [CORE_TASK_NAMES.ERASE_SHARED_HEALTH_OF_ACCOUNT, handleEraseSharedHealthOfAccountTask],
  [CORE_TASK_NAMES.ITEM_SEARCH_PAGE_TEXT, handleItemSearchPageTextTask],
]);

/** Runs the jobs that follow originals, erase copies and delete bytes, as the worker does, until none is left. */
async function drain(): Promise<void> {
  for (;;) {
    const jobs = (await queuedJobs(adminPool)).filter((job) => HEALTH_JOBS.has(job.task));
    await clearQueue(adminPool);
    if (jobs.length === 0) return;
    for (const job of jobs) {
      const tenantId = job.tenantId;
      if (tenantId === null) throw new Error("A job of a copy has a tenant");
      const handler = HEALTH_JOBS.get(job.task)!;
      await runMemberlessContentWork(() => runInTenant(tenantId, () => handler(pool, job.payload)));
    }
  }
}

async function newBlob(owner: ShareOwner, text: string): Promise<string> {
  return owner.world.run(() =>
    withTransaction(pool, async (client) => {
      const storageKey = await tenantBlobStorageKey(client, `files/${randomUUID()}-note`);
      const written = await files.writeStream(storageKey, Readable.from([Buffer.from(text)]));
      return (await createBlob(client, { mimeType: "text/plain", storageKey, ...written })).id;
    }),
  );
}

async function item(owner: ShareOwner, moduleId: string, properties: Record<string, unknown>): Promise<string> {
  const databaseId = owner.world.databaseId(moduleId);
  return (await owner.world.run(() => owner.world.cp.createItem({ databaseId, properties }))).id;
}

async function eraseSentence(owner: ShareOwner, itemId: string, sentence: string): Promise<void> {
  await owner.world.run(async () => {
    const doc = await withTransaction(pool, (client) => getOrCreateDoc(client, itemId, "page"));
    await mutateDoc(pool, doc.id, "user", (ydoc) => {
      const found = readPageBlocks(ydoc).filter((block) => block.text.map((run) => run.insert).join("") === sentence);
      deleteBlocks(
        ydoc,
        found.flatMap((block) => (block.id === null ? [] : [block.id])),
      );
    });
  });
}

/** A block whose words link to the item. */
async function writeItemLink(pageItemId: string, words: string, targetId: string): Promise<void> {
  await writePageTextBlocks(pool, pageItemId, [words]);
  const doc = await withTransaction(pool, (client) => getOrCreateDoc(client, pageItemId, "page"));
  await mutateDoc(pool, doc.id, "user", (ydoc) => {
    for (const block of getBlocksMap(ydoc).values()) {
      const text = block instanceof Y.Map ? block.get("text") : null;
      if (text instanceof Y.Text && text.toJSON() === words) {
        text.format(0, words.length, { link: { href: `alldots://items/${targetId}` } });
      }
    }
  });
}

async function newScene(beforeSharing?: (owner: ShareOwner, root: string) => Promise<void>): Promise<Scene> {
  const owner = await newShareOwner(adminPool, pool);
  const root = await owner.world.newProject({ name: "Recovery" });
  const sub = await owner.world.newProject({ name: "Physio" });
  await owner.world.setParent(sub, root);
  const other = await owner.world.newProject({ name: PLANTED.otherProject });

  const record = await item(owner, "healthRecords", { name: "Knee surgery" });
  await owner.world.link("healthRecords", "projects", record, root);
  await owner.world.link("healthRecords", "projects", record, other);
  const file = await item(owner, "files", { name: "report.txt", file: { blobId: await newBlob(owner, "MRI") } });
  await owner.world.link("healthRecords", "files", record, file);
  const task = await item(owner, "tasks", { name: "Exercise" });
  await owner.world.link("tasks", "project", task, root);
  await owner.world.link("tasks", "healthRecords", task, record);
  const outside = await item(owner, "tasks", { name: PLANTED.outsideTask });
  await owner.world.link("tasks", "healthRecords", outside, record);

  const linked = await item(owner, "healthRecords", { name: PLANTED.otherRecord });
  const taskOnly = await item(owner, "healthRecords", { name: PLANTED.taskOnlyRecord });
  await owner.world.link("tasks", "healthRecords", task, taskOnly);

  const subpage = await owner.world.run(async () => {
    await writePageTextBlocks(pool, record, ["Keep the leg up", PLANTED.erasedBefore]);
    await writeItemLink(record, "See the other", linked);
    const { pages } = await withTransaction(pool, (client) =>
      createSubpageWithClient(client, { parent: { itemId: record }, title: "Doctor" }, "user"),
    );
    const id = pages[0]!.pageItemId;
    await writePageTextBlocks(pool, id, ["Call on Monday"]);
    return id;
  });
  await eraseSentence(owner, record, PLANTED.erasedBefore);

  await beforeSharing?.(owner, root);
  await clearQueue(adminPool);
  const shared = await shareWithEditor(adminPool, pool, owner, root);
  await drain();
  const { rows } = await adminPool.query<{ copy_id: string }>(
    "SELECT copy_id FROM project_transfer_copies WHERE tenant_id = $1 AND kind = 'healthRecord' AND original_id = $2",
    [owner.tenantId, record],
  );
  const copy = rows[0]?.copy_id;
  if (copy === undefined) throw new Error("The record has no copy");
  const space = await spaceWorld(pool, shared);
  return { owner, shared, space, root, sub, record, file, subpage, task, copy, other, linked };
}

/** Every row of every table of the tenant, binary columns read as text. */
async function everythingOf(tenantId: string): Promise<string> {
  const { rows: tables } = await adminPool.query<{ name: string }>(
    `SELECT table_name AS name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'tenant_id'`,
  );
  const found: string[] = [];
  for (const { name } of tables) {
    const { rows } = await adminPool.query<Record<string, unknown>>(
      // `name` is a table name read from the catalog.
      `SELECT * FROM ${escapeIdentifier(name)} WHERE tenant_id = $1`,
      [tenantId],
    );
    for (const row of rows) {
      for (const value of Object.values(row)) {
        found.push(Buffer.isBuffer(value) ? value.toString("utf8") : JSON.stringify(value));
      }
    }
  }
  return found.join("\n");
}

async function idsIn(tenantId: string, ids: readonly string[]): Promise<number> {
  const { rows } = await adminPool.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM items WHERE tenant_id = $1 AND id = ANY($2::uuid[])",
    [tenantId, ids],
  );
  return rows[0]!.n;
}

/** The items a copy of the record is made of. */
async function copyItems(scene: Scene): Promise<string[]> {
  const { rows } = await adminPool.query<{ item_id: string }>(
    "SELECT item_id FROM shared_health_record_items WHERE tenant_id = $1 ORDER BY item_id",
    [scene.shared.spaceId],
  );
  return [scene.copy, ...rows.map((row) => row.item_id)];
}

async function copiedFile(scene: Scene): Promise<string> {
  const { rows } = await adminPool.query<{ item_id: string }>(
    "SELECT item_id FROM shared_health_record_items WHERE tenant_id = $1 AND storage_key IS NOT NULL",
    [scene.shared.spaceId],
  );
  return rows[0]!.item_id;
}

/** Every file left under the space's part of the storage root. */
async function spaceBytes(scene: Scene): Promise<string[]> {
  const entries = await readdir(join(storageRoot, "files", scene.shared.spaceId), {
    recursive: true,
    withFileTypes: true,
  });
  return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
}

async function expectNoCopy(scene: Scene, made: readonly string[]): Promise<void> {
  expect(await idsIn(scene.shared.spaceId, made)).toBe(0);
  const { rows } = await adminPool.query<{ docs: number; blobs: number; search: number }>(
    `SELECT (SELECT count(*)::int FROM docs WHERE tenant_id = $1 AND item_id = ANY($2::uuid[])) AS docs,
            (SELECT count(*)::int FROM blobs WHERE tenant_id = $1) AS blobs,
            (SELECT count(*)::int FROM item_search_index WHERE tenant_id = $1 AND item_id = ANY($2::uuid[])) AS search`,
    [scene.shared.spaceId, made],
  );
  expect(rows[0]).toEqual({ docs: 0, blobs: 0, search: 0 });
  expect(await spaceBytes(scene)).toEqual([]);
  // The original stays whole.
  expect(await idsIn(scene.owner.tenantId, [scene.record, scene.file, scene.subpage])).toBe(3);
}

const update = (owner: ShareOwner, moduleId: string, itemId: string, patch: Record<string, unknown>) =>
  owner.world.run(() =>
    owner.world.cp.updateItem({ databaseId: owner.world.databaseId(moduleId), itemId, propertiesPatch: patch }),
  );

describe("a health record of a project that is shared", () => {
  let scene: Scene;
  beforeAll(async () => {
    scene = await newScene();
  });

  it("is there whole, with its file, notes, subpage and task, and nothing else of the person", async () => {
    const held = await everythingOf(scene.shared.spaceId);
    for (const text of ["Knee surgery", "report.txt", "Keep the leg up", "Call on Monday", "Exercise"]) {
      expect(held).toContain(text);
    }
    for (const text of Object.values(PLANTED)) expect(held).not.toContain(text);
    // The words of the link stay, and where it led does not.
    expect(held).toContain("See the other");
    expect(held).not.toContain(scene.linked);
    expect(await spaceBytes(scene)).toHaveLength(1);
    const seen = await asEditor(scene.shared, () =>
      scene.space.cp.getItem(scene.space.databaseId("healthRecords"), scene.copy),
    );
    expect(seen?.sharedRecord).toMatchObject({ userId: scene.owner.userId, mine: false, canRemove: true });
  });

  it("follows the original to what it is now", async () => {
    await update(scene.owner, "healthRecords", scene.record, { name: "Knee surgery, healed" });
    await eraseSentence(scene.owner, scene.record, "Keep the leg up");
    await drain();
    const held = await everythingOf(scene.shared.spaceId);
    expect(held).toContain("Knee surgery, healed");
    expect(held).not.toContain("Keep the leg up");
    expect(await idsIn(scene.shared.spaceId, await copyItems(scene))).toBe(3);
  });

  it.each([
    [
      "a changed value",
      (s: Scene) =>
        s.space.cp.updateItem({
          databaseId: s.space.databaseId("healthRecords"),
          itemId: s.copy,
          propertiesPatch: { name: "x" },
        }),
    ],
    [
      "the values it already has",
      async (s: Scene) => {
        const databaseId = s.space.databaseId("healthRecords");
        const copy = await s.space.cp.getItem(databaseId, s.copy);
        return s.space.cp.updateItem({ databaseId, itemId: s.copy, propertiesPatch: { name: copy!.properties.name } });
      },
    ],
    ["the trash", (s: Scene) => s.space.cp.softDeleteItem(s.space.databaseId("healthRecords"), s.copy)],
    [
      "a record created there",
      (s: Scene) =>
        s.space.cp.createItem({ databaseId: s.space.databaseId("healthRecords"), properties: { name: "x" } }),
    ],
    ["a write of its page", (s: Scene) => writePageTextBlocks(pool, s.copy, ["x"])],
  ] as [string, (s: Scene) => Promise<unknown>][])("refuses %s to an editor", async (_what, write) => {
    const before = await everythingOf(scene.shared.spaceId);
    await expect(asEditor(scene.shared, () => write(scene))).rejects.toMatchObject({ code: "health_record_locked" });
    expect(await everythingOf(scene.shared.spaceId)).toBe(before);
  });

  it("cannot be opened to an agent by a grant", async () => {
    await expect(
      asEditor(scene.shared, () =>
        withTransaction(pool, (client) =>
          setAgentDatabaseGrant(client, {
            projectItemId: scene.root,
            databaseId: scene.space.databaseId("healthRecords"),
            access: "read",
          }),
        ),
      ),
    ).rejects.toMatchObject({ code: "sensitive_database_shared" });
  });
});

/** How many links of the person's own lead from the record to the project of the space. */
async function projectLinks(owner: ShareOwner, recordId: string, projectId: string): Promise<number> {
  const { rows } = await adminPool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM personal_space_links
      WHERE tenant_id = $1 AND relation_key = 'projects' AND item_a = $2 AND item_b = $3`,
    [owner.tenantId, recordId, projectId],
  );
  return rows[0]!.n;
}

describe("no copy stays", () => {
  const user = (scene: Scene) => ({ userId: scene.owner.userId, personalTenantId: scene.owner.tenantId });

  it.each([
    [
      "the person takes the link off the project",
      async (s: Scene) => {
        const place = { tenantId: s.owner.tenantId, member: null };
        await removePointerEdge(pool, user(s), {
          subjectId: s.record,
          subject: place,
          targetId: s.root,
          target: { tenantId: s.shared.spaceId, member: { userId: s.owner.userId, role: "owner" } },
          propertyKey: "projects",
        });
      },
    ],
    [
      "an editor takes it off the project",
      async (s: Scene) => {
        await asEditor(s.shared, async () => {
          const property = await s.space.cp.getPropertyByKey(s.space.databaseId("healthRecords"), "projects");
          await s.space.cp.deleteRelation({
            relationPropertyId: property!.id,
            callerItemId: s.copy,
            targetItemId: s.root,
          });
        });
      },
    ],
    [
      "the original goes to the trash",
      async (s: Scene) => {
        await s.owner.world.run(() =>
          s.owner.world.cp.softDeleteItem(s.owner.world.databaseId("healthRecords"), s.record),
        );
      },
    ],
    [
      "the person leaves",
      async (s: Scene) => {
        await runInTenant(s.shared.spaceId, () =>
          withTransaction(pool, (client) => endMembership(client, s.shared.spaceId, s.owner.userId, "left")),
        );
      },
    ],
  ] as [string, (s: Scene) => Promise<void>][])("when %s", async (what, end) => {
    const scene = await newScene();
    const made = await copyItems(scene);
    expect(made).toHaveLength(3);
    await end(scene);
    await drain();
    await expectNoCopy(scene, made);
    // The person's link to the project goes with it, but for a record in the trash, which comes back shown.
    expect(await projectLinks(scene.owner, scene.record, scene.root)).toBe(
      what === "the original goes to the trash" ? 1 : 0,
    );
  });

  it("when the sharing ends, and the owner has the record once with the task a member linked", async () => {
    const scene = await newScene();
    const made = await copyItems(scene);
    const file = await copiedFile(scene);
    const { task } = await asEditor(scene.shared, async () => {
      const tasks = scene.space.databaseId("tasks");
      const task = await scene.space.cp.createItem({ databaseId: tasks, properties: { name: "Member task" } });
      const property = await scene.space.cp.getPropertyByKey(tasks, "healthRecords");
      await scene.space.cp.createRelation({
        relationPropertyId: property!.id,
        callerItemId: task.id,
        targetItemId: scene.copy,
      });
      return { task: task.id };
    });
    const { editor } = scene.shared;
    const own = await item(editor, "healthRecords", { name: "Editor allergy" });
    await bringIntoSharedProject(pool, editor.tenantId, {
      userId: editor.userId,
      projectId: scene.root,
      itemId: own,
      dryRun: false,
    });
    await drain();
    const transfer = await endShare(pool, scene.owner, scene.root);
    await runTransferStrictly(pool, transfer.id);
    // The job of another member's rows waits until the space that was returned is purged.
    await handleTenantPurgeTask(pool, {
      files: process.env.FILES_STORAGE_DIR!,
      mailAttachments: process.env.MAIL_ATTACHMENTS_DIR!,
    });
    await drain();
    expect(await idsIn(scene.owner.tenantId, made)).toBe(0);
    const left = await adminPool.query(
      "SELECT 1 FROM project_transfer_copies WHERE tenant_id = $1 AND kind = 'healthRecord'",
      [editor.tenantId],
    );
    expect(left.rows).toEqual([]);
    expect(await projectLinks(editor, own, scene.root)).toBe(0);
    const { rows } = await adminPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM item_relations
        WHERE tenant_id = $1 AND (item_a, item_b) IN (($2, $3), ($3, $2))`,
      [scene.owner.tenantId, task, scene.record],
    );
    expect(rows[0]!.n).toBe(1);
    // A device that still names a copy is led to the original.
    const moved = await adminPool.query<{ old_id: string; kind: string; new_id: string }>(
      "SELECT old_id, kind, new_id FROM moved_ids WHERE tenant_id = $1 AND old_id = ANY($2::text[])",
      [scene.owner.tenantId, made],
    );
    expect(Object.fromEntries(moved.rows.map((row) => [row.old_id, [row.kind, row.new_id]]))).toMatchObject({
      [scene.copy]: ["item", scene.record],
      [file]: ["file", scene.file],
    });
    expect(moved.rows).toHaveLength(made.length);
  });

  it("when its only member deletes their account, and the purge of the space finishes", async () => {
    const scene = await newScene();
    await runInTenant(scene.shared.spaceId, () =>
      withTransaction(pool, (client) =>
        endMembership(client, scene.shared.spaceId, scene.shared.editor.userId, "left"),
      ),
    );
    await clearQueue(adminPool);
    await runAsSystem("test account erasure", () =>
      deleteAccountAsAdmin(pool, { actorUserId: scene.shared.editor.userId, targetUserId: scene.owner.userId }),
    );
    // The space first, whose members' rows hold back the purge of the account.
    for (let run = 0; run < 2; run += 1) {
      await handleTenantPurgeTask(pool, {
        files: process.env.FILES_STORAGE_DIR!,
        mailAttachments: process.env.MAIL_ATTACHMENTS_DIR!,
      });
    }
    const { rows } = await adminPool.query("SELECT 1 FROM tenants WHERE id = ANY($1::uuid[])", [
      [scene.shared.spaceId, scene.owner.tenantId],
    ]);
    expect(rows).toEqual([]);
    await expect(spaceBytes(scene)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("when the job of an earlier removal gave up, with the purge of the space that follows", async () => {
    const scene = await newScene();
    await takeOffProject(scene, scene.root);
    // The job of the bytes is gone from the queue, as after its last attempt.
    await clearQueue(adminPool);
    expect(await spaceBytes(scene)).toHaveLength(1);
    await runInTenant(scene.shared.spaceId, () =>
      withTransaction(pool, (client) =>
        endMembership(client, scene.shared.spaceId, scene.shared.editor.userId, "left"),
      ),
    );
    await runAsSystem("test account erasure", () =>
      deleteAccountAsAdmin(pool, { actorUserId: scene.shared.editor.userId, targetUserId: scene.owner.userId }),
    );
    for (let run = 0; run < 2; run += 1) {
      await handleTenantPurgeTask(pool, {
        files: process.env.FILES_STORAGE_DIR!,
        mailAttachments: process.env.MAIL_ATTACHMENTS_DIR!,
      });
    }
    await expect(spaceBytes(scene)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("shows the record again after its restore", async () => {
    const scene = await newScene();
    const database = scene.owner.world.databaseId("healthRecords");
    await scene.owner.world.run(() => scene.owner.world.cp.softDeleteItem(database, scene.record));
    await drain();
    await scene.owner.world.run(() => scene.owner.world.cp.restoreItem(database, scene.record));
    await drain();
    expect(await idsIn(scene.shared.spaceId, [scene.copy])).toBe(1);
    expect(await everythingOf(scene.shared.spaceId)).toContain("Call on Monday");
  });
});

describe("where a record is shown", () => {
  const projectsOf = async (scene: Scene) => {
    const { rows } = await adminPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM item_relations e
         JOIN relation_definitions d ON d.id = e.relation_definition_id
         JOIN properties p ON p.id IN (d.property_id_a, d.property_id_b) AND p.key = 'projects'
         JOIN databases db ON db.id = p.database_id AND db.owner_module_id = 'healthRecords'
        WHERE e.tenant_id = $1 AND (e.item_a = $2 OR e.item_b = $2)`,
      [scene.shared.spaceId, scene.copy],
    );
    return rows[0]!.n;
  };
  const bring = (scene: Scene, projectId: string) =>
    bringIntoSharedProject(pool, scene.owner.tenantId, {
      userId: scene.owner.userId,
      projectId,
      itemId: scene.record,
      dryRun: false,
    });

  it("is there once at a project and a subproject, and goes with the second", async () => {
    const scene = await newScene();
    const made = await copyItems(scene);
    await bring(scene, scene.sub);
    await drain();
    expect(await projectsOf(scene)).toBe(2);
    expect(await copyItems(scene)).toEqual(made);

    await asEditor(scene.shared, async () => {
      const property = await scene.space.cp.getPropertyByKey(scene.space.databaseId("healthRecords"), "projects");
      await scene.space.cp.deleteRelation({
        relationPropertyId: property!.id,
        callerItemId: scene.copy,
        targetItemId: scene.root,
      });
    });
    await drain();
    expect(await projectsOf(scene)).toBe(1);

    const projects = scene.space.databaseId("projects");
    await asEditor(scene.shared, () => scene.space.cp.softDeleteItem(projects, scene.sub));
    await drain();
    await expectNoCopy(scene, made);

    await asEditor(scene.shared, () => scene.space.cp.restoreItem(projects, scene.sub));
    await drain();
    expect(await idsIn(scene.shared.spaceId, [scene.copy])).toBe(1);
  });

  it("shows nothing for a link that was not asked for", async () => {
    const scene = await newScene();
    const other = await item(scene.owner, "healthRecords", { name: "Only for me" });
    const place = { tenantId: scene.owner.tenantId, member: null };
    await writePointerEdge(
      pool,
      { userId: scene.owner.userId, personalTenantId: scene.owner.tenantId },
      {
        subjectId: other,
        subject: place,
        targetId: scene.root,
        target: { tenantId: scene.shared.spaceId, member: { userId: scene.owner.userId, role: "owner" } },
        propertyKey: "projects",
      },
      {},
    );
    await update(scene.owner, "healthRecords", other, { name: "Only for me, changed" });
    const database = scene.owner.world.databaseId("healthRecords");
    await scene.owner.world.run(() => scene.owner.world.cp.softDeleteItem(database, other));
    await scene.owner.world.run(() => scene.owner.world.cp.restoreItem(database, other));
    await drain();
    expect(await everythingOf(scene.shared.spaceId)).not.toContain("Only for me");
  });

  it("is not transcribed on request", async () => {
    const scene = await newScene();
    const { rows } = await adminPool.query<{ item_id: string }>(
      "SELECT item_id FROM shared_health_record_items WHERE tenant_id = $1 AND storage_key IS NOT NULL",
      [scene.shared.spaceId],
    );
    const handler = createCreateTranscriptionRouteHandler(pool);
    await expect(
      asEditor(scene.shared, () => handler({ params: {}, body: { fileItemId: rows[0]!.item_id } })),
    ).rejects.toMatchObject({ code: "health_record_locked" });
  });
});

describe("a member brings a record of their own", () => {
  let scene: Scene;
  let own: string;
  beforeAll(async () => {
    scene = await newScene();
    own = await item(scene.shared.editor, "healthRecords", { name: "Editor allergy" });
  });

  const bring = (userId: string, personalTenantId: string, itemId: string, dryRun: boolean) =>
    bringIntoSharedProject(pool, personalTenantId, { userId, projectId: scene.root, itemId, dryRun });

  it("sees what would cross before anything does, then gets the copy, and loses it with the membership", async () => {
    const { userId, tenantId } = scene.shared.editor;
    expect(await bring(userId, tenantId, own, true)).toEqual({ preview: { hasNotes: false, companies: 0, files: 0 } });
    expect(await everythingOf(scene.shared.spaceId)).not.toContain("Editor allergy");

    await expect(bring(userId, tenantId, scene.record, false)).rejects.toMatchObject({ status: 404 });
    await bring(userId, tenantId, own, false);
    expect(await everythingOf(scene.shared.spaceId)).toContain("Editor allergy");

    await runInSpace(scene.shared.spaceId, { userId: scene.owner.userId, role: "owner" }, () =>
      withTransaction(pool, (client) => endMembership(client, scene.shared.spaceId, userId, "removed")),
    );
    await drain();
    expect(await everythingOf(scene.shared.spaceId)).not.toContain("Editor allergy");

    await runInTenant(scene.shared.spaceId, () =>
      withTransaction(pool, (client) => activateMembership(client, scene.shared.spaceId, userId, "editor")),
    );
    await update(scene.shared.editor, "healthRecords", own, { name: "Editor allergy, again" });
    await drain();
    expect(await everythingOf(scene.shared.spaceId)).not.toContain("Editor allergy");
  });

  it.each([false, true])("is refused to a viewer, dry run %s", async (dryRun) => {
    const viewer = await newShareOwner(adminPool, pool);
    await runInTenant(scene.shared.spaceId, () =>
      withTransaction(pool, (client) => activateMembership(client, scene.shared.spaceId, viewer.userId, "viewer")),
    );
    const record = await item(viewer, "healthRecords", { name: "Viewer record" });
    await expect(bring(viewer.userId, viewer.tenantId, record, dryRun)).rejects.toMatchObject({
      code: "space_read_only",
    });
  });

  it.each([
    ["the sync", "the leave"],
    ["the leave", "the sync"],
  ])("leaves no copy when %s and %s run at once", async (first) => {
    const { userId, tenantId } = scene.shared.editor;
    await runInTenant(scene.shared.spaceId, () =>
      withTransaction(pool, (client) => activateMembership(client, scene.shared.spaceId, userId, "editor")),
    );
    const record = await item(scene.shared.editor, "healthRecords", { name: `Raced ${randomUUID()}` });
    await bring(userId, tenantId, record, false);
    await update(scene.shared.editor, "healthRecords", record, { name: "Raced record" });
    await clearQueue(adminPool);
    const sync = () =>
      runMemberlessContentWork(() =>
        runInTenant(tenantId, () =>
          handleSyncSharedCopyTask(pool, { spaceId: scene.shared.spaceId, originalId: record }),
        ),
      );
    const leave = () =>
      runInTenant(scene.shared.spaceId, () =>
        withTransaction(pool, (client) => endMembership(client, scene.shared.spaceId, userId, "left")),
      );
    const [one, two] = first === "the sync" ? [sync, leave] : [leave, sync];
    await Promise.all([one(), two()]);
    await drain();
    expect(await everythingOf(scene.shared.spaceId)).not.toContain("Raced record");
  });
});

describe("who else gets a copy", () => {
  it.each([
    ["the person whose record it is", (s: Scene) => s.owner.userId, true],
    ["another member", (s: Scene) => s.shared.editor.userId, false],
  ])("puts it into the space export asked for by %s", async (_who, requester, included) => {
    const scene = await newScene();
    const userId = requester(scene);
    const option = await scene.owner.world.run(async () => {
      const { cp } = scene.owner.world;
      const property = await cp.getPropertyByKey(scene.owner.world.databaseId("healthRecords"), "tags");
      return cp.addPropertyOption(property!.id, { label: "PLANTED diagnosis" });
    });
    await update(scene.owner, "healthRecords", scene.record, { tags: [option.key] });
    await drain();
    const exportId = await runInSpace(scene.shared.spaceId, { userId, role: "owner" }, async () => {
      const requested = await withTransaction(pool, (client) => requestTenantExport(client, userId));
      return requested.export.id;
    });
    const storages = { files, mailAttachments: new LocalFsBlobStorageWriter(join(storageRoot, "mail")) };
    await runInTenant(scene.shared.spaceId, () => handleTenantExportTask(pool, storages, { exportId }, {}));

    const entries = readZip(
      readFileSync(join(storageRoot, "files", scene.shared.spaceId, "exports", `${exportId}.zip`)),
    );
    const held = [...entries.values()].map((entry) => entry.toString("utf8")).join("\n");
    expect(held).toContain("Exercise");
    for (const text of ["Knee surgery", "report.txt", "MRI", "Doctor", "PLANTED diagnosis"]) {
      expect([text, held.includes(text)]).toEqual([text, included]);
    }
    // The notes and edges are binary or ids alone, so their rows are looked for by the copy.
    for (const table of ["docs", "item_relations"]) {
      const rows = entries.get(`tables/${table}.jsonl`)?.toString("utf8") ?? "";
      expect([table, rows.includes(scene.copy)]).toEqual([table, included]);
    }
  });

  it("keeps the files and pages of a copy as sensitive as the record", async () => {
    const scene = await newScene();
    const health = scene.space.databaseId("healthRecords");
    const parts = (await copyItems(scene)).filter((id) => id !== scene.copy);
    expect(parts).toHaveLength(2);
    for (const id of parts) {
      const sources = await asEditor(scene.shared, () =>
        withTransaction(pool, (client) => sensitiveSourceDatabaseIds(client, id)),
      );
      expect(sources).toEqual([health]);
    }
  });

  /** A scene whose editor has one record with a file in two shared projects, and then deletes their account. */
  async function inTwoSpaces() {
    const scene = await newScene();
    const { editor } = scene.shared;
    const second = await shareWithEditor(adminPool, pool, scene.owner, scene.other, editor);
    await drain();
    const own = await item(editor, "healthRecords", { name: "Editor allergy" });
    await bytesIn(editor, own, "Editor allergy result", "text/plain");
    await editor.world.run(() => writePageTextBlocks(pool, own, ["Editor allergy note"]));
    const spaces = [
      [scene.shared.spaceId, scene.root],
      [second.spaceId, scene.other],
    ] as const;
    for (const [spaceId, projectId] of spaces) {
      await bringIntoSharedProject(pool, editor.tenantId, {
        userId: editor.userId,
        projectId,
        itemId: own,
        dryRun: false,
      });
      expect(await everythingOf(spaceId)).toContain("Editor allergy");
    }
    await clearQueue(adminPool);
    const remove = () =>
      runAsSystem("test account erasure", () =>
        deleteAccountAsAdmin(pool, { actorUserId: scene.owner.userId, targetUserId: editor.userId }),
      );
    const editorBytes = () =>
      Promise.all(
        spaces.map(async ([spaceId]) => {
          const entries = await readdir(join(storageRoot, "files", spaceId), { recursive: true });
          return entries.filter((name) => name.includes("-part"));
        }),
      );
    return { scene, spaces, remove, editorBytes };
  }

  const purge = () =>
    handleTenantPurgeTask(pool, {
      files: process.env.FILES_STORAGE_DIR!,
      mailAttachments: process.env.MAIL_ATTACHMENTS_DIR!,
    });

  async function expectGone(spaces: readonly (readonly [string, string])[]) {
    for (const [spaceId] of spaces) {
      const held = await everythingOf(spaceId);
      expect(held).not.toContain("Editor allergy");
      expect(held).toContain("Knee surgery");
    }
  }

  it("queues one job for each space when the account is deleted, and a second run changes nothing", async () => {
    const { spaces, remove, editorBytes } = await inTwoSpaces();
    await remove();
    const jobs = (await queuedJobs(adminPool)).filter(
      (job) => job.task === CORE_TASK_NAMES.ERASE_SHARED_HEALTH_OF_ACCOUNT,
    );
    expect(jobs.map((job) => job.tenantId).sort()).toEqual(spaces.map(([spaceId]) => spaceId).sort());

    await drain();
    await expectGone(spaces);
    expect(await editorBytes()).toEqual([[], []]);
    for (const job of jobs) {
      await runInTenant(job.tenantId!, () => handleEraseSharedHealthOfAccountTask(pool, job.payload));
    }
    await expectGone(spaces);
  });

  it("queues and erases nothing when the deletion is refused", async () => {
    const { scene, spaces, remove } = await inTwoSpaces();
    const { editor } = scene.shared;
    const theirs = await editor.world.newProject({ name: "Shared by the editor" });
    await shareWithEditor(adminPool, pool, editor, theirs);
    await clearQueue(adminPool);

    await expect(remove()).rejects.toMatchObject({ code: "space_ownership_pending" });
    const jobs = await queuedJobs(adminPool);
    expect(jobs.map((job) => job.task)).not.toContain(CORE_TASK_NAMES.ERASE_SHARED_HEALTH_OF_ACCOUNT);
    for (const [spaceId] of spaces) expect(await everythingOf(spaceId)).toContain("Editor allergy note");
  });

  it.each(["the job never ran", "the space was suspended meanwhile"])(
    "erases it with the purge of the account when %s",
    async (when) => {
      const { spaces, remove, editorBytes } = await inTwoSpaces();
      await remove();
      await clearQueue(adminPool);
      const [suspended] = spaces[0];
      if (when === "the space was suspended meanwhile") await setTestTenantStatus(adminPool, suspended, "suspended");
      await purge();
      await expectGone(spaces);
      expect(await editorBytes()).toEqual([[], []]);
    },
  );

  it("keeps the account while the purge cannot erase, and finishes at the next run", async () => {
    const { scene, spaces, remove } = await inTwoSpaces();
    const logged = vi.spyOn(logger, "error");
    await remove();
    await clearQueue(adminPool);
    const users = () => adminPool.query("SELECT 1 FROM users WHERE id = $1", [scene.shared.editor.userId]);
    await expect(
      handleTenantPurgeTask(failingStatement(pool, "DELETE FROM shared_health_records"), {
        files: process.env.FILES_STORAGE_DIR!,
        mailAttachments: process.env.MAIL_ATTACHMENTS_DIR!,
      }),
    ).rejects.toThrow("tenantPurge");
    expect((await users()).rows).toHaveLength(1);

    expect(logged).toHaveBeenCalledWith(expect.anything(), "tenant_purge_failed");
    logged.mockRestore();

    await purge();
    expect((await users()).rows).toHaveLength(0);
    await expectGone(spaces);
  });

  it("erases the copies again when the deletion ledger is replayed", async () => {
    const { scene, spaces, editorBytes } = await inTwoSpaces();

    const replayed = await runAsSystem("test ledger replay", () =>
      replayTenantDeletions(pool, [scene.shared.editor.tenantId]),
    );
    expect(replayed.marked).toEqual([scene.shared.editor.tenantId]);
    await drain();

    await expectGone(spaces);
    expect(await editorBytes()).toEqual([[], []]);
  });

  it("logs the job that gave up and the purge that failed, and erases with the next purge", async () => {
    const { spaces, remove, editorBytes } = await inTwoSpaces();
    await remove();
    const queueLogger = loggers.get("queue")!;
    const jobFailures = vi.spyOn(queueLogger, "error");
    const purgeFailures = vi.spyOn(logger, "error");
    const failing = failingStatement(pool, "DELETE FROM shared_health_records");
    const task = CORE_TASK_NAMES.ERASE_SHARED_HEALTH_OF_ACCOUNT;

    await runOnce({
      pgPool: adminPool,
      taskList: { [task]: registerTask(task, (payload) => handleEraseSharedHealthOfAccountTask(failing, payload)) },
    });
    // The jobs are gone, as after their last attempt.
    await clearQueue(adminPool);
    await expect(
      handleTenantPurgeTask(failing, {
        files: process.env.FILES_STORAGE_DIR!,
        mailAttachments: process.env.MAIL_ATTACHMENTS_DIR!,
      }),
    ).rejects.toThrow("tenantPurge");

    expect(jobFailures).toHaveBeenCalledWith(expect.objectContaining({ jobName: task }), "Queue job failed");
    expect(purgeFailures).toHaveBeenCalledWith(expect.anything(), "tenant_purge_failed");
    expect(JSON.stringify([jobFailures.mock.calls, purgeFailures.mock.calls])).not.toContain("Editor allergy");
    jobFailures.mockRestore();
    purgeFailures.mockRestore();

    await purge();
    await expectGone(spaces);
    expect(await editorBytes()).toEqual([[], []]);
  });
});

async function bytesIn(owner: ShareOwner, recordId: string, name: string, mimeType: string): Promise<string> {
  const blobId = await owner.world.run(() =>
    withTransaction(pool, async (client) => {
      const storageKey = await tenantBlobStorageKey(client, `files/${randomUUID()}-part`);
      const written = await files.writeStream(storageKey, Readable.from([Buffer.from(name)]));
      return (await createBlob(client, { mimeType, storageKey, ...written })).id;
    }),
  );
  const fileId = await item(owner, "files", { name, file: { blobId } });
  await owner.world.link("healthRecords", "files", recordId, fileId);
  return fileId;
}

const trash = (owner: ShareOwner, itemId: string, moduleId = "healthRecords") =>
  owner.world.run(() => owner.world.cp.softDeleteItem(owner.world.databaseId(moduleId), itemId));

const takeOffProject = (scene: Scene, projectId: string) =>
  asEditor(scene.shared, async () => {
    const property = await scene.space.cp.getPropertyByKey(scene.space.databaseId("healthRecords"), "projects");
    await scene.space.cp.deleteRelation({
      relationPropertyId: property!.id,
      callerItemId: scene.copy,
      targetItemId: projectId,
    });
  });

/** A PDF by its first bytes, so that every upload route takes it. */
const SCAN = "%PDF-1.7 scan of the knee";

describe("the bytes of a shown record's file", () => {
  let scene: Scene;
  let blobId: string;
  beforeAll(async () => {
    scene = await newScene();
    await bytesIn(scene.owner, scene.record, SCAN, "application/pdf");
    await drain();
    const { rows } = await adminPool.query<{ blob_id: string }>(
      `SELECT i.properties -> 'file' ->> 'blobId' AS blob_id FROM items i
        WHERE i.tenant_id = $1 AND i.properties ->> 'name' = $2`,
      [scene.shared.spaceId, SCAN],
    );
    blobId = rows[0]!.blob_id;
  });

  const upload = (afterFile = vi.fn(() => Promise.resolve())) =>
    ingestUploadedFileWithTransaction(
      pool,
      {
        filesDatabaseId: scene.space.databaseId("files"),
        filename: "again.pdf",
        contentType: "application/pdf",
        source: Readable.from([Buffer.from(SCAN)]),
        storageKeyPrefix: "files",
        maxBytes: 1000,
        storage: files,
      },
      afterFile,
    );
  const uploadBlob = () =>
    ingestUploadedBlob(pool, {
      mimeType: "application/pdf",
      source: Readable.from([Buffer.from(SCAN)]),
      maxBytes: 1000,
      storage: files,
    });
  const onDisk = async () =>
    (await readdir(storageRoot, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort();

  /** A file of the project's own, without bytes. */
  const ownFile = () =>
    asEditor(scene.shared, () =>
      scene.space.cp.createItem({ databaseId: scene.space.databaseId("files"), properties: { name: "own" } }),
    );

  it.each<[string, () => Promise<unknown>]>([
    ["a file or recording upload", () => upload()],
    ["a blob upload", () => uploadBlob()],
    [
      "a new file item that names the blob",
      () =>
        scene.space.cp.createItem({
          databaseId: scene.space.databaseId("files"),
          properties: { name: "taken", file: { blobId } },
        }),
    ],
    [
      "a file of the project's own that is given the blob",
      async () => {
        const own = await ownFile();
        return scene.space.cp.updateItem({
          databaseId: scene.space.databaseId("files"),
          itemId: own.id,
          propertiesPatch: { file: { blobId } },
        });
      },
    ],
  ] satisfies [string, () => Promise<unknown>][])("are not taken up by %s of a member", async (_name, take) => {
    await clearQueue(adminPool);
    const bytes = await onDisk();
    await expect(asEditor(scene.shared, take)).rejects.toMatchObject({ code: "health_record_locked" });
    const { rows } = await adminPool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM items WHERE tenant_id = $1 AND properties -> 'file' ->> 'blobId' = $2",
      [scene.shared.spaceId, blobId],
    );
    expect(rows[0]!.n).toBe(1);
    expect((await queuedJobs(adminPool)).map((job) => job.task)).not.toContain(CORE_TASK_NAMES.TRANSCRIPTION_CREATE);
    expect(await onDisk()).toEqual(bytes);
  });

  it("queue nothing for a recording upload, which stops before its follow-up", async () => {
    const afterFile = vi.fn(() => Promise.resolve());
    await expect(asEditor(scene.shared, () => upload(afterFile))).rejects.toMatchObject({
      code: "health_record_locked",
    });
    expect(afterFile).not.toHaveBeenCalled();
  });

  it("are the person's own to upload where the record is theirs", async () => {
    const uploaded = await scene.owner.world.run(() => uploadBlob());
    expect(uploaded.created).toBe(false);
  });
});

describe("what the members read and cannot write", () => {
  let scene: Scene;
  let viewer: ShareOwner;
  beforeAll(async () => {
    scene = await newScene();
    viewer = await newShareOwner(adminPool, pool);
    await runInTenant(scene.shared.spaceId, () =>
      withTransaction(pool, (client) => activateMembership(client, scene.shared.spaceId, viewer.userId, "viewer")),
    );
  });

  const as = <T>(role: "owner" | "editor" | "viewer", work: () => Promise<T>) => {
    const userId = { owner: scene.owner.userId, editor: scene.shared.editor.userId, viewer: viewer.userId }[role];
    return runInSpace(scene.shared.spaceId, { userId, role }, work);
  };

  it("shows a viewer the record", async () => {
    const seen = await as("viewer", () => scene.space.cp.getItem(scene.space.databaseId("healthRecords"), scene.copy));
    expect(seen?.properties).toMatchObject({ name: "Knee surgery" });
    expect(seen?.sharedRecord).toMatchObject({ mine: false, canRemove: false });
  });

  it("marks the record where it is a related item", async () => {
    const projects = scene.space.databaseId("projects");
    const resolver = { resolve: () => ({ clientVisible: true }) } as unknown as CollectionMetadataResolver;
    const [project] = await as("viewer", () =>
      withTransaction(pool, async (client) => {
        const found = await getItemById(client, projects, scene.root);
        return expandItemRelations(client, [found!], { relations: { healthRecords: [] }, resolver });
      }),
    );
    expect(project?.relations?.healthRecords).toMatchObject([
      { id: scene.copy, sharedRecord: { userId: scene.owner.userId, mine: false, canRemove: false } },
    ]);
  });

  it.each(["owner", "viewer"] as const)("refuses a write of the %s", async (role) => {
    const before = await everythingOf(scene.shared.spaceId);
    await expect(
      as(role, () =>
        scene.space.cp.updateItem({
          databaseId: scene.space.databaseId("healthRecords"),
          itemId: scene.copy,
          propertiesPatch: { name: "x" },
        }),
      ),
    ).rejects.toMatchObject({ code: role === "viewer" ? "space_read_only" : "health_record_locked" });
    expect(await everythingOf(scene.shared.spaceId)).toBe(before);
  });
});

describe("the files of a record", () => {
  it("are added and taken away with the original", async () => {
    const scene = await newScene();
    const added = await bytesIn(scene.owner, scene.record, "xray.png", "image/png");
    await drain();
    expect(await spaceBytes(scene)).toHaveLength(2);

    await scene.owner.world.run(async () => {
      const database = scene.owner.world.databaseId("healthRecords");
      const property = await scene.owner.world.cp.getPropertyByKey(database, "files");
      await scene.owner.world.cp.deleteRelation({
        relationPropertyId: property!.id,
        callerItemId: scene.record,
        targetItemId: added,
      });
    });
    await drain();
    expect(await spaceBytes(scene)).toHaveLength(1);
    expect(await everythingOf(scene.shared.spaceId)).not.toContain("xray.png");
  });

  it("stay while one of the two records that show them does, and a recording is not transcribed", async () => {
    const scene = await newScene();
    const second = await item(scene.owner, "healthRecords", { name: "Second shown" });
    const both = await bytesIn(scene.owner, scene.record, "voice.m4a", "audio/mp4");
    await scene.owner.world.link("healthRecords", "files", second, both);
    await clearQueue(adminPool);
    await bringIntoSharedProject(pool, scene.owner.tenantId, {
      userId: scene.owner.userId,
      projectId: scene.root,
      itemId: second,
      dryRun: false,
    });
    await drain();
    expect(await spaceBytes(scene)).toHaveLength(2);
    const { rows } = await adminPool.query<{ n: number }>(
      `SELECT (SELECT count(*)::int FROM items i JOIN databases d ON d.id = i.database_id
                WHERE i.tenant_id = $1 AND d.owner_module_id = 'transcripts') AS n`,
      [scene.shared.spaceId],
    );
    expect(rows[0]!.n).toBe(0);

    await trash(scene.owner, scene.record);
    await drain();
    const held = await everythingOf(scene.shared.spaceId);
    expect(held).toContain("voice.m4a");
    expect(held).not.toContain("report.txt");

    await trash(scene.owner, second);
    await drain();
    expect(await everythingOf(scene.shared.spaceId)).not.toContain("voice.m4a");
    expect(await spaceBytes(scene)).toEqual([]);
  });

  it("go when the subproject that shows the record is purged", async () => {
    const scene = await newScene();
    const made = await copyItems(scene);
    await bringIntoSharedProject(pool, scene.owner.tenantId, {
      userId: scene.owner.userId,
      projectId: scene.sub,
      itemId: scene.record,
      dryRun: false,
    });
    await drain();
    await takeOffProject(scene, scene.root);
    const projects = scene.space.databaseId("projects");
    await asEditor(scene.shared, async () => {
      await scene.space.cp.softDeleteItem(projects, scene.sub);
      await scene.space.cp.purgeExpiredTrashSubtree(scene.sub, new Date(Date.now() + 60_000));
    });
    await drain();
    await expectNoCopy(scene, made);
  });
});

/** How many rows each side holds of the scene's record. */
async function rowsOf(scene: Scene): Promise<{ space: number; person: number }> {
  const { rows } = await adminPool.query<{ space: number; person: number }>(
    `SELECT (SELECT count(*)::int FROM shared_health_records WHERE tenant_id = $1 AND source_item_id = $3) AS space,
            (SELECT count(*)::int FROM project_transfer_copies
              WHERE tenant_id = $2 AND original_id = $3 AND kind = 'healthRecord') AS person`,
    [scene.shared.spaceId, scene.owner.tenantId, scene.record],
  );
  return rows[0]!;
}

describe("a record that is shown nowhere", () => {
  it("keeps its rows until its original is purged", async () => {
    const scene = await newScene();
    await takeOffProject(scene, scene.root);
    await drain();
    expect(await rowsOf(scene)).toEqual({ space: 1, person: 1 });
    const records = scene.owner.world.databaseId("healthRecords");
    await scene.owner.world.run(async () => {
      await scene.owner.world.cp.softDeleteItem(records, scene.record);
      await scene.owner.world.cp.purgeExpiredTrashSubtree(scene.record, new Date(Date.now() + 60_000));
    });
    await drain();
    expect(await rowsOf(scene)).toEqual({ space: 0, person: 0 });
  });

  it("has its job queued by the trash of the subproject that showed it", async () => {
    const scene = await newScene();
    await bringIntoSharedProject(pool, scene.owner.tenantId, {
      userId: scene.owner.userId,
      projectId: scene.sub,
      itemId: scene.record,
      dryRun: false,
    });
    await takeOffProject(scene, scene.root);
    await drain();
    await asEditor(scene.shared, () => scene.space.cp.softDeleteItem(scene.space.databaseId("projects"), scene.sub));
    expect(await queuedJobs(adminPool)).toContainEqual(
      expect.objectContaining({ task: CORE_TASK_NAMES.SYNC_SHARED_COPY, tenantId: scene.owner.tenantId }),
    );
  });
});

describe("a file the project has on its own", () => {
  const edgesToCopy = async (scene: Scene, fileId: string) => {
    const { rows } = await adminPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM item_relations
        WHERE tenant_id = $1 AND (item_a, item_b) IN (($2, $3), ($3, $2))`,
      [scene.shared.spaceId, scene.copy, fileId],
    );
    return rows[0]!.n;
  };

  it("is linked to the copy while the person links it to their record, and stays the project's", async () => {
    const scene = await newScene();
    const own = await asEditor(scene.shared, async () => {
      const databaseId = scene.space.databaseId("files");
      return (await scene.space.cp.createItem({ databaseId, properties: { name: "Plan.pdf" } })).id;
    });
    const request = {
      subjectId: scene.record,
      subject: { tenantId: scene.owner.tenantId, member: null },
      targetId: own,
      target: {
        tenantId: scene.shared.spaceId,
        member: { userId: scene.owner.userId, role: "owner" as const },
      },
      propertyKey: "files",
    };
    const user = { userId: scene.owner.userId, personalTenantId: scene.owner.tenantId };

    await clearQueue(adminPool);
    expect(await writePointerEdge(pool, user, request, {})).not.toBeNull();
    await drain();
    expect(await edgesToCopy(scene, own)).toBe(1);
    expect(await idsIn(scene.shared.spaceId, [own])).toBe(1);

    expect(await removePointerEdge(pool, user, request)).not.toBeNull();
    await drain();
    expect(await edgesToCopy(scene, own)).toBe(0);
    expect(await idsIn(scene.shared.spaceId, [own])).toBe(1);
  });
});

describe("a record of two shared projects", () => {
  it("is in both, and leaving one does not touch the other", async () => {
    const scene = await newScene();
    const second = await shareWithEditor(adminPool, pool, scene.owner, scene.other, scene.shared.editor);
    await drain();
    expect(await everythingOf(second.spaceId)).toContain("Knee surgery");

    await runInTenant(scene.shared.spaceId, () =>
      withTransaction(pool, (client) => endMembership(client, scene.shared.spaceId, scene.owner.userId, "left")),
    );
    await drain();
    expect(await everythingOf(scene.shared.spaceId)).not.toContain("Knee surgery");
    expect(await everythingOf(second.spaceId)).toContain("Knee surgery");
  });
});

/** A promise the test resolves itself. */
function signal(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("a say given after a leave whose job has not run", () => {
  /** A shared record whose person left and is a member again, with the job of the leave still queued. */
  async function leftAndBack() {
    const scene = await newScene();
    const { spaceId } = scene.shared;
    await runInTenant(spaceId, () =>
      withTransaction(pool, (client) => eraseRecordsOfMember(client, spaceId, scene.owner.userId)),
    );
    const ref = {
      spaceId,
      personalTenantId: scene.owner.tenantId,
      userId: scene.owner.userId,
      originalId: scene.record,
    };
    const say = (through: Pool = pool) => followHealthRecord(through, ref, undefined, scene.root);
    const expectShown = async (copyId: string | null) => {
      expect(await idsIn(spaceId, [copyId!])).toBe(1);
      const { rows } = await adminPool.query<{ shown: string[] }>(
        `SELECT shown_project_ids AS shown FROM project_transfer_copies
          WHERE tenant_id = $1 AND kind = 'healthRecord' AND original_id = $2`,
        [scene.owner.tenantId, scene.record],
      );
      expect(rows).toEqual([{ shown: [scene.root] }]);
    };
    return { ref, say, expectShown };
  }

  it("is not undone by that job", async () => {
    const { say, expectShown } = await leftAndBack();
    const copyId = await say();
    await drain();
    await expectShown(copyId);
  });

  it("stays when the job read the person's tenant before it and writes the space after it", async () => {
    const { ref, say, expectShown } = await leftAndBack();
    await clearQueue(adminPool);
    const consented = signal();
    const jobDone = signal();
    let request: Promise<string | null> | undefined;
    await followHealthRecord(
      // The job's second transaction is the one of the person's tenant.
      runningAfterCommit(pool, 2, async () => {
        request = say(
          runningAfterCommit(pool, 2, async () => {
            consented.resolve();
            await jobDone.promise;
          }),
        );
        await consented.promise;
      }),
      ref,
    );
    jobDone.resolve();
    await expectShown(await request!);
  });
});

describe("a sync that runs while the copy is ended", () => {
  it.each([
    ["the removal", "first"],
    ["the removal", "second"],
    ["the end of the sharing", "first"],
    ["the end of the sharing", "second"],
  ])("leaves none: %s runs %s", async (end, order) => {
    const scene = await newScene();
    const made = await copyItems(scene);
    await update(scene.owner, "healthRecords", scene.record, { name: "Changed" });
    await clearQueue(adminPool);
    const sync = () =>
      runMemberlessContentWork(() =>
        runInTenant(scene.owner.tenantId, () =>
          handleSyncSharedCopyTask(pool, { spaceId: scene.shared.spaceId, originalId: scene.record }),
        ),
      );
    const other =
      end === "the removal"
        ? () => takeOffProject(scene, scene.root)
        : async () => runTransferStrictly(pool, (await endShare(pool, scene.owner, scene.root)).id);
    const [one, two] = order === "first" ? [other, sync] : [sync, other];
    await Promise.all([one(), two()]);
    await drain();
    expect(await idsIn(scene.shared.spaceId, made)).toBe(0);
    expect(await idsIn(scene.owner.tenantId, [scene.record, scene.file, scene.subpage])).toBe(3);
  });
});

describe("the words of a copy's pages", () => {
  /** The health records and subpages an editor of the space finds by the word. */
  async function found(scene: Scene, q: string): Promise<string[]> {
    const { rows } = await adminPool.query<{ id: string }>(
      "SELECT id FROM databases WHERE tenant_id = $1 AND system AND owner_module_id = ANY($2::text[])",
      [scene.shared.spaceId, ["healthRecords", "pages"]],
    );
    const hits: string[] = [];
    for (const { id } of rows) {
      const page = await asEditor(scene.shared, () => scene.space.cp.queryDatabaseItems(id, { q, limit: 20 }));
      hits.push(...page.items.map((hit) => hit.id));
    }
    return hits;
  }

  it("find it, also after a change of the notes, until it is erased", async () => {
    const scene = await newScene();
    const { rows } = await adminPool.query<{ item_id: string }>(
      "SELECT item_id FROM shared_health_record_items WHERE tenant_id = $1 AND source_item_id = $2",
      [scene.shared.spaceId, scene.subpage],
    );
    const subpage = rows[0]!.item_id;
    expect(await found(scene, "leg")).toContain(scene.copy);
    expect(await found(scene, "Monday")).toContain(subpage);

    await scene.owner.world.run(() => writePageTextBlocks(pool, scene.record, ["Rest the shoulder"]));
    await drain();
    expect(await found(scene, "shoulder")).toContain(scene.copy);

    await takeOffProject(scene, scene.root);
    await drain();
    expect(await found(scene, "shoulder")).toEqual([]);
    expect(await found(scene, "Monday")).toEqual([]);
  });
});

describe("properties that are no object", () => {
  it("leaves the guard of copies to judge the item, not the shape", async () => {
    const scene = await newScene();
    // No writer makes such properties, so the rows are written directly.
    const spoil = (tenantId: string, itemId: string) =>
      runInTenant(tenantId, () =>
        withTransaction(pool, (client) =>
          client.query("UPDATE items SET properties = '[]'::jsonb WHERE tenant_id = $1 AND id = $2", [
            tenantId,
            itemId,
          ]),
        ),
      );

    await expect(spoil(scene.owner.tenantId, scene.record)).resolves.toMatchObject({ rowCount: 1 });
    await expect(spoil(scene.shared.spaceId, scene.copy)).rejects.toMatchObject({ code: "health_record_locked" });
  });
});

describe("what reaches nobody outside the reading of a copy", () => {
  it("sends no planted string or id of the person's over /api/sync", async () => {
    const scene = await newScene();
    const { spaceId, editor } = scene.shared;
    const since = async (cursor: string | null) =>
      asEditor(scene.shared, () =>
        withTransaction(pool, (client) => readSyncChangesSince(client, editor.userId, cursor)),
      );
    await adminPool.query("DELETE FROM sync_changes WHERE tenant_id = $1", [spaceId]);
    const { cursor } = await since(null);

    await update(scene.owner, "healthRecords", scene.linked, { name: `${PLANTED.otherRecord}, changed` });
    await drain();
    expect(await since(cursor)).toMatchObject({ reset: false, changes: [] });

    await update(scene.owner, "healthRecords", scene.record, { name: "Knee surgery, changed" });
    await drain();
    const answer = await since(cursor);
    expect(answer).toMatchObject({ reset: true, changes: [] });
    const sent = JSON.stringify(answer);
    for (const value of [...Object.values(PLANTED), scene.record, scene.linked, scene.file]) {
      expect(sent).not.toContain(value);
    }
  });

  it("follows an offline edit of the original and refuses one of the copy", async () => {
    const scene = await newScene();
    /** What a device that edited the page offline sends when it is back. */
    const offlineEdit = async (itemId: string, words: string) => {
      const doc = await withTransaction(pool, (client) => getOrCreateDoc(client, itemId, "page"));
      const device = new Y.Doc();
      await mutateDoc(pool, doc.id, "user", (ydoc) => Y.applyUpdate(device, Y.encodeStateAsUpdate(ydoc)));
      for (const block of getBlocksMap(device).values()) {
        const text = block instanceof Y.Map ? block.get("text") : null;
        if (text instanceof Y.Text && text.toJSON() !== "") text.insert(0, `${words} `);
      }
      const update = Y.encodeStateAsUpdate(device);
      return () => mutateDoc(pool, doc.id, "user", (ydoc) => Y.applyUpdate(ydoc, update));
    };

    const owners = await scene.owner.world.run(() => offlineEdit(scene.record, "Written offline"));
    await scene.owner.world.run(owners);
    await drain();
    expect(await everythingOf(scene.shared.spaceId)).toContain("Written offline");

    const members = await asEditor(scene.shared, () => offlineEdit(scene.copy, "Slipped in"));
    await expect(asEditor(scene.shared, members)).rejects.toMatchObject({ code: "health_record_locked" });
    expect(await everythingOf(scene.shared.spaceId)).not.toContain("Slipped in");
  });

  // An external client is not judged by what a file is linked to, and no path of a space takes its credential.
  it.each<[string, (scene: Scene) => DatabaseReader, boolean]>([
    ["the project's agent, as which its heartbeats and rules run", (scene: Scene) => scene.root, true],
    ["a run of any other project, as a Semp", () => randomUUID(), true],
    ["an external client on /mcp", () => ({ externalClient: true }) as const, false],
  ])("refuses the copy to %s", async (_who, reader, filesToo) => {
    const scene = await newScene();
    const copies: [string, string][] = [["healthRecords", scene.copy]];
    if (filesToo) copies.push(["files", await copiedFile(scene)]);
    for (const [databaseKey, itemId] of copies) {
      await expect(
        asEditor(scene.shared, () =>
          withTransaction(pool, (client) =>
            assertReaderDatabaseAccess(
              client,
              reader(scene),
              scene.space.databaseId(databaseKey),
              "read",
              undefined,
              itemId,
            ),
          ),
        ),
      ).rejects.toMatchObject({ status: 403 });
    }
  });
});

describe("the grant of the project's agent", () => {
  it("is parked while the project is shared and comes back with the return", async () => {
    const scene = await newScene(async (owner, root) => {
      await owner.world.run(() =>
        withTransaction(pool, (client) =>
          setAgentDatabaseGrant(client, {
            projectItemId: root,
            databaseId: owner.world.databaseId("healthRecords"),
            access: "read",
          }),
        ),
      );
    });
    const reads = (databaseId: string, itemId: string) => () =>
      withTransaction(pool, (client) =>
        assertAgentDatabaseAccess(client, { agentProjectItemId: scene.root, databaseId, access: "read", itemId }),
      );
    const health = scene.space.databaseId("healthRecords");
    const file = await copiedFile(scene);
    await expect(asEditor(scene.shared, reads(health, scene.copy))).rejects.toThrow();
    await expect(asEditor(scene.shared, reads(scene.space.databaseId("files"), file))).rejects.toThrow();

    await runTransferStrictly(pool, (await endShare(pool, scene.owner, scene.root)).id);
    await drain();
    await scene.owner.world.run(reads(scene.owner.world.databaseId("healthRecords"), scene.record));
  });
});

const tasksOfCopy = async (scene: Scene) => {
  const { rows } = await adminPool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM item_relations
      WHERE tenant_id = $1 AND (item_a, item_b) IN (($2, $3), ($3, $2))`,
    [scene.shared.spaceId, scene.copy, scene.task],
  );
  return rows[0]!.n;
};

describe("what changes around a copy", () => {
  it("takes back a custom option of the record once no record shown uses it", async () => {
    const scene = await newScene();
    const { cp } = scene.owner.world;
    const option = await scene.owner.world.run(async () => {
      const property = await cp.getPropertyByKey(scene.owner.world.databaseId("healthRecords"), "tags");
      return cp.addPropertyOption(property!.id, { label: "PLANTED diagnosis" });
    });
    await update(scene.owner, "healthRecords", scene.record, { tags: [option.key] });
    await drain();
    expect(await everythingOf(scene.shared.spaceId)).toContain("PLANTED diagnosis");

    await update(scene.owner, "healthRecords", scene.record, { tags: [] });
    await drain();
    expect(await everythingOf(scene.shared.spaceId)).not.toContain("PLANTED diagnosis");
  });

  it("links the person's task again after a restore, and unlinks it when the person does", async () => {
    const scene = await newScene();
    expect(await tasksOfCopy(scene)).toBe(1);
    const database = scene.owner.world.databaseId("healthRecords");
    await trash(scene.owner, scene.record);
    await drain();
    await scene.owner.world.run(() => scene.owner.world.cp.restoreItem(database, scene.record));
    await drain();
    expect(await tasksOfCopy(scene)).toBe(1);

    await removePointerEdge(
      pool,
      { userId: scene.owner.userId, personalTenantId: scene.owner.tenantId },
      {
        subjectId: scene.task,
        subject: { tenantId: scene.shared.spaceId, member: { userId: scene.owner.userId, role: "owner" } },
        targetId: scene.record,
        target: { tenantId: scene.owner.tenantId, member: null },
        propertyKey: "healthRecords",
      },
    );
    await drain();
    expect(await tasksOfCopy(scene)).toBe(0);
  });

  it.each([
    ["the person takes their link off the root", "person"],
    ["an editor takes the copy off the root", "editor"],
  ])(
    "erases at once when %s and the subproject is in the trash, and shows it after the restore",
    async (_what, who) => {
      const scene = await newScene();
      const made = await copyItems(scene);
      await bringIntoSharedProject(pool, scene.owner.tenantId, {
        userId: scene.owner.userId,
        projectId: scene.sub,
        itemId: scene.record,
        dryRun: false,
      });
      await drain();
      const projects = scene.space.databaseId("projects");
      await asEditor(scene.shared, () => scene.space.cp.softDeleteItem(projects, scene.sub));
      if (who === "editor") await takeOffProject(scene, scene.root);
      else {
        await removePointerEdge(
          pool,
          { userId: scene.owner.userId, personalTenantId: scene.owner.tenantId },
          {
            subjectId: scene.record,
            subject: { tenantId: scene.owner.tenantId, member: null },
            targetId: scene.root,
            target: { tenantId: scene.shared.spaceId, member: { userId: scene.owner.userId, role: "owner" } },
            propertyKey: "projects",
          },
        );
      }
      // Before any job.
      expect(await idsIn(scene.shared.spaceId, made)).toBe(0);
      await drain();

      await asEditor(scene.shared, () => scene.space.cp.restoreItem(projects, scene.sub));
      await drain();
      expect(await idsIn(scene.shared.spaceId, [scene.copy])).toBe(1);
    },
  );

  it("is the same after its job runs again", async () => {
    const scene = await newScene();
    const state = async () => ({ items: await copyItems(scene), bytes: await spaceBytes(scene) });
    const before = await state();
    await update(scene.owner, "healthRecords", scene.record, { name: "Knee surgery" });
    for (let run = 0; run < 2; run += 1) {
      await runMemberlessContentWork(() =>
        runInTenant(scene.owner.tenantId, () =>
          handleSyncSharedCopyTask(pool, { spaceId: scene.shared.spaceId, originalId: scene.record }),
        ),
      );
    }
    await drain();
    expect(await state()).toEqual(before);
  });
});

describe("what an erasure leaves to the queue and to other modules", () => {
  class UnavailableDisk extends LocalFsBlobStorageWriter {
    override async delete(): Promise<void> {
      throw new Error("The disk is unavailable");
    }
  }

  it("keeps the job that deletes the bytes when an attempt fails", async () => {
    const scene = await newScene();
    await takeOffProject(scene, scene.root);
    const job = (await queuedJobs(adminPool)).find(
      (queued) =>
        queued.task === CORE_TASK_NAMES.DELETE_SHARED_HEALTH_BYTES && queued.tenantId === scene.shared.spaceId,
    );
    const disk = new UnavailableDisk(process.env.FILES_STORAGE_DIR!);
    await expect(
      runInTenant(scene.shared.spaceId, () =>
        handleDeleteSharedHealthBytesTask(pool, job?.payload, { files: disk, mailAttachments: disk }),
      ),
    ).rejects.toThrow("The disk is unavailable");
    expect(await spaceBytes(scene)).toHaveLength(1);
    await drain();
    expect(await spaceBytes(scene)).toEqual([]);
  });

  it("takes the value links that hung on the copy", async () => {
    const scene = await newScene();
    await asEditor(scene.shared, () =>
      withTransaction(pool, (client) =>
        insertValueLink(client, {
          itemId: scene.task,
          propertyKey: "name",
          ruleKey: "test",
          sources: [{ kind: "item", sourceItemId: scene.copy, sourcePropertyKey: "name" }],
        }),
      ),
    );
    await takeOffProject(scene, scene.root);
    const links = await adminPool.query("SELECT 1 FROM value_links WHERE tenant_id = $1 AND rule_key = 'test'", [
      scene.shared.spaceId,
    ]);
    expect(links.rows).toEqual([]);
  });
});

describe("what a later run must not bring back or miss", () => {
  it("keeps away a task link an editor removed", async () => {
    const scene = await newScene();
    await asEditor(scene.shared, async () => {
      const property = await scene.space.cp.getPropertyByKey(scene.space.databaseId("tasks"), "healthRecords");
      await scene.space.cp.deleteRelation({
        relationPropertyId: property!.id,
        callerItemId: scene.task,
        targetItemId: scene.copy,
      });
    });
    await drain();
    await update(scene.owner, "healthRecords", scene.record, { name: "Changed after the unlink" });
    await drain();
    expect(await tasksOfCopy(scene)).toBe(0);
  });

  it("shares no record that was in the trash, also after its restore", async () => {
    let trashed = "";
    const scene = await newScene(async (owner, root) => {
      trashed = await item(owner, "healthRecords", { name: "PLANTED trashed record" });
      await owner.world.link("healthRecords", "projects", trashed, root);
      await trash(owner, trashed);
    });
    const database = scene.owner.world.databaseId("healthRecords");
    await scene.owner.world.run(() => scene.owner.world.cp.restoreItem(database, trashed));
    await drain();
    expect(await everythingOf(scene.shared.spaceId)).not.toContain("PLANTED trashed record");
  });

  it("copies the new bytes of a replaced file", async () => {
    const scene = await newScene();
    await update(scene.owner, "files", scene.file, { file: { blobId: await newBlob(scene.owner, "CT scan") } });
    await drain();
    const names = await spaceBytes(scene);
    expect(names).toHaveLength(1);
    const root = join(storageRoot, "files", scene.shared.spaceId);
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    const held = entries.find((entry) => entry.isFile())!;
    expect(readFileSync(join(held.parentPath, held.name), "utf8")).toBe("CT scan");
  });

  it("leaves no bytes of a file whose value the original clears", async () => {
    const scene = await newScene();
    await update(scene.owner, "files", scene.file, { file: null });
    await drain();
    const { rows } = await adminPool.query("SELECT 1 FROM blobs WHERE tenant_id = $1", [scene.shared.spaceId]);
    expect(rows).toEqual([]);
    expect(await spaceBytes(scene)).toEqual([]);
  });

  it.each([
    [
      "a subpage in the trash",
      async (s: Scene) => {
        const { rows } = await adminPool.query<{ database_id: string }>("SELECT database_id FROM items WHERE id = $1", [
          s.subpage,
        ]);
        await s.owner.world.run(() => s.owner.world.cp.softDeleteItem(rows[0]!.database_id, s.subpage));
      },
      "Call on Monday",
      false,
    ],
    ["a file in the trash", (s: Scene) => trash(s.owner, s.file, "files"), "report.txt", false],
  ] as [string, (s: Scene) => Promise<unknown>, string, boolean][])("follows %s", async (_what, change, text, held) => {
    const scene = await newScene();
    await change(scene);
    await drain();
    expect((await everythingOf(scene.shared.spaceId)).includes(text)).toBe(held);
  });

  it("answers a request whose project was trashed meanwhile as not found", async () => {
    const scene = await newScene();
    const record = await item(scene.shared.editor, "healthRecords", { name: "Too late" });
    const { userId, tenantId } = scene.shared.editor;
    const trashSub = () =>
      asEditor(scene.shared, () => scene.space.cp.softDeleteItem(scene.space.databaseId("projects"), scene.sub));
    await expect(
      // The fourth commit is that of the person's transaction, before the space writes the copy.
      bringIntoSharedProject(runningAfterCommit(pool, 4, trashSub), tenantId, {
        userId,
        projectId: scene.sub,
        itemId: record,
        dryRun: false,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("copies a file of two records once when both are brought at once", async () => {
    const scene = await newScene();
    const { editor } = scene.shared;
    const records = await Promise.all(
      ["One of two", "Two of two"].map((name) => item(editor, "healthRecords", { name })),
    );
    const file = await bytesIn(editor, records[0]!, "shared.txt", "text/plain");
    await editor.world.link("healthRecords", "files", records[1]!, file);
    await Promise.all(
      records.map((itemId) =>
        bringIntoSharedProject(pool, editor.tenantId, {
          userId: editor.userId,
          projectId: scene.root,
          itemId,
          dryRun: false,
        }),
      ),
    );
    await drain();
    const { rows } = await adminPool.query<{ n: number }>(
      `SELECT count(DISTINCT item_id)::int AS n FROM shared_health_record_items
        WHERE tenant_id = $1 AND source_item_id = $2`,
      [scene.shared.spaceId, file],
    );
    expect(rows[0]!.n).toBe(1);
  });
});

describe("two connections, each stopped between its transactions", () => {
  let scene: Scene;
  beforeAll(async () => {
    scene = await newScene();
  });

  const own = (name: string) => item(scene.shared.editor, "healthRecords", { name });
  const bring = (itemId: string, projectId: string, on: Pool = pool) =>
    bringIntoSharedProject(on, scene.shared.editor.tenantId, {
      userId: scene.shared.editor.userId,
      projectId,
      itemId,
      dryRun: false,
    });
  const job = (originalId: string) =>
    runMemberlessContentWork(() =>
      runInTenant(scene.shared.editor.tenantId, () =>
        handleSyncSharedCopyTask(pool, { spaceId: scene.shared.spaceId, originalId }),
      ),
    );
  const shownAt = async (originalId: string) => {
    const { rows } = await adminPool.query<{ project_id: string }>(
      `SELECT CASE WHEN edge.item_a = copy.copy_id THEN edge.item_b ELSE edge.item_a END AS project_id
         FROM project_transfer_copies copy
         JOIN item_relations edge ON edge.tenant_id = copy.space_tenant_id
          AND copy.copy_id IN (edge.item_a, edge.item_b)
        WHERE copy.original_id = $1 AND (edge.item_a = ANY($2::uuid[]) OR edge.item_b = ANY($2::uuid[]))
        ORDER BY 1`,
      [originalId, [scene.root, scene.sub]],
    );
    return rows.map((row) => row.project_id);
  };

  it("writes no sentence back that was deleted while a request held the original", async () => {
    const record = await own("Editor wrist");
    await scene.shared.editor.world.run(() => writePageTextBlocks(pool, record, ["Splint", "Sentence to delete"]));
    // The fourth transaction of the request is the one that reads the original.
    const slow = runningAfterCommit(pool, 4, async () => {
      await eraseSentence(scene.shared.editor, record, "Sentence to delete");
      await job(record);
    });
    await bring(record, scene.root, slow);

    expect(await everythingOf(scene.shared.spaceId)).not.toContain("Sentence to delete");
    expect(await everythingOf(scene.shared.spaceId)).toContain("Splint");
  });

  it("shows the record when a new consent comes before the second half of a removal", async () => {
    const record = await own("Editor ankle");
    await bring(record, scene.root);
    // The second transaction of the removal is the space's.
    const slow = runningAfterCommit(pool, 2, () => bring(record, scene.root));
    await removeOwnRecordLink(slow, {
      userId: scene.shared.editor.userId,
      personalTenantId: scene.shared.editor.tenantId,
      spaceId: scene.shared.spaceId,
      originalId: record,
      projectId: scene.root,
    });
    await drain();

    expect(await shownAt(record)).toEqual([scene.root]);
  });

  it("shows only the project of the new consent after a leave and a new invitation", async () => {
    const record = await own("Editor shoulder");
    await bring(record, scene.root);
    const { userId } = scene.shared.editor;
    await clearQueue(adminPool);
    await runInTenant(scene.shared.spaceId, () =>
      withTransaction(pool, (client) => endMembership(client, scene.shared.spaceId, userId, "left")),
    );
    const leaveJobs = await queuedJobs(adminPool);
    await runInTenant(scene.shared.spaceId, () =>
      withTransaction(pool, (client) => activateMembership(client, scene.shared.spaceId, userId, "editor")),
    );
    await bring(record, scene.sub);
    expect(leaveJobs.map((queued) => queued.task)).toContain(CORE_TASK_NAMES.SYNC_SHARED_COPY);
    await job(record);
    await drain();

    expect(await shownAt(record)).toEqual([scene.sub]);
  });
});

/** The share of a record whose step has not made the space's rows yet. */
async function movedWithoutHealthStep() {
  const owner = await newShareOwner(adminPool, pool);
  const root = await owner.world.newProject({ name: "Unsettled" });
  const sub = await owner.world.newProject({ name: "Unsettled part" });
  await owner.world.setParent(sub, root);
  const record = await item(owner, "healthRecords", { name: "Unsettled record" });
  await owner.world.link("healthRecords", "projects", record, root);
  const transfer = await prepareShare(adminPool, pool, owner, root);
  const stepped = (run: TransferStep["run"]): TransferSteps => ({
    ...TRANSFER_STEPS,
    share: { ...TRANSFER_STEPS.share, settle: [{ name: shareProjectHealthRecords.name, run }] },
  });
  await runTransfer(
    pool,
    transfer.id,
    stepped(async () => {
      throw new Error("The run stopped");
    }),
  );
  await letLeaseRunOut(adminPool, transfer.id);
  const remove = () =>
    removeOwnRecordLink(pool, {
      userId: owner.userId,
      personalTenantId: owner.tenantId,
      spaceId: transfer.spaceTenantId,
      originalId: record,
      projectId: root,
    });
  let taken: TransferRun | undefined;
  const settle = (between?: () => Promise<void>) =>
    runTransfer(
      pool,
      transfer.id,
      stepped((run) => {
        taken = run;
        return shareProjectHealthRecords.run(
          // The first transaction of the step reads the person's rows.
          between ? { ...run, pool: runningAfterCommit(run.pool, 1, between) } : run,
        );
      }),
    );
  const bring = () =>
    bringIntoSharedProject(pool, owner.tenantId, {
      userId: owner.userId,
      projectId: root,
      itemId: record,
      dryRun: false,
    });
  /** The step once more, as for a project that is moved in later. */
  const again = () => shareProjectHealthRecords.run({ ...taken!, hold: async () => {}, progress: async () => {} });
  const inOwnerTenant = <T>(work: (client: PoolClient) => Promise<T>) =>
    owner.world.run(() => withTransaction(pool, work));
  const addRow = (spaceTenantId: string, projectId: string) =>
    inOwnerTenant((client) => addShownProjects(client, spaceTenantId, record, [projectId]));
  const rowOf = (spaceTenantId: string) =>
    inOwnerTenant((client) => lockShownRows(client, { spaceTenantId, originalId: record }));
  return {
    spaceId: transfer.spaceTenantId,
    personalTenantId: owner.tenantId,
    record,
    root,
    sub,
    remove,
    settle,
    again,
    addRow,
    rowOf,
    bring,
  };
}

describe("the settle step", () => {
  it("queues the job of a record that already has its row, so that the copy gets the projects added since", async () => {
    const { settle, bring, personalTenantId } = await movedWithoutHealthStep();
    await bring();
    await clearQueue(adminPool);
    await settle();
    expect(await queuedJobs(adminPool)).toContainEqual(
      expect.objectContaining({ task: CORE_TASK_NAMES.SYNC_SHARED_COPY, tenantId: personalTenantId }),
    );
  });
});

describe("a removal in a space that is not active", () => {
  it("fails and leaves the link with the copy that has it", async () => {
    const scene = await newScene();
    await setTestTenantStatus(adminPool, scene.shared.spaceId, "suspended");
    await expect(
      removeOwnRecordLink(pool, {
        userId: scene.owner.userId,
        personalTenantId: scene.owner.tenantId,
        spaceId: scene.shared.spaceId,
        originalId: scene.record,
        projectId: scene.root,
      }),
    ).rejects.toThrow("takes no health record");
    expect(await projectLinks(scene.owner, scene.record, scene.root)).toBe(1);
    expect(await idsIn(scene.shared.spaceId, [scene.copy])).toBe(1);
    await clearQueue(adminPool);
  });
});

describe("the settle step in a space that is not active", () => {
  it("fails rather than leave a shown record without its row", async () => {
    const { settle, again, spaceId } = await movedWithoutHealthStep();
    await settle();
    await setTestTenantStatus(adminPool, spaceId, "suspended");
    await expect(again()).rejects.toThrow("takes no health record");
    await clearQueue(adminPool);
  });
});

describe("rows written in two calls, for two projects of one space", () => {
  it("leave each record there once with an edge to each project, and another space's row alone", async () => {
    const { settle, again, addRow, rowOf, spaceId, record, root, sub } = await movedWithoutHealthStep();
    const otherSpace = randomUUID();
    await addRow(otherSpace, root);
    const untouched = await rowOf(otherSpace);
    await settle();
    await drain();
    await addRow(spaceId, sub);
    await again();
    await drain();
    const { rows } = await adminPool.query<{ copy: string; project: string }>(
      `SELECT r.item_id AS copy, p.id AS project FROM shared_health_records r
         JOIN item_relations e ON e.tenant_id = r.tenant_id AND r.item_id IN (e.item_a, e.item_b)
         JOIN items p ON p.tenant_id = r.tenant_id AND p.id IN (e.item_a, e.item_b) AND p.id <> r.item_id
        WHERE r.tenant_id = $1 AND r.source_item_id = $2 AND p.id = ANY($3::uuid[])`,
      [spaceId, record, [root, sub]],
    );
    expect(new Set(rows.map((row) => row.copy)).size).toBe(1);
    expect(rows.map((row) => row.project).sort()).toEqual([root, sub].sort());
    expect(await rowOf(otherSpace)).toEqual(untouched);
  });
});

describe("a removal while the step has yet to make the copy", () => {
  it.each(["before the step", "between the transactions of the step"])("leaves none: %s", async (when) => {
    const { spaceId, remove, settle } = await movedWithoutHealthStep();
    if (when === "before the step") {
      await remove();
      await settle();
    } else {
      await settle(remove);
    }
    expect(await everythingOf(spaceId)).not.toContain("Unsettled record");
    await drain();
    expect(await everythingOf(spaceId)).not.toContain("Unsettled record");
  });
});

describe("a job that stops and a way there and back", () => {
  it.each([2, 3, 4])("erases a purged original's copy after a stop behind commit %i of the job", async (commit) => {
    const scene = await newScene();
    const made = await copyItems(scene);
    const run = (on: Pool) =>
      runMemberlessContentWork(() =>
        runInTenant(scene.owner.tenantId, () =>
          handleSyncSharedCopyTask(on, { spaceId: scene.shared.spaceId, originalId: scene.record }),
        ),
      );
    await trash(scene.owner, scene.record);
    await scene.owner.world.run(() =>
      scene.owner.world.cp.purgeExpiredTrashSubtree(scene.record, new Date(Date.now() + 60_000)),
    );
    await clearQueue(adminPool);
    await run(stoppingAfterCommit(pool, commit)).catch(() => undefined);
    await run(pool);
    await drain();

    expect(await idsIn(scene.shared.spaceId, made)).toBe(0);
    expect(await spaceBytes(scene)).toEqual([]);
    const { rows } = await adminPool.query("SELECT 1 FROM shared_health_records WHERE tenant_id = $1", [
      scene.shared.spaceId,
    ]);
    expect(rows).toEqual([]);
  });

  it.each([1, 2, 3, 4, 5])("gives the same after a stop behind commit %i of the job", async (commit) => {
    const scene = await newScene();
    const made = await copyItems(scene);
    const stopped = () =>
      runMemberlessContentWork(() =>
        runInTenant(scene.owner.tenantId, () =>
          handleSyncSharedCopyTask(stoppingAfterCommit(pool, commit), {
            spaceId: scene.shared.spaceId,
            originalId: scene.record,
          }),
        ),
      ).catch(() => undefined);

    await bytesIn(scene.owner, scene.record, "xray.png", "image/png");
    await stopped();
    await update(scene.owner, "healthRecords", scene.record, { name: "Knee surgery, healed" });
    await drain();
    expect(await spaceBytes(scene)).toHaveLength(2);
    expect(await copyItems(scene)).toHaveLength(made.length + 1);

    const all = await copyItems(scene);
    await clearQueue(adminPool);
    await trash(scene.owner, scene.record);
    await stopped();
    await runMemberlessContentWork(() =>
      runInTenant(scene.owner.tenantId, () =>
        handleSyncSharedCopyTask(pool, { spaceId: scene.shared.spaceId, originalId: scene.record }),
      ),
    );
    await drain();
    await expectNoCopy(scene, all);
  });

  it("leaves the owner's record as it was after the sharing and its end", async () => {
    let before: string[] = [];
    let ids: string[] = [];
    const rows = async (owner: ShareOwner) => {
      const { rows } = await adminPool.query<{ line: string }>(
        `SELECT concat_ws(' ', id, database_id, properties, deleted_at) AS line FROM items
          WHERE tenant_id = $1 AND id = ANY($2::uuid[])
         UNION ALL
         SELECT concat_ws(' ', relation_definition_id, item_a, item_b) FROM item_relations
          WHERE tenant_id = $1 AND (item_a = ANY($2::uuid[]) OR item_b = ANY($2::uuid[]))
         ORDER BY line`,
        [owner.tenantId, ids],
      );
      return rows.map((row) => row.line);
    };
    const scene = await newScene(async (owner) => {
      const { rows: found } = await adminPool.query<{ id: string }>(
        `SELECT id FROM items WHERE tenant_id = $1
            AND (properties ->> 'name' IN ('Knee surgery', 'report.txt') OR properties ->> 'title' = 'Doctor')`,
        [owner.tenantId],
      );
      ids = found.map((row) => row.id);
      before = await rows(owner);
    });
    await runTransferStrictly(pool, (await endShare(pool, scene.owner, scene.root)).id);
    await drain();
    expect(ids).toHaveLength(3);
    expect(await rows(scene.owner)).toEqual(before);
  });
});

// A computed value keeps what it was computed from until its job runs, so no rollup may ever count a copy.
describe("a rollup over the health records of a shared project", () => {
  let scene: Scene;
  beforeAll(async () => {
    scene = await newScene();
  });

  const asOwner = <T>(work: () => Promise<T>) =>
    runInSpace(scene.shared.spaceId, { userId: scene.owner.userId, role: "owner" }, work);

  it.each(["projects", "tasks", "files"])("cannot be added to the %s of the space", async (moduleId) => {
    await expect(
      asOwner(() =>
        scene.space.cp.createProperty({
          databaseId: scene.space.databaseId(moduleId),
          key: "lastRecord",
          name: "Last record",
          type: "rollup",
          config: { relationPropertyKey: "healthRecords", aggregation: "count" },
        }),
      ),
    ).rejects.toMatchObject({ name: "SchemaLockedError" });
  });

  it.each(["healthRecords", "files"])(
    "cannot reach a copy from a database of the members through %s",
    async (moduleId) => {
      const { cp } = scene.space;
      const target = moduleId === "files" ? await copiedFile(scene) : scene.copy;
      const database = await asOwner(() => cp.createDatabase({ name: `Mine ${moduleId}` }));
      const { property } = await asOwner(() =>
        cp.createRelationProperty({
          sourceDatabaseId: database.id,
          key: "linked",
          name: "Linked",
          targetDatabaseId: scene.space.databaseId(moduleId),
        }),
      );
      const mine = await asOwner(() => cp.createItem({ databaseId: database.id, properties: {} }));
      await expect(
        asOwner(() =>
          cp.createRelation({ relationPropertyId: property.id, callerItemId: mine.id, targetItemId: target }),
        ),
      ).rejects.toMatchObject({ code: "health_record_locked" });
    },
  );
});

describe("a subproject moved out of the shared project", () => {
  it("takes its records' copies with it, however often the move is stopped", async () => {
    let onlySub = "";
    const scene = await newScene(async (owner, root) => {
      const { rows } = await adminPool.query<{ id: string }>(
        "SELECT id FROM items WHERE tenant_id = $1 AND properties ->> 'name' = 'Physio'",
        [owner.tenantId],
      );
      const sub = rows[0]!.id;
      onlySub = await item(owner, "healthRecords", { name: "Sprain" });
      await owner.world.link("healthRecords", "projects", onlySub, sub);
      const shown = await adminPool.query<{ id: string }>(
        "SELECT id FROM items WHERE tenant_id = $1 AND properties ->> 'name' = 'Knee surgery'",
        [owner.tenantId],
      );
      await owner.world.link("healthRecords", "projects", shown.rows[0]!.id, sub);
      const task = await item(owner, "tasks", { name: "Stretch" });
      await owner.world.link("tasks", "project", task, sub);
      await owner.world.run(() => writePageTextBlocks(pool, task, ["Slowly"]));
      expect(root).not.toBe(sub);
    });
    const { editor } = scene.shared;
    const theirs = await item(editor, "healthRecords", { name: "Editor allergy" });
    await bringIntoSharedProject(pool, editor.tenantId, {
      userId: editor.userId,
      projectId: scene.sub,
      itemId: theirs,
      dryRun: false,
    });
    await drain();
    const copyOf = async (tenantId: string, originalId: string) =>
      (
        await adminPool.query<{ id: string }>(
          "SELECT copy_id AS id FROM project_transfer_copies WHERE tenant_id = $1 AND original_id = $2",
          [tenantId, originalId],
        )
      ).rows[0]!.id;
    const gone = [await copyOf(scene.owner.tenantId, onlySub), await copyOf(editor.tenantId, theirs)];
    const editorRows = async () =>
      (await adminPool.query("SELECT * FROM items WHERE tenant_id = $1 AND id = $2", [editor.tenantId, theirs])).rows;
    const theirsBefore = await editorRows();

    const result = await runAsSystem("test", () =>
      moveItemToProject(pool, { userId: scene.owner.userId, itemId: scene.sub, projectId: null, dryRun: false }),
    );
    if (result.kind !== "transfer") throw new Error(`The move answered ${result.kind}`);
    for (let commits = 1; commits <= 8; commits += 1) {
      await adminPool.query("UPDATE project_transfers SET lease_until = NULL WHERE id = $1", [result.transferId]);
      await runTransfer(stoppingAfterCommit(pool, commits), result.transferId).catch(() => undefined);
    }
    await adminPool.query("UPDATE project_transfers SET lease_until = NULL WHERE id = $1", [result.transferId]);
    await runTransferStrictly(pool, result.transferId);
    await drain();

    expect(await idsIn(scene.shared.spaceId, gone)).toBe(0);
    const left = await adminPool.query(
      `SELECT item_id FROM docs WHERE tenant_id = $1 AND item_id = ANY($2::uuid[])
        UNION ALL SELECT item_id FROM item_search_index WHERE tenant_id = $1 AND item_id = ANY($2::uuid[])`,
      [scene.shared.spaceId, gone],
    );
    expect(left.rows).toEqual([]);
    expect(await idsIn(scene.shared.spaceId, [scene.copy])).toBe(1);
    const ordinary = async (tenantId: string, recordId: string) =>
      (
        await adminPool.query(
          "SELECT 1 FROM item_relations WHERE tenant_id = $1 AND (item_a, item_b) IN (($2, $3), ($3, $2))",
          [tenantId, recordId, scene.sub],
        )
      ).rowCount;
    expect(await ordinary(scene.owner.tenantId, onlySub)).toBe(1);
    expect(await ordinary(editor.tenantId, theirs)).toBe(0);
    expect(await projectLinks(editor, theirs, scene.sub)).toBe(0);
    expect(await editorRows()).toEqual(theirsBefore);
  });
});

describe("a subproject moved into another shared project", () => {
  it("leaves no copy of a record behind and shows the owner's record there, however often the move is stopped", async () => {
    let onlySub = "";
    const scene = await newScene(async (owner, root) => {
      const { rows } = await adminPool.query<{ id: string }>(
        "SELECT id FROM items WHERE tenant_id = $1 AND properties ->> 'name' = 'Physio'",
        [owner.tenantId],
      );
      const sub = rows[0]!.id;
      onlySub = await item(owner, "healthRecords", { name: "Sprain" });
      await owner.world.link("healthRecords", "projects", onlySub, sub);
      const shown = await adminPool.query<{ id: string }>(
        "SELECT id FROM items WHERE tenant_id = $1 AND properties ->> 'name' = 'Knee surgery'",
        [owner.tenantId],
      );
      await owner.world.link("healthRecords", "projects", shown.rows[0]!.id, sub);
      const task = await item(owner, "tasks", { name: "Stretch" });
      await owner.world.link("tasks", "project", task, sub);
      await owner.world.run(() => writePageTextBlocks(pool, task, ["Slowly"]));
      expect(root).not.toBe(sub);
    });
    const { editor } = scene.shared;
    const theirs = await item(editor, "healthRecords", { name: "Editor allergy" });
    await bringIntoSharedProject(pool, editor.tenantId, {
      userId: editor.userId,
      projectId: scene.sub,
      itemId: theirs,
      dryRun: false,
    });
    await drain();
    const copyOf = async (tenantId: string, originalId: string) =>
      (
        await adminPool.query<{ id: string }>(
          "SELECT copy_id AS id FROM project_transfer_copies WHERE tenant_id = $1 AND original_id = $2",
          [tenantId, originalId],
        )
      ).rows[0]!.id;
    const gone = [await copyOf(scene.owner.tenantId, onlySub), await copyOf(editor.tenantId, theirs)];
    const editorRows = async () =>
      (await adminPool.query("SELECT * FROM items WHERE tenant_id = $1 AND id = $2", [editor.tenantId, theirs])).rows;
    const theirsBefore = await editorRows();

    const orchard = await scene.owner.world.newProject({ name: "Orchard" });
    const second = await shareWithEditor(adminPool, pool, scene.owner, orchard);
    await drain();

    const result = await runAsSystem("test", () =>
      moveItemToProject(pool, { userId: scene.owner.userId, itemId: scene.sub, projectId: orchard, dryRun: false }),
    );
    if (result.kind !== "transfer") throw new Error(`The move answered ${result.kind}`);
    for (let commits = 1; commits <= 8; commits += 1) {
      await adminPool.query("UPDATE project_transfers SET lease_until = NULL WHERE id = $1", [result.transferId]);
      await runTransfer(stoppingAfterCommit(pool, commits), result.transferId).catch(() => undefined);
    }
    await adminPool.query("UPDATE project_transfers SET lease_until = NULL WHERE id = $1", [result.transferId]);
    await runTransferStrictly(pool, result.transferId);
    await drain();

    expect(await idsIn(scene.shared.spaceId, gone)).toBe(0);
    const left = await adminPool.query(
      `SELECT item_id FROM docs WHERE tenant_id = $1 AND item_id = ANY($2::uuid[])
        UNION ALL SELECT item_id FROM item_search_index WHERE tenant_id = $1 AND item_id = ANY($2::uuid[])`,
      [scene.shared.spaceId, gone],
    );
    expect(left.rows).toEqual([]);
    expect(await idsIn(scene.shared.spaceId, [scene.copy])).toBe(1);
    const shown = async (tenantId: string, originalId: string) =>
      (
        await adminPool.query(
          `SELECT 1 FROM project_transfer_copies c
             JOIN items i ON i.tenant_id = c.space_tenant_id AND i.id = c.copy_id
            WHERE c.tenant_id = $1 AND c.original_id = $2 AND c.space_tenant_id = $3`,
          [tenantId, originalId, second.spaceId],
        )
      ).rowCount;
    expect(await shown(scene.owner.tenantId, onlySub)).toBe(1);
    expect(await shown(editor.tenantId, theirs)).toBe(0);
    expect(await projectLinks(editor, theirs, scene.sub)).toBe(0);
    expect(await editorRows()).toEqual(theirsBefore);
  });
});

describe("the answer on copies of a shown record's files", () => {
  const answer = (owner: ShareOwner) =>
    listOwnSharedCopies(pool, { userId: owner.userId, personalTenantId: owner.tenantId });
  const filePairs = async (owner: ShareOwner, originalId: string) =>
    (await answer(owner)).filter((copy) => copy.originalId === originalId);
  const originals = async (owner: ShareOwner) => (await answer(owner)).map((copy) => copy.originalId);

  async function partCopyOf(scene: Scene, originalId: string): Promise<string> {
    const { rows } = await adminPool.query<{ item_id: string }>(
      "SELECT DISTINCT item_id FROM shared_health_record_items WHERE tenant_id = $1 AND source_item_id = $2",
      [scene.shared.spaceId, originalId],
    );
    expect(rows).toHaveLength(1);
    return rows[0]!.item_id;
  }

  const unlinkFile = (scene: Scene, recordId: string, fileId: string) =>
    scene.owner.world.run(async () => {
      const { cp } = scene.owner.world;
      const property = await cp.getPropertyByKey(scene.owner.world.databaseId("healthRecords"), "files");
      await cp.deleteRelation({ relationPropertyId: property!.id, callerItemId: recordId, targetItemId: fileId });
    });

  const bringRecord = (scene: Scene, itemId: string) =>
    bringIntoSharedProject(pool, scene.owner.tenantId, {
      userId: scene.owner.userId,
      projectId: scene.root,
      itemId,
      dryRun: false,
    });

  it("names each file of the record with its original, and no subpage", async () => {
    const scene = await newScene();

    expect(await filePairs(scene.owner, scene.file)).toEqual([
      {
        spaceId: scene.shared.spaceId,
        kind: "file",
        originalId: scene.file,
        copyId: await partCopyOf(scene, scene.file),
        projects: [],
      },
    ]);
    expect(await originals(scene.owner)).not.toContain(scene.subpage);
  });

  it("names a file of two records once, until the last of them is taken out", async () => {
    const scene = await newScene();
    const second = await item(scene.owner, "healthRecords", { name: "Second shown" });
    await scene.owner.world.link("healthRecords", "files", second, scene.file);
    await bringRecord(scene, second);
    await drain();
    const [secondPair] = await filePairs(scene.owner, second);
    expect(await filePairs(scene.owner, scene.file)).toHaveLength(1);

    await takeOffProject(scene, scene.root);
    await drain();
    expect(await filePairs(scene.owner, scene.file)).toHaveLength(1);

    await takeOffProject({ ...scene, copy: secondPair!.copyId }, scene.root);
    await drain();
    expect(await filePairs(scene.owner, scene.file)).toEqual([]);
  });

  it("follows the files of the original once the job ran", async () => {
    const scene = await newScene();
    const added = await bytesIn(scene.owner, scene.record, "xray.png", "image/png");
    await drain();
    expect(await filePairs(scene.owner, added)).toEqual([
      expect.objectContaining({ kind: "file", copyId: await partCopyOf(scene, added) }),
    ]);

    await unlinkFile(scene, scene.record, added);
    await drain();
    expect(await filePairs(scene.owner, added)).toEqual([]);
  });

  it("keeps the pair of a record taken out, without a project, and names none of its files", async () => {
    const scene = await newScene();
    await takeOffProject(scene, scene.root);
    await drain();

    expect(await filePairs(scene.owner, scene.record)).toEqual([
      expect.objectContaining({ kind: "healthRecord", projects: [] }),
    ]);
    expect(await filePairs(scene.owner, scene.file)).toEqual([]);
  });

  it.each([
    [
      "the person left the project",
      (scene: Scene) =>
        runInTenant(scene.shared.spaceId, () =>
          withTransaction(pool, (client) =>
            endMembership(client, scene.shared.spaceId, scene.shared.editor.userId, "removed"),
          ),
        ),
    ],
    [
      "the sharing ended",
      async (scene: Scene) => {
        const transfer = await endShare(pool, scene.owner, scene.root);
        await runTransferStrictly(pool, transfer.id);
      },
    ],
  ])("names neither the record nor its files after %s", async (label, end) => {
    const scene = await newScene();
    const who = label === "the person left the project" ? scene.shared.editor : scene.owner;
    let record = scene.record;
    let file = scene.file;
    if (who !== scene.owner) {
      record = await item(who, "healthRecords", { name: "Editor's" });
      file = await item(who, "files", { name: "Editor's scan" });
      await who.world.link("healthRecords", "files", record, file);
      await bringIntoSharedProject(pool, who.tenantId, {
        userId: who.userId,
        projectId: scene.root,
        itemId: record,
        dryRun: false,
      });
    }
    expect(await originals(who)).toEqual(expect.arrayContaining([record, file]));

    await end(scene);

    expect(await originals(who)).not.toContain(record);
    expect(await originals(who)).not.toContain(file);
  });

  it.each([
    ["the file", "files", (scene: Scene) => scene.file, (scene: Scene) => [scene.file]],
    ["the record", "healthRecords", (scene: Scene) => scene.record, (scene: Scene) => [scene.record, scene.file]],
  ])("does not name %s in the trash, before and after the job", async (_what, moduleId, trashed, gone) => {
    const scene = await newScene();
    expect(await originals(scene.owner)).toEqual(expect.arrayContaining(gone(scene)));

    await trash(scene.owner, trashed(scene), moduleId);
    for (const id of gone(scene)) expect(await originals(scene.owner)).not.toContain(id);
    await drain();
    for (const id of gone(scene)) expect(await originals(scene.owner)).not.toContain(id);
  });

  it("names a file the project had on its own before the record was shown by that copy alone", async () => {
    let file = "";
    const scene = await newScene(async (owner, root) => {
      file = await item(owner, "files", { name: "Plan.pdf" });
      await owner.world.link("files", "projects", file, root);
      // Used outside the project too, so the sharing copies it.
      await owner.world.link("tasks", "files", await item(owner, "tasks", { name: "Mine" }), file);
    });
    await scene.owner.world.link("healthRecords", "files", scene.record, file);
    await drain();

    const { rows } = await adminPool.query<{ copy_id: string }>(
      "SELECT copy_id FROM project_transfer_copies WHERE tenant_id = $1 AND kind = 'file' AND original_id = $2",
      [scene.owner.tenantId, file],
    );
    expect(await filePairs(scene.owner, file)).toEqual([expect.objectContaining({ copyId: rows[0]!.copy_id })]);
  });

  it("names both copies of a file the project got later, its own last", async () => {
    let file = "";
    const scene = await newScene(async (owner) => {
      // Without bytes: the move of a task refuses a file whose blob a copy of a record names.
      file = await item(owner, "files", { name: "Referral" });
      const { rows } = await adminPool.query<{ id: string }>(
        "SELECT id FROM items WHERE tenant_id = $1 AND properties ->> 'name' = 'Knee surgery'",
        [owner.tenantId],
      );
      await owner.world.link("healthRecords", "files", rows[0]!.id, file);
    });
    const task = await item(scene.owner, "tasks", { name: "Read the referral" });
    await scene.owner.world.link("tasks", "files", task, file);

    const moved = await runAsSystem("test", () =>
      moveItemToProject(pool, { userId: scene.owner.userId, itemId: task, projectId: scene.root, dryRun: false }),
    );
    if (moved.kind === "transfer") await runTransferStrictly(pool, moved.transferId);
    await drain();

    const { rows } = await adminPool.query<{ copy_id: string }>(
      "SELECT copy_id FROM project_transfer_copies WHERE tenant_id = $1 AND kind = 'file' AND original_id = $2",
      [scene.owner.tenantId, file],
    );
    expect((await filePairs(scene.owner, file)).map((copy) => copy.copyId)).toEqual([
      await partCopyOf(scene, file),
      rows[0]!.copy_id,
    ]);
  });
});
