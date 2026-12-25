import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { deleteBlocks, readPageBlocks } from "@alldots/block-model";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { runAsSystem, runInSpace, runInTenant, runMemberlessContentWork } from "@alldots/shared";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertAgentDatabaseAccess } from "../agentGrants/agentDatabaseAccess.js";
import { setAgentDatabaseGrant } from "../agentGrants/agentDatabaseGrantsAdminStore.js";
import { sensitiveSourceDatabaseIds } from "../agentGrants/inheritedSensitivity.js";
import { createBlob, tenantBlobStorageKey } from "../blobs/blobsStore.js";
import { LocalFsBlobStorageWriter } from "../mail/blobStorage.js";
import { withTransaction } from "../db/pool.js";
import { mutateDoc } from "../docs/docPersistence.js";
import { getOrCreateDoc } from "../docs/docsStore.js";
import { createSubpageWithClient } from "../docs/pageOperations.js";
import { removePointerEdge, writePointerEdge } from "../projectTransfer/pointerEdges.js";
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
  newShareOwner,
  queuedJobs,
  runTransferStrictly,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { createCreateTranscriptionRouteHandler } from "../transcription/transcriptionRouteHandlers.js";
import { stoppingAfterCommit } from "../testSupport/lostConnection.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { deleteAccountAsAdmin } from "../tenancy/deleteAccount.js";
import { activateMembership, endMembership } from "../tenancy/membershipsStore.js";
import { handleTenantExportTask } from "../tenancy/tenantExportJob.js";
import { requestTenantExport } from "../tenancy/tenantExportsStore.js";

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
}

/** Runs the jobs that follow originals and delete bytes, as the worker does, until none is left. */
async function drain(): Promise<void> {
  for (;;) {
    const jobs = (await queuedJobs(adminPool)).filter(
      (job) => job.task === CORE_TASK_NAMES.SYNC_SHARED_COPY || job.task === CORE_TASK_NAMES.DELETE_SHARED_HEALTH_BYTES,
    );
    await clearQueue(adminPool);
    if (jobs.length === 0) return;
    for (const job of jobs) {
      const tenantId = job.tenantId;
      if (tenantId === null) throw new Error("A job of a copy has a tenant");
      const handler =
        job.task === CORE_TASK_NAMES.SYNC_SHARED_COPY ? handleSyncSharedCopyTask : handleDeleteSharedHealthBytesTask;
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

  await item(owner, "healthRecords", { name: PLANTED.otherRecord });
  const taskOnly = await item(owner, "healthRecords", { name: PLANTED.taskOnlyRecord });
  await owner.world.link("tasks", "healthRecords", task, taskOnly);

  const subpage = await owner.world.run(async () => {
    await writePageTextBlocks(pool, record, ["Keep the leg up", PLANTED.erasedBefore]);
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
  return { owner, shared, space: await spaceWorld(pool, shared), root, sub, record, file, subpage, task, copy, other };
}

/** Every row of every table of the tenant, binary columns read as text. */
async function everythingOf(tenantId: string): Promise<string> {
  const { rows: tables } = await adminPool.query<{ name: string }>(
    `SELECT table_name AS name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'tenant_id'`,
  );
  const found: string[] = [];
  for (const { name } of tables) {
    const { rows } = await adminPool.query<Record<string, unknown>>(`SELECT * FROM "${name}" WHERE tenant_id = $1`, [
      tenantId,
    ]);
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
    "SELECT item_id FROM shared_health_record_items WHERE tenant_id = $1",
    [scene.shared.spaceId],
  );
  return [scene.copy, ...rows.map((row) => row.item_id)];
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
  ])("when %s", async (_what, end) => {
    const scene = await newScene();
    const made = await copyItems(scene);
    expect(made).toHaveLength(3);
    await end(scene);
    await drain();
    await expectNoCopy(scene, made);
  });

  it("when the sharing ends, and the owner has the record once with the task a member linked", async () => {
    const scene = await newScene();
    const made = await copyItems(scene);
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
    const transfer = await endShare(pool, scene.owner, scene.root);
    await runTransferStrictly(pool, transfer.id);
    await drain();
    expect(await idsIn(scene.owner.tenantId, made)).toBe(0);
    const { rows } = await adminPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM item_relations
        WHERE tenant_id = $1 AND (item_a, item_b) IN (($2, $3), ($3, $2))`,
      [scene.owner.tenantId, task, scene.record],
    );
    expect(rows[0]!.n).toBe(1);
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

  it("is refused to a viewer", async () => {
    const viewer = await newShareOwner(adminPool, pool);
    await runInTenant(scene.shared.spaceId, () =>
      withTransaction(pool, (client) => activateMembership(client, scene.shared.spaceId, viewer.userId, "viewer")),
    );
    const record = await item(viewer, "healthRecords", { name: "Viewer record" });
    await expect(bring(viewer.userId, viewer.tenantId, record, false)).rejects.toMatchObject({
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

  it("erases what a member brought to every space in the transaction that deletes their account", async () => {
    const scene = await newScene();
    const { editor } = scene.shared;
    const second = await shareWithEditor(adminPool, pool, scene.owner, scene.other, editor);
    await drain();
    const own = await item(editor, "healthRecords", { name: "Editor allergy" });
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

    await runAsSystem("test account erasure", () =>
      deleteAccountAsAdmin(pool, { actorUserId: scene.owner.userId, targetUserId: editor.userId }),
    );

    // Before any job, and so before the row of the account can go.
    for (const [spaceId] of spaces) {
      const held = await everythingOf(spaceId);
      expect(held).not.toContain("Editor allergy");
      expect(held).toContain("Knee surgery");
    }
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

const trash = (owner: ShareOwner, itemId: string) =>
  owner.world.run(() => owner.world.cp.softDeleteItem(owner.world.databaseId("healthRecords"), itemId));

const takeOffProject = (scene: Scene, projectId: string) =>
  asEditor(scene.shared, async () => {
    const property = await scene.space.cp.getPropertyByKey(scene.space.databaseId("healthRecords"), "projects");
    await scene.space.cp.deleteRelation({
      relationPropertyId: property!.id,
      callerItemId: scene.copy,
      targetItemId: projectId,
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
    const file = (await copyItems(scene)).find((id) => id !== scene.copy)!;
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

describe("a job that stops and a way there and back", () => {
  it.each([1, 2, 3])("gives the same after a stop behind commit %i of the job", async (commit) => {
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
      const target = moduleId === "files" ? (await copyItems(scene))[1]! : scene.copy;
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
