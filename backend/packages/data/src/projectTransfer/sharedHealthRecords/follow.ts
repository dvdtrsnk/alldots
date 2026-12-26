// Brings the copy of one health record up to its original, or erases it: the job `syncSharedCopy` for this kind, also run
// at once by the request that brings a record in and by the one that takes a link of the person away. No transaction
// writes two tenants: the space names the record and its revision, the person's tenant takes the removals written there
// and says what the record is, and the space writes the copy only if the revision is still the one read.
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { filenameFromStorageKey } from "../../blobs/blobMetadata.js";
import { deleteErasedBlob } from "../../blobs/blobsStore.js";
import { openBlobFromRoots, primaryRootForBlob } from "../../blobs/openBlobFromRoots.js";
import { spaceReadOnlyError, withTransaction } from "../../db/pool.js";
import { NotFoundError } from "../../errors.js";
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
import { withSpaceOptions } from "../copyRecord.js";
import { listCopies } from "../copiesStore.js";
import { deleteDoc, enqueuePageText, insertDoc } from "../pageDocs.js";
import { deleteRecordProjectLinks, insertPersonalSpaceLinkIfAbsent } from "../personalSpaceLinksStore.js";
import { readSystemSchema, requireDatabaseId, requireDefinition, type SystemSchema } from "../systemSchema.js";
import { transferStorages, type TransferStorages } from "../transferStorage.js";
import { enqueueSharedCopySync } from "../sharedCopyQueue.js";
import { lockRecordBytes } from "./bytesJob.js";
import { presentCopyPage } from "./copyPage.js";
import { enqueueByteDeletion, eraseCopies, eraseItems, removeUnusedOptions } from "./erase.js";
import { readRecordOriginal, type RecordOriginal, type SourceFile } from "./readOriginal.js";
import { asHealthCopyWriter, inOwnTransaction } from "./scope.js";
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

/**
 * For work that is not done while the space takes nothing of the person: a step that makes its rows, a removal that its
 * copy has to lose.
 */
export async function requireSharing(client: PoolClient, spaceId: string, userId: string): Promise<void> {
  if ((await lockSharing(client, spaceId, userId)) === null) {
    throw new NotFoundError(`The space ${spaceId} takes no health record of the person`);
  }
}

/** A file whose bytes are not at the key reserved for them yet. */
interface Missing {
  itemId: string;
  recordItemId: string;
  blob: SourceBlob;
  primary: "files" | "mailAttachments";
  storageKey: string;
}

/**
 * With `consentTo` the run is the person's say that the record is shown at that project, written into their tenant by the
 * first attempt only, and again should the space's row go while the run lasts. Returns the id of the copy, `null` when
 * the space has no row of the record.
 */
export async function followHealthRecord(
  pool: Pool,
  ref: RecordRef,
  storages: TransferStorages = transferStorages(),
  consentTo?: string,
): Promise<string | null> {
  let consent = consentTo;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    const { record, seen } = await readBoth(pool, ref, consent);
    consent = undefined;
    // A run that read the person's tenant before the say took the row away: the say makes it again.
    if (!record && consentTo !== undefined && attempt > 1) {
      consent = consentTo;
      continue;
    }
    if (!record || !seen) return null;
    const written = await inOwnTransaction(pool, ref.spaceId, (client) =>
      writeSeen(client, { ref, record, seen, storages }),
    );
    if (written === "superseded") continue;
    if (written.length > 0) {
      for (const file of written)
        await runDetachedAsSystem("shared-health", () => copyBytes(pool, ref, file, storages));
      continue;
    }
    if (seen.kind === "live") await saveLinkedTasks(pool, ref, seen.linkedTaskIds);
    else if (seen.kind === "drop") await forgetShown(pool, ref, record.revision);
    return record.itemId;
  }
  throw new Error("A health record kept changing while its copy was made");
}

/** What the person's tenant says about a record. */
type Seen =
  | { kind: "drop" }
  | { kind: "unshown" }
  | { kind: "trashed" }
  | ({ kind: "live"; row: store.ShownRow; linkedTaskIds: string[]; linkedFileIds: string[] } & Pick<
      Run,
      "original" | "ownFiles" | "primaries"
    >);

/** The first two transactions of a run: the space's, then the person's. */
async function readBoth(pool: Pool, ref: RecordRef, consentTo: string | undefined) {
  const { spaceId, personalTenantId, userId, originalId } = ref;
  const space = await inOwnTransaction(pool, spaceId, async (client) => {
    const role = await lockSharing(client, spaceId, userId);
    if (consentTo !== undefined) requireEditor(role);
    let record = await store.lockRecordOfSource(client, userId, originalId);
    let made = false;
    if (!record && consentTo !== undefined) {
      // The row comes before the person's say, so that a removal or a leave that comes after is written on it.
      await store.insertRecord(client, { itemId: randomUUID(), userId, sourceItemId: originalId });
      record = await store.lockRecordOfSource(client, userId, originalId);
      made = true;
    }
    return { role, record, made, left: !record && role === null ? await store.drawRevision(client) : null };
  });
  const { role, record, made, left } = space;
  if (!record) {
    // The person is no member or the space is closed: what they said before now goes, what they say later stays.
    if (left !== null) {
      await inOwnTransaction(pool, personalTenantId, (client) => forgetBefore(client, ref, left));
    }
    return { record, seen: null };
  }
  const consent = consentTo === undefined ? undefined : { projectId: consentTo, replace: made };
  const seen = await inOwnTransaction(pool, personalTenantId, (client) =>
    readShown(client, ref, { role, record, consent }),
  );
  return { record, seen };
}

export function requireEditor(role: MembershipRole | null): void {
  if (role === null) throw new NotFoundError("Not found");
  if (role === "viewer") throw spaceReadOnlyError();
}

async function forgetBefore(client: PoolClient, ref: RecordRef, revision: string): Promise<void> {
  const [row] = await store.lockShownRows(client, { spaceTenantId: ref.spaceId, originalId: ref.originalId });
  if (!row || BigInt(row.revision) >= BigInt(revision)) return;
  await deleteRecordProjectLinks(client, ref.spaceId, ref.originalId);
  await store.deleteShownRow(client, ref.spaceId, ref.originalId);
}

/**
 * Writes the removals the space has marked into the person's row, unless it has them already, then the person's say if
 * the run carries one, and reads the record. `null` when the space is to stay as it is. Runs in the person's tenant.
 */
async function readShown(
  client: PoolClient,
  ref: RecordRef,
  input: {
    role: MembershipRole | null;
    record: store.SharedRecord;
    consent: { projectId: string; replace: boolean } | undefined;
  },
): Promise<Seen | null> {
  const { spaceId, personalTenantId, originalId } = ref;
  const { role, record, consent } = input;
  const lock = async () => (await store.lockShownRows(client, { spaceTenantId: spaceId, originalId }))[0];
  let row = await lock();
  const unapplied = !row || BigInt(row.revision) < BigInt(record.revision);
  // The row itself stays until the space has written: a run that stops before that is found again by it.
  if (unapplied) {
    const removed = new Set(record.removed ? (row?.shownProjectIds ?? []) : record.removedProjectIds);
    if (record.removed) await deleteRecordProjectLinks(client, spaceId, originalId);
    else if (removed.size > 0) await deleteRecordProjectLinks(client, spaceId, originalId, [...removed]);
    if (row) {
      row.shownProjectIds = row.shownProjectIds.filter((id) => !removed.has(id));
      row.revision = record.revision;
      await store.saveShownRow(client, row);
    }
  }
  if (consent) {
    await store.addShownProjects(client, spaceId, originalId, [consent.projectId], {
      copyId: record.itemId,
      replace: consent.replace,
    });
    await insertPersonalSpaceLinkIfAbsent(client, {
      databaseKey: "healthRecords",
      relationKey: "projects",
      itemATenantId: personalTenantId,
      itemA: originalId,
      itemBTenantId: spaceId,
      itemB: consent.projectId,
    });
    await enqueueSharedCopySync(client, spaceId, originalId);
    row = await lock();
    if (row) await store.saveShownRow(client, { ...row, revision: record.revision });
  }
  const original = await readRecordOriginal(client, originalId);
  const shown = row !== undefined && row.shownProjectIds.length > 0;
  if (original.state === "gone") return { kind: "drop" };
  if (!row || !shown) {
    // The space's row goes with the end of a membership, and stays for a record that is only shown nowhere.
    return record.removed ? { kind: "drop" } : { kind: "unshown" };
  }
  if (role === null) return null;
  if (original.state === "trashed") return { kind: "trashed" };
  return {
    kind: "live",
    row,
    original,
    ownFiles: await listCopies(client, spaceId, "file"),
    linkedTaskIds: await store.listLinkedIds(client, spaceId, originalId, "tasks"),
    linkedFileIds: await store.listLinkedIds(client, spaceId, originalId, "files"),
    primaries: await locateBlobs(client, original.files),
  };
}

/**
 * Deletes the person's row after the space's row went: with a purged original or with the membership. A row that shows
 * something by now has a later say of the person, which stays unless the original is gone. A record that is shown
 * nowhere keeps both rows, by which a purge of its original finds them.
 */
async function forgetShown(pool: Pool, ref: RecordRef, revision: string): Promise<void> {
  const { spaceId, personalTenantId, originalId } = ref;
  await inOwnTransaction(pool, personalTenantId, async (client) => {
    const [row] = await store.lockShownRows(client, { spaceTenantId: spaceId, originalId });
    if (!row || BigInt(row.revision) > BigInt(revision)) return;
    const gone = (await readRecordOriginal(client, originalId)).state === "gone";
    if (!gone && row.shownProjectIds.length > 0) return;
    if (gone) await deleteRecordProjectLinks(client, spaceId, originalId);
    await store.deleteShownRow(client, spaceId, originalId);
  });
}

async function saveLinkedTasks(pool: Pool, ref: RecordRef, linkedTaskIds: string[]): Promise<void> {
  await inOwnTransaction(pool, ref.personalTenantId, async (client) => {
    const [row] = await store.lockShownRows(client, { spaceTenantId: ref.spaceId, originalId: ref.originalId });
    if (row) await store.saveShownRow(client, { ...row, linkedTaskIds });
  });
}

/** The third transaction of a run, in the space. */
async function writeSeen(
  client: PoolClient,
  input: { ref: RecordRef; record: store.SharedRecord; seen: Seen; storages: TransferStorages },
): Promise<Missing[] | "superseded"> {
  const { ref, record, seen, storages } = input;
  // Two records of one person may share a document; one run at a time writes their copies, so it is copied once.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
    `shared-health-records:${ref.spaceId}:${ref.userId}`,
  ]);
  const role = await lockSharing(client, ref.spaceId, ref.userId);
  // Before the record's row, as a trash of a project takes the project first and the records after it.
  await lockProjects(client);
  const current = await store.lockRecordOfSource(client, ref.userId, ref.originalId);
  if (current?.revision !== record.revision) return "superseded";
  const erase = () => eraseCopies(client, [record.itemId]);
  if (seen.kind === "drop") {
    await erase();
    await store.deleteRecord(client, record.itemId);
    return [];
  }
  if (record.removed || record.removedProjectIds.length > 0) {
    await store.setRecordState(client, record.itemId, { removed: false, removedProjectIds: [] });
  }
  if (role === null) return [];
  if (seen.kind === "trashed") {
    await erase();
    await store.setRecordState(client, record.itemId, { suspended: true });
    return [];
  }
  const projectIds = seen.kind === "live" ? await listLiveProjects(client, seen.row.shownProjectIds) : [];
  if (seen.kind !== "live" || projectIds.length === 0) {
    await erase();
    await store.setRecordState(client, record.itemId, { suspended: false });
    return [];
  }
  const { row, original, ownFiles, linkedTaskIds, linkedFileIds, primaries } = seen;
  const run: Run = { client, ref, copyId: record.itemId, original, ownFiles, primaries, storages };
  const made = await hasCopy(client, record.itemId);
  const missing = await reserveFiles(run);
  if (missing.length === 0) {
    await writeCopy(run, {
      projectIds,
      linkedFileIds: [...(await listOwnItems(client, linkedFileIds))],
      // A copy that is made anew takes every link of the person; one that is there only what changed since.
      taskIds: made ? linkedTaskIds.filter((id) => !row.linkedTaskIds.includes(id)) : linkedTaskIds,
      unlinkedTaskIds: row.linkedTaskIds.filter((id) => !linkedTaskIds.includes(id)),
    });
  }
  await store.setRecordState(client, record.itemId, { suspended: false });
  return missing;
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
export async function hasCopy(client: PoolClient, copyId: string): Promise<boolean> {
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
    if (projects !== undefined && own.has(projects)) return { file, itemId: projects, own: true as const };
    const existing = parts.filter((part) => part.sourceItemId === file.id);
    const mine = existing.find((part) => part.recordItemId === run.copyId) ?? existing[0];
    return { file, itemId: mine?.itemId ?? randomUUID(), own: false as const, mine };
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
        // Two runs may hold the same key, of one record or of two that share the file: one writes it at a time.
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
          `shared-health-key:${file.storageKey}`,
        ]);
        if ((await storages.files.size(file.storageKey)) === file.blob.byteSize) return;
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
  links: {
    projectIds: readonly string[];
    /** Files the project has on its own that the person linked to the record. */
    linkedFileIds: readonly string[];
    taskIds: readonly string[];
    unlinkedTaskIds: readonly string[];
  },
): Promise<void> {
  const { client, copyId, original } = run;
  const schema = await readSystemSchema(client);
  await asHealthCopyWriter(client, async () => {
    const changed = { any: false };
    const values = await withSpaceOptions(client, schema, original.values, original.options);
    await upsertItem(run, changed, {
      id: copyId,
      databaseId: requireDatabaseId(schema, HEALTH_RECORDS_MODULE_ID),
      properties: knownValues(schema, HEALTH_RECORDS_MODULE_ID, values),
    });
    const fileIds = await writeFiles(run, schema, changed);
    const pageIds = await writePages(run, changed);
    await dropLeftParts(run, changed, [
      ...original.files.map((file) => file.id),
      ...original.pages.slice(1).map((page) => page.itemId),
    ]);
    await writeEdges(client, schema, copyId, { ...links, fileIds: [...fileIds, ...links.linkedFileIds] }, changed);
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
    const { rows } = await client.query<{ properties: Record<string, unknown> }>(
      "SELECT properties FROM items WHERE tenant_id = app_tenant_default() AND id = $1",
      [plan.itemId],
    );
    const held = Object.values(rows[0]?.properties ?? {}).flatMap((value) => blobIdOf(value) ?? []);
    if (source) {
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
        // The space has these bytes already, so the copy of them is of no use.
        if (blobId !== newBlobId) {
          await enqueueByteDeletion(client, { recordItemIds: [copyId], storageKeys: [storageKey] });
        }
      }
      const value = properties[source.key];
      if (typeof value === "object" && value !== null) properties[source.key] = { ...value, blobId };
    }
    await upsertItem(run, changed, { id: plan.itemId, databaseId, properties });
    // A file replaced or cleared: its bytes go unless something of the space still names them.
    const named = new Set(Object.values(properties).map(blobIdOf));
    for (const blobId of held.filter((id) => !named.has(id))) {
      const key = await deleteErasedBlob(client, blobId);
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
  enqueuePageText(client, itemId);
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
