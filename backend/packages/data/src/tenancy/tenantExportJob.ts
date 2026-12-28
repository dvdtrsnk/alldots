import { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { escapeIdentifier, type Pool, type PoolClient } from "pg";
import yazl from "yazl";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import { assertPersonalTenant, getTenantKind } from "../auth/usersStore.js";
import { tenantBlobStorageKey } from "../blobs/blobsStore.js";
import { openBlobFromRoots } from "../blobs/openBlobFromRoots.js";
import { spaceOwnerOnlyProperties } from "../chokePoint/hooks.js";
import { requireSingleRow, withTransaction } from "../db/pool.js";
import type { BlobStorageWriter } from "../mail/blobStorage.js";
import { getSystemTimezone } from "../systemSettings.js";
import { forEachActiveTenant } from "./forEachActiveTenant.js";
import { logger } from "./logger.js";
import { listSpaceMembers } from "./membershipsStore.js";
import {
  propertiesWithoutWithheldOptions,
  readWithheldCopies,
  WITHHELD_ROWS,
} from "../projectTransfer/sharedHealthRecords/exportFilter.js";
import { SPACE_EXPORT_TABLES } from "./spaceExportTables.js";
import { getSpaceProfile, getSpaceProject } from "./spaceProfilesStore.js";
import {
  deleteExpiredTenantExports,
  failStaleTenantExports,
  listFailedTenantExportIds,
  getTenantExportForUpdate,
  markTenantExportFailed,
  markTenantExportPending,
  markTenantExportReady,
  markTenantExportRunning,
  tenantExportJobKey,
} from "./tenantExportsStore.js";
import { errorName } from "@alldots/shared";

/**
 * Builds one tenant's export archive: a personal tenant's from the catalog-driven table set, a space's from
 * `SPACE_EXPORT_TABLES`.
 */

/**
 * Never exported from a personal tenant: credential ciphertext, the wrapped tenant key, the exports themselves,
 * card-action responses (transient, 24 h), the sync change log (transient, 24 h), the calendar push channels, whose rows hold the secret
 * their webhooks are checked against, and the Sent copies waiting for their APPEND (transient; the message itself is
 * exported as its Emails item).
 */
export const EXPORT_EXCLUDED_TABLES = [
  "external_credentials",
  "tenant_keys",
  "tenant_exports",
  "mail_oauth_states",
  "idempotent_responses",
  "sync_changes",
  "calendar_push_channels",
  "mail_sent_copies",
] as const;

/**
 * Columns left out of the rows of an exported table: a secret a webhook is checked against, what no route answers, and
 * what only the server uses of a meeting reached by mail (the UID its mail names is from one person's mailbox).
 */
export const EXPORT_EXCLUDED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  mail_account_sync_state: ["graph_client_state"],
  event_calendar_facts: ["invited_by", "meeting_uid", "mail_revision"],
  member_property_values: ["copied_from"],
};

/** Written to `manifest.json`. */
const EXPORT_FORMAT_VERSION = 1;

const CURSOR_BATCH_ROWS = 500;

/** Both blob roots, since cross-root content-hash dedup can leave bytes in either. */
export interface TenantExportStorages {
  files: BlobStorageWriter;
  mailAttachments: BlobStorageWriter;
}

export interface TenantExportJobHelpers {
  abortSignal?: AbortSignal;
}

interface ManifestTable {
  name: string;
  file: string;
  rowCount: number;
}

/** What the archive holds besides the tables' files: which tables, which of their rows, and who the ids name. */
interface ArchiveContent {
  /** The entries that come first, each one JSON document. */
  documents: { name: string; read: () => Promise<unknown> }[];
  tableNames: string[];
  readRows: (tableName: string) => TableRows;
  /** Of a space: the blobs that no row of the archive names. */
  withheldBlobIds?: readonly string[];
}

/** The `SELECT` that yields one `line` per exported row of a table. */
interface TableRows {
  sql: string;
  params: unknown[];
}

/** Thrown between entries once the worker is shutting down; the handler queues the export again. */
class TenantExportInterruptedError extends Error {
  constructor() {
    super("Tenant export interrupted by worker shutdown");
    this.name = "TenantExportInterruptedError";
  }
}

/** Entries are added one at a time so no two read from the client at once; any failure surfaces once. */
class ArchiveWriter {
  private readonly zip = new yazl.ZipFile();
  private readonly output: Readable;
  private readonly written: Promise<{ byteSize: number }>;
  private readonly outputFinished: Promise<void>;
  private readonly writeFailed: Promise<never>;
  private currentSource: Readable | undefined;

  constructor(storage: BlobStorageWriter, storageKey: string) {
    const output = this.zip.outputStream;
    if (!(output instanceof Readable)) throw new Error("yazl's output stream is not a Readable");
    this.output = output;
    // Observe errors before writeStream can await storage initialization or a checkpoint can abort.
    this.outputFinished = finished(output);
    this.zip.on("error", (err: unknown) => {
      this.output.destroy(err instanceof Error ? err : new Error(String(err)));
    });
    this.written = storage.writeStream(storageKey, output);
    // Never resolves; rejects if storage or output fails. Each entry races against it.
    this.writeFailed = Promise.race([
      this.written.then(() => new Promise<never>(() => {})),
      this.outputFinished.then(() => new Promise<never>(() => {})),
    ]);
    // Marks the rejection handled until `addEntry`/`finish`/`abort` observe it; it is not dropped.
    this.writeFailed.catch(() => undefined);
  }

  async addEntry(name: string, source: Readable): Promise<void> {
    this.currentSource = source;
    this.zip.addReadStream(source, name);
    await Promise.race([finished(source), this.writeFailed]);
    this.currentSource = undefined;
  }

  /** Resolves with the stored size. */
  async finish(): Promise<number> {
    this.zip.end();
    const { byteSize } = await this.written;
    await this.outputFinished;
    return byteSize;
  }

  /** Stops the archive and settles output events and the storage write before the caller deletes the partial key. */
  async abort(cause: unknown): Promise<void> {
    this.currentSource?.destroy();
    this.output.destroy(cause instanceof Error ? cause : new Error(String(cause)));
    // The caller already caught and rethrows the original failure; settle both, including output errors
    // emitted before a pipeline attached.
    await Promise.allSettled([this.written, this.outputFinished]);
  }
}

/** `produce` runs lazily as yazl reads the entry. */
function lazySource(produce: () => AsyncGenerator<Buffer>): Readable {
  return Readable.from(produce(), { objectMode: false });
}

async function* jsonEntry(read: () => Promise<unknown>): AsyncGenerator<Buffer> {
  yield Buffer.from(JSON.stringify(await read(), null, 2));
}

async function readAccount(client: PoolClient): Promise<unknown> {
  await assertPersonalTenant(client, "tenantExportJob");
  const { rows } = await client.query<{
    email: string;
    display_name: string | null;
    locale: string;
    role: string;
    created_at: Date;
  }>("SELECT email, display_name, locale, role, created_at FROM users WHERE tenant_id = app_current_tenant()");
  const user = rows[0];
  if (!user) throw new Error("The tenant in scope has no account to export");
  return {
    email: user.email,
    displayName: user.display_name,
    locale: user.locale,
    role: user.role,
    createdAt: user.created_at.toISOString(),
  };
}

/** One `to_jsonb` line per row of the tenant in scope, through a transaction-scoped cursor. */
async function* tableEntry(client: PoolClient, table: ManifestTable, source: TableRows): AsyncGenerator<Buffer> {
  await client.query(`DECLARE tenant_export_rows NO SCROLL CURSOR FOR ${source.sql}`, source.params);
  for (;;) {
    const { rows } = await client.query<{ line: string }>(`FETCH ${CURSOR_BATCH_ROWS} FROM tenant_export_rows`);
    if (rows.length === 0) break;
    table.rowCount += rows.length;
    yield Buffer.from(rows.map((row) => `${row.line}\n`).join(""));
  }
  await client.query("CLOSE tenant_export_rows");
}

/** Every row, without the columns of `EXPORT_EXCLUDED_COLUMNS`. */
function everyRow(tableName: string): TableRows {
  return {
    // The name comes from `pg_class` or `SPACE_EXPORT_TABLES`, not from a caller, and is quoted by `escapeIdentifier`.
    sql: `SELECT (to_jsonb(t) - $1::text[])::text AS line FROM ${escapeIdentifier(tableName)} t
           WHERE t.tenant_id = app_current_tenant()`,
    params: [EXPORT_EXCLUDED_COLUMNS[tableName] ?? []],
  };
}

async function personalTables(client: PoolClient): Promise<string[]> {
  const { rows } = await client.query<{ relname: string }>(
    `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
        AND obj_description(c.oid, 'pg_class') = 'alldots:tenancy=tenant'
      ORDER BY 1`,
  );
  const excluded: readonly string[] = EXPORT_EXCLUDED_TABLES;
  return rows.map((row) => row.relname).filter((name) => !excluded.includes(name));
}

async function personalContent(client: PoolClient): Promise<ArchiveContent> {
  return {
    documents: [{ name: "account.json", read: () => readAccount(client) }],
    tableNames: await personalTables(client),
    readRows: everyRow,
  };
}

/** The keys a module withholds from the other members, by the id of each database of the space it owns. */
async function withheldKeysByDatabase(client: PoolClient): Promise<Record<string, readonly string[]>> {
  const registered = spaceOwnerOnlyProperties();
  const { rows } = await client.query<{ id: string; owner_module_id: string }>(
    "SELECT id, owner_module_id FROM databases WHERE owner_module_id = ANY($1::text[])",
    [[...registered.keys()]],
  );
  return Object.fromEntries(rows.map((row) => [row.id, registered.get(row.owner_module_id) ?? []]));
}

async function readSpace(client: PoolClient): Promise<unknown> {
  const profile = await getSpaceProfile(client);
  if (!profile) throw new Error("The space in scope has no profile to export");
  const { rows } = await client.query<{ created_at: Date }>(
    "SELECT created_at FROM tenants WHERE id = app_current_tenant()",
  );
  return {
    name: profile.name,
    timezone: await getSystemTimezone(client),
    locale: profile.locale,
    createdAt: requireSingleRow(rows, "tenant in scope").created_at.toISOString(),
  };
}

async function readMembers(client: PoolClient): Promise<unknown> {
  const { rows } = await client.query<{ id: string }>("SELECT app_current_tenant()::text AS id");
  return listSpaceMembers(client, requireSingleRow(rows, "app_current_tenant()").id);
}

/** The shared content of the space and, of the members' own values, those of the member who requested the export. */
async function spaceContent(client: PoolClient, requestedBy: string): Promise<ArchiveContent> {
  const withheldKeys = JSON.stringify(await withheldKeysByDatabase(client));
  const requesterTables: readonly string[] = SPACE_EXPORT_TABLES.requesterValues;
  const withheld = await readWithheldCopies(client, requestedBy);
  return {
    withheldBlobIds: withheld.blobIds,
    documents: [
      { name: (await getSpaceProject(client)) ? "project.json" : "space.json", read: () => readSpace(client) },
      { name: "members.json", read: () => readMembers(client) },
    ],
    tableNames: [...SPACE_EXPORT_TABLES.sharedContent, ...requesterTables].sort(),
    readRows: (tableName) => {
      const rows = tableRows(tableName);
      const filter = WITHHELD_ROWS[tableName];
      if (!filter) return rows;
      const params = [...rows.params, withheld[filter.of]];
      return { sql: `${rows.sql} AND ${filter.keeps(`$${params.length}::uuid[]`)}`, params };
    },
  };

  function tableRows(tableName: string): TableRows {
    const every = everyRow(tableName);
    if (tableName === "properties") {
      return propertiesWithoutWithheldOptions(withheld.itemIds, EXPORT_EXCLUDED_COLUMNS[tableName] ?? []);
    }
    if (requesterTables.includes(tableName)) {
      return { sql: `${every.sql} AND t.user_id = $2`, params: [...every.params, requestedBy] };
    }
    if (tableName !== "items") return every;
    return {
      sql: `SELECT jsonb_set(to_jsonb(t), '{properties}', t.properties - ARRAY(
                SELECT jsonb_array_elements_text($1::jsonb -> t.database_id::text)))::text AS line
                FROM items t WHERE t.tenant_id = app_current_tenant()`,
      params: [withheldKeys],
    };
  }
}

interface ArchiveResult {
  storageKey: string;
  byteSize: number;
}

/** One snapshot for the whole archive; `signal` is checked before every entry. */
async function writeArchive(
  client: PoolClient,
  storages: TenantExportStorages,
  exportId: string,
  requestedBy: string,
  storageKey: string,
  signal: AbortSignal | undefined,
): Promise<ArchiveResult> {
  // The transaction's start time: the moment of the snapshot every entry reads.
  const { rows: clock } = await client.query<{ generated_at: Date }>("SELECT now() AS generated_at");
  const generatedAt = requireSingleRow(clock, "now()").generated_at.toISOString();
  const content =
    (await getTenantKind(client)) === "space" ? await spaceContent(client, requestedBy) : await personalContent(client);
  const tables: ManifestTable[] = content.tableNames.map((name) => ({
    name,
    file: `tables/${name}.jsonl`,
    rowCount: 0,
  }));

  const archive = new ArchiveWriter(storages.files, storageKey);
  const checkpoint = (): void => {
    if (signal?.aborted) throw new TenantExportInterruptedError();
  };

  try {
    for (const document of content.documents) {
      checkpoint();
      await archive.addEntry(
        document.name,
        lazySource(() => jsonEntry(document.read)),
      );
    }

    for (const table of tables) {
      checkpoint();
      await archive.addEntry(
        table.file,
        lazySource(() => tableEntry(client, table, content.readRows(table.name))),
      );
    }

    let blobCount = 0;
    const missingBlobIds: string[] = [];
    await client.query(
      `DECLARE tenant_export_blobs NO SCROLL CURSOR FOR
         SELECT b.id, b.storage_key,
                EXISTS (SELECT 1 FROM mail_attachments m
                         WHERE m.blob_id = b.id AND m.tenant_id = app_current_tenant()) AS in_mail
           FROM blobs b WHERE b.tenant_id = app_current_tenant() AND b.id <> ALL($1::uuid[]) ORDER BY b.id`,
      [content.withheldBlobIds ?? []],
    );
    for (;;) {
      const { rows } = await client.query<{ id: string; storage_key: string; in_mail: boolean }>(
        `FETCH ${CURSOR_BATCH_ROWS} FROM tenant_export_blobs`,
      );
      if (rows.length === 0) break;
      for (const blob of rows) {
        checkpoint();
        const storage = blob.in_mail ? storages.mailAttachments : storages.files;
        const alternate = blob.in_mail ? storages.files : storages.mailAttachments;
        // A reference selects the first root, but shared content-hash dedup can keep bytes in the other.
        const bytes = await openBlobFromRoots({ primary: storage, alternate, storageKey: blob.storage_key });
        if (!bytes) {
          missingBlobIds.push(blob.id);
          continue;
        }
        await archive.addEntry(`blobs/${blob.id}`, bytes);
        blobCount += 1;
      }
    }
    await client.query("CLOSE tenant_export_blobs");

    checkpoint();
    const manifest = {
      formatVersion: EXPORT_FORMAT_VERSION,
      exportId,
      generatedAt,
      tables,
      blobCount,
      missingBlobIds,
    };
    await archive.addEntry(
      "manifest.json",
      Readable.from([Buffer.from(JSON.stringify(manifest, null, 2))], { objectMode: false }),
    );
    return { storageKey, byteSize: await archive.finish() };
  } catch (err) {
    await archive.abort(err);
    throw err;
  }
}

/** Best effort: a failed delete leaves an unreachable file, since no row will point at it. */
async function deletePartialArchive(storage: BlobStorageWriter, exportId: string, storageKey: string): Promise<void> {
  try {
    await storage.delete(storageKey);
  } catch (err) {
    logger.error({ errorName: errorName(err), exportId }, "Deleting a partial tenant export archive failed");
  }
}

/**
 * Builds `payload.exportId` in one `repeatable_read` snapshot. On shutdown the partial archive is deleted and
 * the export requeued; on other failure it is deleted, the export marked `failed` and the error rethrown. An export
 * that was ended while it was built (`endedMeanwhile`) loses its file and ends the job without an error, however the
 * build came out.
 */
export async function handleTenantExportTask(
  pool: Pool,
  storages: TenantExportStorages,
  payload: { exportId: string },
  helpers: TenantExportJobHelpers,
): Promise<void> {
  const { exportId } = payload;
  const start = await withTransaction(pool, async (client) => {
    const row = await getTenantExportForUpdate(client, exportId);
    if (!row || row.status !== "pending") return { status: row?.status ?? ("missing" as const) };
    await markTenantExportRunning(client, exportId);
    return { status: "started" as const, requestedBy: row.requestedBy };
  });
  if (start.status !== "started") {
    logger.info({ exportId, status: start.status }, "Skipping a tenant export that is not pending");
    return;
  }

  let storageKey: string | undefined;
  let stored: boolean;
  try {
    const archive = await withTransaction(
      pool,
      async (client) => {
        storageKey = await tenantBlobStorageKey(client, `exports/${exportId}.zip`);
        return writeArchive(client, storages, exportId, start.requestedBy, storageKey, helpers.abortSignal);
      },
      { isolation: "repeatable_read" },
    );
    stored = await unlessEnded(pool, exportId, (client) => markTenantExportReady(client, exportId, archive));
  } catch (err) {
    if (storageKey !== undefined) await deletePartialArchive(storages.files, exportId, storageKey);
    if (err instanceof TenantExportInterruptedError) {
      await requeueInterruptedExport(pool, exportId);
      return;
    }
    if (await markFailedPreservingCause(pool, exportId)) throw err;
    logger.info({ errorName: errorName(err), exportId }, "Tenant export failed after it had been ended");
    return;
  }
  if (stored) return;
  if (storageKey !== undefined) await deletePartialArchive(storages.files, exportId, storageKey);
  logger.info({ exportId }, "Tenant export was ended while it was built");
}

/**
 * Whether an export this job marked `running` was ended by somebody else: failed by a transfer of the space or by the
 * expiry sweep, or deleted by the sweep or with its tenant. Holds the row until the transaction ends.
 */
async function endedMeanwhile(client: PoolClient, exportId: string): Promise<boolean> {
  const row = await getTenantExportForUpdate(client, exportId);
  return row === null || row.status === "failed";
}

/** Runs `mark` in a transaction of its own unless the export was ended meanwhile; `false` when it was. */
async function unlessEnded(
  pool: Pool,
  exportId: string,
  mark: (client: PoolClient) => Promise<void>,
): Promise<boolean> {
  return withTransaction(pool, async (client) => {
    if (await endedMeanwhile(client, exportId)) return false;
    await mark(client);
    return true;
  });
}

/** One transaction; if it fails the export is marked `failed` so it cannot stay `running`. */
async function requeueInterruptedExport(pool: Pool, exportId: string): Promise<void> {
  let requeued: boolean;
  try {
    requeued = await unlessEnded(pool, exportId, async (client) => {
      await markTenantExportPending(client, exportId);
      await enqueueJob(
        client,
        CORE_TASK_NAMES.TENANT_EXPORT,
        { exportId },
        { jobKey: tenantExportJobKey(exportId), maxAttempts: 1 },
      );
    });
  } catch (err) {
    if (await markFailedPreservingCause(pool, exportId)) throw err;
    logger.info({ errorName: errorName(err), exportId }, "Tenant export was not queued again after it had been ended");
    return;
  }
  logger.info(
    { exportId },
    requeued
      ? "Tenant export interrupted by shutdown and queued again"
      : "Tenant export interrupted by shutdown after it had been ended",
  );
}

/**
 * `false` when the export was ended meanwhile, so nothing is left to fail. A failure to mark is logged, so the error
 * that failed the export is the one that propagates.
 */
async function markFailedPreservingCause(pool: Pool, exportId: string): Promise<boolean> {
  try {
    return await unlessEnded(pool, exportId, (client) => markTenantExportFailed(client, exportId));
  } catch (markErr) {
    logger.error({ errorName: errorName(markErr), exportId }, "Marking a tenant export failed did not succeed");
    return true;
  }
}

/**
 * Per active tenant, fails exports left pending or running past the stale bound and deletes expired rows,
 * then the expired archives and whatever a failed export left behind after commit; storage failures are logged.
 */
export async function handleTenantExportExpirySweepTask(pool: Pool, filesStorage: BlobStorageWriter): Promise<void> {
  await forEachActiveTenant(pool, async (tenantId) => {
    const { failedArchives, storageKeys } = await withTransaction(pool, async (client) => {
      await failStaleTenantExports(client);
      const failedArchives: { exportId: string; storageKey: string }[] = [];
      for (const exportId of await listFailedTenantExportIds(client)) {
        failedArchives.push({ exportId, storageKey: await tenantBlobStorageKey(client, `exports/${exportId}.zip`) });
      }
      return { failedArchives, storageKeys: await deleteExpiredTenantExports(client) };
    });
    for (const { exportId, storageKey } of failedArchives) {
      await deletePartialArchive(filesStorage, exportId, storageKey);
    }
    for (const storageKey of storageKeys) {
      try {
        await filesStorage.delete(storageKey);
      } catch (err) {
        logger.error({ errorName: errorName(err), tenantId }, "Deleting an expired tenant export archive failed");
      }
    }
  });
}
