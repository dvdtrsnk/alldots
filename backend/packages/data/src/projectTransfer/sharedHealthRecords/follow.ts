// Brings the copy of one health record up to its original, or erases it: the job `syncSharedCopy` for this kind, also run
// at once by the request that brings a record in. It works in the tenant of the person and in the space, under the
// space's tenant row and the membership, then the row of the record, and only the step and that request make one.
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { filenameFromStorageKey } from "../../blobs/blobMetadata.js";
import { deleteErasedBlob } from "../../blobs/blobsStore.js";
import { openBlobFromRoots, primaryRootForBlob } from "../../blobs/openBlobFromRoots.js";
import { withTransaction } from "../../db/pool.js";
import { ensurePagesDatabase } from "../../docs/pagesDatabase.js";
import {
  FILES_MODULE_ID,
  HEALTH_RECORDS_MODULE_ID,
  PROJECTS_MODULE_ID,
  TASKS_MODULE_ID,
} from "../../seed/tenDatabaseKeys.js";
import { enqueueItemSearchReindex } from "../../search/itemSearchFanout.js";
import { publishSyncReset } from "../../sync/syncChangeLog.js";
import { lockActiveMembership, type MembershipRole } from "../../tenancy/membershipsStore.js";
import { adoptBlobs, type SourceBlob } from "../blobReferences.js";
import { addUsedOptions } from "../copyRecord.js";
import { listCopies } from "../copiesStore.js";
import { withinBothTenants, type InTenant } from "../moveBetweenOwnTenants.js";
import { deleteDoc, insertDoc } from "../pageDocs.js";
import { readSystemSchema, requireDatabaseId, requireDefinition, type SystemSchema } from "../systemSchema.js";
import { transferStorages, type TransferStorages } from "../transferStorage.js";
import { lockRecordBytes } from "./bytesJob.js";
import { presentCopyPage } from "./copyPage.js";
import { enqueueByteDeletion, eraseCopies, eraseItems, removeUnusedOptions } from "./erase.js";
import { readRecordOriginal, type RecordOriginal, type SourceFile } from "./readOriginal.js";
import { asHealthCopyWriter } from "./scope.js";
import * as store from "./store.js";

/** How often one run copies files that appeared while it was copying. */
const ATTEMPTS = 4;

export interface RecordRef {
  spaceId: string;
  personalTenantId: string;
  userId: string;
  originalId: string;
}

/**
 * The role of the person in a space that is `active`, both held to the end of the transaction; `null` otherwise. The
 * space's tenant row first, as the move back locks it first.
 */
export async function lockSharing(client: PoolClient, spaceId: string, userId: string): Promise<MembershipRole | null> {
  const { rows } = await client.query(
    "SELECT 1 FROM tenants WHERE id = $1 AND kind = 'space' AND status = 'active' FOR SHARE",
    [spaceId],
  );
  if (rows.length === 0) return null;
  return (await lockActiveMembership(client, spaceId, userId))?.role ?? null;
}

/** A file whose bytes are not at the key reserved for them yet. */
interface Missing {
  itemId: string;
  recordItemId: string;
  blob: SourceBlob;
  primary: "files" | "mailAttachments";
  storageKey: string;
}

export async function followHealthRecord(
  pool: Pool,
  ref: RecordRef,
  storages: TransferStorages = transferStorages(),
): Promise<void> {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    const missing = await runDetachedAsSystem("shared-health", () =>
      withinBothTenants(pool, (client, inTenant) => followOnce(client, inTenant, ref, storages)),
    );
    if (missing.length === 0) return;
    for (const file of missing) await runDetachedAsSystem("shared-health", () => copyBytes(pool, ref, file, storages));
  }
  throw new Error("The files of a health record kept changing while they were copied");
}

async function followOnce(
  client: PoolClient,
  inTenant: InTenant,
  ref: RecordRef,
  storages: TransferStorages,
): Promise<Missing[]> {
  const { spaceId, personalTenantId, userId, originalId } = ref;
  const role = await lockSharing(client, spaceId, userId);
  // Before the record's row, as a trash of a project takes the project first and the records after it.
  await inTenant(spaceId, () => lockProjects(client));
  const record = await inTenant(spaceId, () => store.lockRecordOfSource(client, userId, originalId));
  const [row] = await inTenant(personalTenantId, () =>
    store.lockShownRows(client, { spaceTenantId: spaceId, originalId }),
  );
  const forget = async () => {
    await inTenant(personalTenantId, async () => {
      await store.deleteRecordProjectLinks(client, spaceId, originalId);
      if (row) await store.deleteShownRow(client, spaceId, originalId);
    });
  };
  if (!record) {
    if (role === null && row) await forget();
    return [];
  }
  const erase = async () => inTenant(spaceId, () => eraseCopies(client, [record.itemId]));
  const drop = async () => {
    await erase();
    await inTenant(spaceId, () => store.deleteRecord(client, record.itemId));
  };

  // A removal by somebody else reaches the person's own tenant here.
  if (record.removed) {
    await forget();
    await drop();
    return [];
  }
  const removed = new Set(record.removedProjectIds);
  if (row && removed.size > 0) {
    row.shownProjectIds = row.shownProjectIds.filter((id) => !removed.has(id));
    await inTenant(personalTenantId, async () => {
      await store.deleteRecordProjectLinks(client, spaceId, originalId, [...removed]);
      await store.saveShownRow(client, row);
    });
    await inTenant(spaceId, () => store.setRecordState(client, record.itemId, { removedProjectIds: [] }));
  }
  if (role === null) return [];
  if (!row || row.shownProjectIds.length === 0) {
    if (row) await forget();
    await drop();
    return [];
  }

  const original = await inTenant(personalTenantId, () => readRecordOriginal(client, originalId));
  if (original.state === "gone") {
    await forget();
    await drop();
    return [];
  }
  if (original.state === "trashed") {
    await erase();
    await inTenant(spaceId, () => store.setRecordState(client, record.itemId, { suspended: true }));
    return [];
  }
  const projectIds = await inTenant(spaceId, () => listLiveProjects(client, row.shownProjectIds));
  if (projectIds.length === 0) {
    await erase();
    await inTenant(spaceId, () => store.setRecordState(client, record.itemId, { suspended: false }));
    return [];
  }

  const { ownFiles, linkedTaskIds, blobSources } = await inTenant(personalTenantId, async () => ({
    ownFiles: await listCopies(client, spaceId, "file"),
    linkedTaskIds: await store.listLinkedTaskIds(client, spaceId, originalId),
    blobSources: await locateBlobs(client, original.files),
  }));
  const run: Run = {
    client,
    ref,
    copyId: record.itemId,
    original,
    ownFiles,
    primaries: blobSources,
    storages,
  };
  const made = await inTenant(spaceId, () => hasCopy(client, record.itemId));
  const missing = await inTenant(spaceId, () => reserveFiles(run));
  if (missing.length > 0) return missing;
  await inTenant(spaceId, () =>
    writeCopy(run, {
      projectIds,
      // A copy that is made anew takes every link of the person; one that is there only what changed since.
      taskIds: made ? linkedTaskIds.filter((id) => !row.linkedTaskIds.includes(id)) : linkedTaskIds,
      unlinkedTaskIds: row.linkedTaskIds.filter((id) => !linkedTaskIds.includes(id)),
    }),
  );
  await inTenant(personalTenantId, () => store.saveShownRow(client, { ...row, linkedTaskIds }));
  await inTenant(spaceId, () => store.setRecordState(client, record.itemId, { suspended: false }));
  return [];
}

async function lockProjects(client: PoolClient): Promise<void> {
  await client.query(
    `SELECT 1 FROM items i JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id
      WHERE i.tenant_id = app_tenant_default() AND d.system AND d.owner_module_id = $1
      ORDER BY i.id FOR SHARE OF i`,
    [PROJECTS_MODULE_ID],
  );
}

/** Whether the record's copy is there. */
async function hasCopy(client: PoolClient, copyId: string): Promise<boolean> {
  const { rows } = await client.query("SELECT 1 FROM items WHERE tenant_id = app_tenant_default() AND id = $1", [
    copyId,
  ]);
  return rows.length > 0;
}

async function listLiveProjects(client: PoolClient, projectIds: readonly string[]): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT i.id FROM items i JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id
      WHERE i.tenant_id = app_tenant_default() AND i.id = ANY($1::uuid[]) AND i.deleted_at IS NULL
        AND d.system AND d.owner_module_id = $2
      ORDER BY i.id FOR SHARE OF i`,
    [projectIds, PROJECTS_MODULE_ID],
  );
  return rows.map((row) => row.id);
}

async function locateBlobs(
  client: PoolClient,
  files: readonly SourceFile[],
): Promise<Map<string, "files" | "mailAttachments">> {
  const roots = new Map<string, "files" | "mailAttachments">();
  for (const { blob } of files.flatMap((file) => file.blobs)) {
    roots.set(blob.id, await primaryRootForBlob(client, blob.id));
  }
  return roots;
}

interface Run {
  client: PoolClient;
  ref: RecordRef;
  copyId: string;
  original: Extract<RecordOriginal, { state: "live" }>;
  /** The files the project has on its own that are copies of the person's, by original. */
  ownFiles: ReadonlyMap<string, string>;
  primaries: ReadonlyMap<string, "files" | "mailAttachments">;
  storages: TransferStorages;
}

/** The items of the space among `ids` that are no copy of a record. */
async function listOwnItems(client: PoolClient, ids: readonly string[]): Promise<Set<string>> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items
      WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND deleted_at IS NULL AND NOT is_health_copy(id)`,
    [ids],
  );
  return new Set(rows.map((row) => row.id));
}

/** The copy item of each file of the original that the project does not have on its own. */
async function fileParts(run: Run) {
  const { client, ref, original, ownFiles } = run;
  const own = await listOwnItems(client, [...ownFiles.values()]);
  const parts = await store.listParts(client, ref.userId);
  return original.files.map((file) => {
    const projects = ownFiles.get(file.id);
    if (projects !== undefined && own.has(projects)) return { file, itemId: projects, own: true as const, parts };
    const existing = parts.filter((part) => part.sourceItemId === file.id);
    const mine = existing.find((part) => part.recordItemId === run.copyId) ?? existing[0];
    return { file, itemId: mine?.itemId ?? randomUUID(), own: false as const, parts, mine };
  });
}

/** Whether the copy item's blob holds the bytes of `source`. */
async function holdsSource(
  client: PoolClient,
  itemId: string,
  key: string,
  source: SourceBlob,
  storageKey: string | null,
): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT 1 FROM items i JOIN blobs b ON b.tenant_id = i.tenant_id AND b.id::text = lower(i.properties -> $2 ->> 'blobId')
      WHERE i.tenant_id = app_tenant_default() AND i.id = $1 AND (b.content_hash = $3 OR b.storage_key = $4)`,
    [itemId, key, source.contentHash, storageKey],
  );
  return rows.length > 0;
}

/** Writes the rows of the file copies with the keys their bytes go to; returns those whose bytes are not there. */
async function reserveFiles(run: Run): Promise<Missing[]> {
  const { client, ref, copyId, storages } = run;
  const missing: Missing[] = [];
  for (const plan of await fileParts(run)) {
    if (plan.own) continue;
    const file = plan.file.blobs[0];
    const source = file?.blob;
    const kept = plan.mine?.sourceBlobId === source?.id ? (plan.mine?.storageKey ?? null) : null;
    const held = file ? await holdsSource(client, plan.itemId, file.key, file.blob, kept) : true;
    const storageKey = !source ? null : (kept ?? (held ? null : copyKey(ref.spaceId, source.storageKey)));
    const previous = plan.mine?.recordItemId === copyId ? plan.mine.storageKey : null;
    // Bytes of a reservation that is given up; the job keeps them when a blob names the key.
    if (previous !== null && previous !== storageKey) {
      await enqueueByteDeletion(client, { recordItemIds: [copyId], storageKeys: [previous] });
    }
    await store.savePart(client, {
      itemId: plan.itemId,
      recordItemId: copyId,
      sourceItemId: plan.file.id,
      sourceBlobId: storageKey === null ? null : (source?.id ?? null),
      storageKey,
    });
    if (held || !source || storageKey === null) continue;
    if ((await storages.files.size(storageKey)) === source.byteSize) continue;
    missing.push({
      itemId: plan.itemId,
      recordItemId: copyId,
      blob: source,
      primary: run.primaries.get(source.id) ?? "files",
      storageKey,
    });
  }
  return missing;
}

function copyKey(spaceId: string, sourceKey: string): string {
  const segments = sourceKey.split("/");
  const name = filenameFromStorageKey(sourceKey) ?? segments.at(-1) ?? "file";
  return `${spaceId}/${segments[1] ?? "files"}/${randomUUID()}-${name}`;
}

/** Copies one file's bytes while the record's row for it is there, under the lock the deletion of bytes waits for. */
async function copyBytes(pool: Pool, ref: RecordRef, file: Missing, storages: TransferStorages): Promise<void> {
  const bytes = await runInTenant(ref.personalTenantId, () =>
    openBlobFromRoots({
      primary: storages[file.primary],
      alternate: storages[file.primary === "files" ? "mailAttachments" : "files"],
      storageKey: file.blob.storageKey,
    }),
  );
  if (!bytes) throw new Error("The bytes of a file of a health record are missing");
  try {
    await runInTenant(ref.spaceId, () =>
      withTransaction(pool, async (client) => {
        await lockRecordBytes(client, file.recordItemId, "shared");
        const reserved = await client.query(
          `SELECT 1 FROM shared_health_record_items
            WHERE tenant_id = app_tenant_default() AND item_id = $1 AND record_item_id = $2 AND storage_key = $3`,
          [file.itemId, file.recordItemId, file.storageKey],
        );
        if (reserved.rows.length === 0) return;
        const written = await storages.files.writeDurably(file.storageKey, bytes);
        if (written.byteSize !== file.blob.byteSize) throw new Error("The copy of a blob does not match its row");
      }),
    );
  } finally {
    bytes.destroy();
  }
}

/** Writes what of the copy differs from the original, and tells the devices when anything did. */
async function writeCopy(
  run: Run,
  links: { projectIds: readonly string[]; taskIds: readonly string[]; unlinkedTaskIds: readonly string[] },
): Promise<void> {
  const { client, copyId, original } = run;
  const schema = await readSystemSchema(client);
  await asHealthCopyWriter(client, async () => {
    const changed = { any: false };
    await addUsedOptions(client, schema, original.options);
    await upsertItem(run, changed, {
      id: copyId,
      databaseId: requireDatabaseId(schema, HEALTH_RECORDS_MODULE_ID),
      properties: knownValues(schema, HEALTH_RECORDS_MODULE_ID, original.values),
    });
    const fileIds = await writeFiles(run, schema, changed);
    const pageIds = await writePages(run, changed);
    await dropLeftParts(run, changed, [
      ...original.files.map((file) => file.id),
      ...original.pages.slice(1).map((page) => page.itemId),
    ]);
    await writeEdges(client, schema, copyId, { ...links, fileIds }, changed);
    if (!changed.any) return;
    await removeUnusedOptions(client);
    for (const itemId of [copyId, ...fileIds, ...pageIds]) {
      await enqueueItemSearchReindex(client, { kind: "item", itemId });
    }
    await publishSyncReset(client);
  });
}

function knownValues(schema: SystemSchema, databaseKey: string, values: Readonly<Record<string, unknown>>) {
  return Object.fromEntries(Object.entries(values).filter(([key]) => schema.properties.has(`${databaseKey}.${key}`)));
}

async function upsertItem(
  run: Run,
  changed: { any: boolean },
  item: { id: string; databaseId: string; properties: Record<string, unknown> },
): Promise<void> {
  const values = [item.id, item.databaseId, JSON.stringify(item.properties), run.ref.userId];
  const updated = await run.client.query(
    `INSERT INTO items (id, database_id, properties, computed, created_by, last_edited_by)
     VALUES ($1, $2, $3::jsonb, '{}', $4, $4)
     ON CONFLICT (id) DO UPDATE
        SET properties = EXCLUDED.properties, version = items.version + 1, updated_at = now()
      WHERE items.properties IS DISTINCT FROM EXCLUDED.properties`,
    values,
  );
  if ((updated.rowCount ?? 0) > 0) changed.any = true;
}

/** Returns the ids of the items the files of the copy are. */
async function writeFiles(run: Run, schema: SystemSchema, changed: { any: boolean }): Promise<string[]> {
  const { client, copyId } = run;
  const databaseId = requireDatabaseId(schema, FILES_MODULE_ID);
  const ids: string[] = [];
  for (const plan of await fileParts(run)) {
    ids.push(plan.itemId);
    if (plan.own) continue;
    const source = plan.file.blobs[0];
    const properties = knownValues(schema, FILES_MODULE_ID, plan.file.properties);
    let replaced: string | null = null;
    if (source) {
      const { rows } = await client.query<{ properties: Record<string, unknown> }>(
        "SELECT properties FROM items WHERE tenant_id = app_tenant_default() AND id = $1",
        [plan.itemId],
      );
      const current = blobIdOf(rows[0]?.properties[source.key]);
      const storageKey = plan.mine?.storageKey ?? null;
      let blobId = current;
      if (current === null || !(await holdsSource(client, plan.itemId, source.key, source.blob, storageKey))) {
        if (storageKey === null) throw new Error("A file of a record has no key");
        const newBlobId = randomUUID();
        const adopted = await adoptBlobs(
          client,
          [source.blob],
          new Map([
            [
              source.blob.id,
              {
                oldBlobId: source.blob.id,
                newBlobId,
                storageKey,
                contentHash: source.blob.contentHash ?? "",
                byteSize: source.blob.byteSize,
              },
            ],
          ]),
        );
        blobId = adopted.get(source.blob.id) ?? null;
        replaced = current;
        // The space has these bytes already, so the copy of them is of no use.
        if (blobId !== newBlobId) {
          await enqueueByteDeletion(client, { recordItemIds: [copyId], storageKeys: [storageKey] });
        }
      }
      const value = properties[source.key];
      if (typeof value === "object" && value !== null) properties[source.key] = { ...value, blobId };
    }
    await upsertItem(run, changed, { id: plan.itemId, databaseId, properties });
    if (replaced !== null) {
      const key = await deleteErasedBlob(client, replaced);
      if (key !== null) await enqueueByteDeletion(client, { recordItemIds: [copyId], storageKeys: [key] });
    }
  }
  return ids;
}

function blobIdOf(value: unknown): string | null {
  return typeof value === "object" && value !== null && "blobId" in value && typeof value.blobId === "string"
    ? value.blobId
    : null;
}

/** Returns the ids of the subpages of the copy, after their pages and the record's are what the original's are. */
async function writePages(run: Run, changed: { any: boolean }): Promise<string[]> {
  const { client, ref, copyId, original } = run;
  const subpages = original.pages.slice(1);
  const parts = await store.listParts(client, ref.userId);
  const copies = new Map<string, string>([[ref.originalId, copyId]]);
  for (const page of subpages) {
    const part = parts.find((part) => part.sourceItemId === page.itemId && part.recordItemId === copyId);
    copies.set(page.itemId, part?.itemId ?? randomUUID());
  }
  const databaseId = subpages.length === 0 ? null : (await ensurePagesDatabase(client)).id;
  for (const page of subpages) {
    const id = copies.get(page.itemId);
    const parent = page.parentId === null ? undefined : copies.get(page.parentId);
    if (id === undefined || parent === undefined || databaseId === null) continue;
    await store.savePart(client, {
      itemId: id,
      recordItemId: copyId,
      sourceItemId: page.itemId,
      sourceBlobId: null,
      storageKey: null,
    });
    await upsertItem(run, changed, {
      id,
      databaseId,
      properties: { title: page.title ?? "", parentItemId: parent },
    });
  }
  for (const page of original.pages) {
    const id = copies.get(page.itemId);
    if (id !== undefined) await writePage(run, changed, id, page.state, copies);
  }
  return subpages.flatMap((page) => copies.get(page.itemId) ?? []);
}

/** Replaces the whole document, so nothing deleted in the original stays in the copy's history. */
async function writePage(
  run: Run,
  changed: { any: boolean },
  itemId: string,
  state: Uint8Array | null,
  copies: ReadonlyMap<string, string>,
): Promise<void> {
  const { client } = run;
  const content = await presentCopyPage(client, state, copies);
  const { rows } = await client.query<{ id: string; state: Buffer | null }>(
    `SELECT d.id, s.state FROM docs d LEFT JOIN doc_snapshots s ON s.tenant_id = d.tenant_id AND s.doc_id = d.id
      WHERE d.tenant_id = app_tenant_default() AND d.item_id = $1`,
    [itemId],
  );
  const current = rows[0];
  if (current?.state?.equals(content.state)) return;
  if (current) await deleteDoc(client, current.id);
  await insertDoc(client, {
    id: randomUUID(),
    itemId,
    attached: true,
    source: { kind: "page", createdAt: new Date().toISOString(), lastEditedAt: null, lastEditedBy: null },
    lastEditedByUser: null,
    content,
  });
  changed.any = true;
}

/** Takes away the files and subpages the original no longer has. */
async function dropLeftParts(run: Run, changed: { any: boolean }, sourceIds: readonly string[]): Promise<void> {
  const { client, ref, copyId } = run;
  const still = new Set(sourceIds);
  const parts = await store.listParts(client, ref.userId);
  for (const part of parts) {
    if (part.recordItemId !== copyId || still.has(part.sourceItemId)) continue;
    await store.deletePart(client, part.itemId, copyId);
    changed.any = true;
    if (parts.some((other) => other.itemId === part.itemId && other.recordItemId !== copyId)) continue;
    const { storageKeys: keys } = await eraseItems(client, [part.itemId]);
    await enqueueByteDeletion(client, {
      recordItemIds: [copyId],
      storageKeys: part.storageKey === null ? keys : [...new Set([...keys, part.storageKey])],
    });
  }
}

/**
 * The edges of the copy: to the live projects it is shown at, to its files, and to the tasks the person linked; one the
 * person has unlinked goes. A link a member made to a task stays.
 */
async function writeEdges(
  client: PoolClient,
  schema: SystemSchema,
  copyId: string,
  links: {
    projectIds: readonly string[];
    fileIds: readonly string[];
    taskIds: readonly string[];
    unlinkedTaskIds: readonly string[];
  },
  changed: { any: boolean },
): Promise<void> {
  for (const [relation, targets, exact] of [
    ["healthRecords.projects", links.projectIds, true],
    ["healthRecords.files", links.fileIds, true],
    ["healthRecords.tasks", links.taskIds, false],
  ] as const) {
    const definition = requireDefinition(schema, relation);
    const [mine, theirs] = definition.side === "a" ? ["item_a", "item_b"] : ["item_b", "item_a"];
    // The names of the two columns are what is interpolated.
    if (exact) {
      const gone = await client.query(
        `DELETE FROM item_relations
          WHERE tenant_id = app_tenant_default() AND relation_definition_id = $1 AND ${mine} = $2
            AND ${theirs} <> ALL($3::uuid[])`,
        [definition.id, copyId, targets],
      );
      if ((gone.rowCount ?? 0) > 0) changed.any = true;
    }
    if (relation === "healthRecords.tasks" && links.unlinkedTaskIds.length > 0) {
      const unlinked = await client.query(
        `DELETE FROM item_relations
          WHERE tenant_id = app_tenant_default() AND relation_definition_id = $1 AND ${mine} = $2
            AND ${theirs} = ANY($3::uuid[])`,
        [definition.id, copyId, links.unlinkedTaskIds],
      );
      if ((unlinked.rowCount ?? 0) > 0) changed.any = true;
    }
    const added = await client.query(
      `INSERT INTO item_relations (relation_definition_id, ${mine}, ${theirs})
       SELECT $1, $2, i.id FROM items i
         JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id
        WHERE i.tenant_id = app_tenant_default() AND i.id = ANY($3::uuid[]) AND i.deleted_at IS NULL
          AND ($4::text IS NULL OR d.owner_module_id = $4)
          AND NOT EXISTS (SELECT 1 FROM item_relations e WHERE e.tenant_id = i.tenant_id
                AND e.relation_definition_id = $1 AND e.${mine} = $2 AND e.${theirs} = i.id)`,
      [definition.id, copyId, targets, relation === "healthRecords.tasks" ? TASKS_MODULE_ID : null],
    );
    if ((added.rowCount ?? 0) > 0) changed.any = true;
  }
}
