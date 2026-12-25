import "../domainWriteHooks.js";
import { insertMailCalendarFacts } from "../calendar/eventCalendarFactsStore.js";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { inflateRawSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { escapeIdentifier, type Pool, type PoolClient, type QueryResult } from "pg";
import { z } from "zod";
import { runAsSystem, runDetachedAsSystem, runInSpace, runInTenant, type SpaceMemberRole } from "@alldots/shared";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { readJobPayloadsByIdentifier } from "@alldots/queue/testSupport";
import { createAgentRun } from "../agentRuns/agentRunsStore.js";
import { createUser } from "../auth/usersStore.js";
import { createBlob } from "../blobs/blobsStore.js";
import { ingestUploadedFile } from "../blobs/fileUploadStore.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { createItemWithClient } from "../chokePoint/itemWrites.js";
import { storeCredential } from "../credentials/externalCredentialsStore.js";
import { getOrCreateTenantDataKey } from "../credentials/tenantKeysStore.js";
import { withTransaction } from "../db/pool.js";
import { mutateDocWithClient } from "../docs/docPersistence.js";
import { getOrCreateDoc } from "../docs/docsStore.js";
import { insertItemOrigins } from "../inbox/itemOriginsStore.js";
import { replaceCoverCandidates } from "../library/coverCandidatesStore.js";
import { LocalFsBlobStorageWriter, MaxBytesExceededError, type BlobStorageWriter } from "../mail/blobStorage.js";
import { ingestEmailMessage } from "../mail/ingest.js";
import { ensureMailAccountSyncState, recordGraphSubscriptionRegistration } from "../mail/mailAccountSyncStateStore.js";
import { resolveMailModuleIds } from "../mail/mailModuleIds.js";
import { createMailThread, reassignThread } from "../mail/mailMessageMetaStore.js";
import { copyMcpServerToSpace } from "../mcp/mcpServerSpaceCopy.js";
import { NOTIFICATION_KINDS } from "../notifications/notificationKinds.js";
import { writeNotification } from "../notifications/notify.js";
import { createHeartbeat } from "../scheduler/schedulerStore.js";
import { MCP_SERVERS_MODULE_ID } from "../seed/mcpModuleKeys.js";
import { seedSystem } from "../seed/seedSystem.js";
import { EVENTS_MODULE_ID, PROJECTS_MODULE_ID, TRANSCRIPTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { raiseProblem } from "../semp/sempProblemsStore.js";
import { createSpace } from "../tenancy/createSpace.js";
import { logger } from "../tenancy/logger.js";
import { activateMembership, lockSpaceMemberships, setMembershipRole } from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { deleteSpace } from "../tenancy/spaceDeletion.js";
import { SPACE_EXPORT_TABLES } from "../tenancy/spaceExportTables.js";
import { leaveSpace, transferSpaceOwnership } from "../tenancy/spaceMembers.js";
import {
  EXPORT_EXCLUDED_TABLES,
  handleTenantExportExpirySweepTask,
  handleTenantExportTask,
  type TenantExportStorages,
} from "../tenancy/tenantExportJob.js";
import { handleTenantPurgeTask } from "../tenancy/tenantPurgeJob.js";
import {
  getDownloadableTenantExport,
  listTenantExports,
  markTenantExportFailed,
  markTenantExportReady,
  markTenantExportRunning,
  requestTenantExport,
} from "../tenancy/tenantExportsStore.js";
import { actWhileHeld } from "../testSupport/lockWaitFixtures.js";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTenantZeroId,
  getTestPool,
  resetDatabase,
} from "../testSupport/testDb.js";

let adminPool: Pool;
let pool: Pool;
let tenantA: string;
let tenantB: string;
let storages: TenantExportStorages;
let filesStorage: LocalFsBlobStorageWriter;
let mailStorage: LocalFsBlobStorageWriter;
let filesDir: string;
let mailDir: string;

interface SeededTenant {
  email: string;
  itemIds: string[];
  blobIds: string[];
  mailBlobId: string;
  blobContents: string[];
}

/** Uses the central directory, which carries sizes even when the local header defers them to a data descriptor (yazl). */
function readZip(archive: Buffer): Map<string, Buffer> {
  const eocd = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("no end-of-central-directory record");
  const entryCount = archive.readUInt16LE(eocd + 10);
  let offset = archive.readUInt32LE(eocd + 16);
  const entries = new Map<string, Buffer>();
  for (let i = 0; i < entryCount; i += 1) {
    if (archive.readUInt32LE(offset) !== 0x02014b50) throw new Error("bad central directory entry");
    const method = archive.readUInt16LE(offset + 10);
    const compressedSize = archive.readUInt32LE(offset + 20);
    const nameLength = archive.readUInt16LE(offset + 28);
    const extraLength = archive.readUInt16LE(offset + 30);
    const commentLength = archive.readUInt16LE(offset + 32);
    const localOffset = archive.readUInt32LE(offset + 42);
    const name = archive.toString("utf8", offset + 46, offset + 46 + nameLength);
    const dataStart =
      localOffset + 30 + archive.readUInt16LE(localOffset + 26) + archive.readUInt16LE(localOffset + 28);
    const raw = archive.subarray(dataStart, dataStart + compressedSize);
    entries.set(name, method === 8 ? inflateRawSync(raw) : Buffer.from(raw));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

const manifestSchema = z.object({
  formatVersion: z.literal(1),
  exportId: z.string(),
  generatedAt: z.string(),
  tables: z.array(z.object({ name: z.string(), file: z.string(), rowCount: z.number() })),
  blobCount: z.number(),
  missingBlobIds: z.array(z.string()),
});

const exportRowSchema = z.object({
  status: z.string(),
  storage_key: z.string().nullable(),
  byte_size: z.string().nullable(),
  completed_at: z.date().nullable(),
  expires_at: z.date().nullable(),
});

async function exportRow(id: string): Promise<z.infer<typeof exportRowSchema> | undefined> {
  const { rows } = await adminPool.query<Record<string, unknown>>(
    "SELECT status, storage_key, byte_size, completed_at, expires_at FROM tenant_exports WHERE id = $1",
    [id],
  );
  return rows[0] === undefined ? undefined : exportRowSchema.parse(rows[0]);
}

async function databaseIdIn(tenantId: string, moduleId: string): Promise<string> {
  return runInTenant(tenantId, async () => {
    const { rows } = await pool.query<{ id: string }>("SELECT id FROM databases WHERE owner_module_id = $1", [
      moduleId,
    ]);
    if (!rows[0]) throw new Error(`no '${moduleId}' database in tenant ${tenantId}`);
    return rows[0].id;
  });
}

async function seedTenant(tenantId: string, duplicateAttachment = false): Promise<SeededTenant> {
  const email = `${randomUUID()}@example.com`;
  await createUser(adminPool, { email, passwordHash: `hash-${randomUUID()}`, tenantId });
  const filesDatabaseId = await databaseIdIn(tenantId, "files");
  const emailsDatabaseId = await databaseIdIn(tenantId, "emails");
  const foldersDatabaseId = await databaseIdIn(tenantId, "folders");
  const fileContent = `files-root-bytes-${randomUUID()}`;
  const mailContent = duplicateAttachment ? fileContent : `mail-root-bytes-${randomUUID()}`;

  return runInTenant(tenantId, async () => {
    const { blob: fileBlob, item: fileItem } = await ingestUploadedFile(pool, {
      filesDatabaseId,
      filename: "note.txt",
      contentType: "text/plain",
      source: Readable.from([fileContent]),
      storageKeyPrefix: "files",
      maxBytes: 1024,
      storage: filesStorage,
    });
    const properties = await createChokePoint(pool).listProperties(emailsDatabaseId);
    const relationId = (key: string): string => {
      const property = properties.find((p) => p.key === key);
      if (!property) throw new Error(`no '${key}' property on Emails`);
      return property.id;
    };
    const { itemId: mailItemId, folderItemId } = await withTransaction(pool, async (client) => {
      const folder = await createItemWithClient(
        client,
        { databaseId: foldersDatabaseId, properties: { name: "INBOX" } },
        { allowedSystemKeys: ["name"] },
      );
      const ingested = await ingestEmailMessage(client, {
        arrival: "live",
        contentState: "full",
        emailsDatabaseId,
        filesDatabaseId,
        folderRelationPropertyId: relationId("folder"),
        attachmentsRelationPropertyId: relationId("attachments"),
        folderItemId: folder.id,
        mailboxItemId: randomUUID(),
        messageId: `<${randomUUID()}@example.com>`,
        subject: "Export me",
        envelope: {},
        attachments: [
          {
            filename: "attached.bin",
            contentType: "application/octet-stream",
            contentId: null,
            disposition: "attachment",
            openStream: () => Readable.from([mailContent]),
          },
        ],
        storage: mailStorage,
        storageKeyPrefix: "mail",
      });
      return { itemId: ingested.itemId, folderItemId: folder.id };
    });
    const { rows: mailBlobs } = await pool.query<{ blob_id: string }>("SELECT blob_id FROM mail_attachments");
    const mailBlobId = mailBlobs[0]?.blob_id;
    if (!mailBlobId) throw new Error("the mail ingest stored no attachment");

    // No production writer creates a doc without the realtime server; the doc sweeps' tests seed docs the same way.
    await pool.query("INSERT INTO docs (item_id) VALUES ($1)", [fileItem.id]);
    await withTransaction(pool, async (client) => {
      await storeCredential(client, {
        itemId: mailItemId,
        credentialType: "api_key",
        plaintext: `secret-${randomUUID()}`,
      });
      await getOrCreateTenantDataKey(client);
    });

    return {
      email,
      itemIds: [fileItem.id, mailItemId, folderItemId],
      blobIds: [fileBlob.id, mailBlobId],
      mailBlobId,
      blobContents: [fileContent, mailContent],
    };
  });
}

async function requestExportIn(tenantId: string): Promise<string> {
  const { rows } = await adminPool.query<{ id: string }>("SELECT id FROM users WHERE tenant_id = $1", [tenantId]);
  const userId = rows[0]?.id;
  if (!userId) throw new Error(`no user in tenant ${tenantId}`);
  return runInTenant(tenantId, async () => {
    const requested = await withTransaction(pool, (client) => requestTenantExport(client, userId));
    return requested.export.id;
  });
}

async function runExport(tenantId: string, exportId: string, helpers = {}, using = storages): Promise<void> {
  await runInTenant(tenantId, () => handleTenantExportTask(pool, using, { exportId }, helpers));
}

function archivePath(tenantId: string, exportId: string): string {
  return join(filesDir, `${tenantId}/exports/${exportId}.zip`);
}

async function tenantTables(): Promise<string[]> {
  const { rows } = await adminPool.query<{ relname: string }>(
    `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
        AND obj_description(c.oid, 'pg_class') = 'alldots:tenancy=tenant'`,
  );
  return rows.map((row) => row.relname).sort();
}

async function expectedTableNames(): Promise<string[]> {
  const excluded: readonly string[] = EXPORT_EXCLUDED_TABLES;
  return (await tenantTables()).filter((name) => !excluded.includes(name));
}

describe("tenant data export (issue #1043)", () => {
  beforeAll(async () => {
    adminPool = getTestPool();
    pool = await createRuntimeRolePool(adminPool, "alldots_data");
  });

  afterAll(async () => {
    await pool?.end();
    await adminPool?.end();
  });

  beforeEach(async () => {
    await resetDatabase(adminPool);
    tenantA = getTenantZeroId();
    await runInTenant(tenantA, () => seedSystem(adminPool));
    tenantB = await createTestTenant(adminPool, { status: "provisioning" });
    await provisionTenant(pool, tenantB);

    const root = join(tmpdir(), `alldots-test-export-${randomUUID()}`);
    filesDir = join(root, "files");
    mailDir = join(root, "mail");
    filesStorage = new LocalFsBlobStorageWriter(filesDir);
    mailStorage = new LocalFsBlobStorageWriter(mailDir);
    storages = { files: filesStorage, mailAttachments: mailStorage };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("export request conflicts", () => {
    async function userInA(): Promise<string> {
      const user = await createUser(adminPool, {
        email: `${randomUUID()}@example.com`,
        passwordHash: "unused",
        tenantId: tenantA,
      });
      return user.id;
    }

    async function requestAfterFinishingConflicts(userId: string, blockerIds: string[], conflictCount: number) {
      const dedicated = await createRuntimeRolePool(adminPool, "alldots_data");
      try {
        return await runInTenant(tenantA, () =>
          withTransaction(dedicated, async (client) => {
            const original = client.query.bind(client);
            const query = client.query.bind(client) as (
              text: string,
              values?: unknown[],
            ) => Promise<QueryResult<Record<string, unknown>>>;
            client.query = (async (text: string, values?: unknown[]) => {
              if (!text.startsWith("INSERT INTO tenant_exports") || blockerIds.length >= conflictCount) {
                return query(text, values);
              }
              const blocker = await withTransaction(pool, (other) => requestTenantExport(other, userId));
              expect(blocker.created).toBe(true);
              blockerIds.push(blocker.export.id);
              const result = await query(text, values);
              expect(result.rows).toEqual([]);
              // Another transaction completes the active export before requestTenantExport's next READ COMMITTED read-back.
              await withTransaction(pool, async (other) => {
                await markTenantExportRunning(other, blocker.export.id);
                await markTenantExportFailed(other, blocker.export.id);
              });
              return result;
            }) as PoolClient["query"];
            try {
              return await requestTenantExport(client, userId);
            } finally {
              client.query = original;
            }
          }),
        );
      } finally {
        await dedicated.end();
      }
    }

    it("returns the same active export to concurrent requests and queues exactly one job", async () => {
      const userId = await userInA();
      const results = await runInTenant(tenantA, () =>
        Promise.all([
          withTransaction(pool, (client) => requestTenantExport(client, userId)),
          withTransaction(pool, (client) => requestTenantExport(client, userId)),
        ]),
      );

      expect(results.map((result) => result.created).sort()).toEqual([false, true]);
      const id = results[0].export.id;
      expect(results[1].export.id).toBe(id);
      const rows = await runInTenant(tenantA, () => pool.query<{ id: string }>("SELECT id FROM tenant_exports"));
      expect(rows.rows).toEqual([{ id }]);
      expect(await readJobPayloadsByIdentifier(adminPool, CORE_TASK_NAMES.TENANT_EXPORT)).toEqual([
        expect.objectContaining({ tenantId: tenantA, payload: { exportId: id } }),
      ]);
    });

    it("retries the insert when the conflicting export finishes before the active read-back", async () => {
      const userId = await userInA();
      const blockerIds: string[] = [];

      const result = await requestAfterFinishingConflicts(userId, blockerIds, 1);

      expect(blockerIds).toHaveLength(1);
      expect(result.created).toBe(true);
      expect(result.export.status).toBe("pending");
      expect(result.export.id).not.toBe(blockerIds[0]);
      expect((await exportRow(blockerIds[0]!))?.status).toBe("failed");
      expect(await readJobPayloadsByIdentifier(adminPool, CORE_TASK_NAMES.TENANT_EXPORT)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ tenantId: tenantA, payload: { exportId: blockerIds[0] } }),
          expect.objectContaining({ tenantId: tenantA, payload: { exportId: result.export.id } }),
        ]),
      );
      expect(await readJobPayloadsByIdentifier(adminPool, CORE_TASK_NAMES.TENANT_EXPORT)).toHaveLength(2);
    });

    it("throws after three disappearing conflicts without adding its own row or job", async () => {
      const userId = await userInA();
      const blockerIds: string[] = [];

      await expect(requestAfterFinishingConflicts(userId, blockerIds, 3)).rejects.toThrow(
        "no export was inserted or found active after 3 attempts",
      );

      expect(blockerIds).toHaveLength(3);
      const { rows } = await runInTenant(tenantA, () =>
        pool.query<{ id: string; status: string }>("SELECT id, status FROM tenant_exports ORDER BY id"),
      );
      expect(rows).toEqual([...blockerIds].sort().map((id) => ({ id, status: "failed" })));
      const payloads = await readJobPayloadsByIdentifier(adminPool, CORE_TASK_NAMES.TENANT_EXPORT);
      expect(payloads).toHaveLength(3);
      expect(payloads).toEqual(
        expect.arrayContaining(
          blockerIds.map((exportId) => expect.objectContaining({ tenantId: tenantA, payload: { exportId } })),
        ),
      );
    });
  });

  it("archives exactly tenant A's data, with every table counted and every blob byte-identical", async () => {
    const seededA = await seedTenant(tenantA);
    const seededB = await seedTenant(tenantB);
    // Fixture SQL: a stored card-action response, which the export must leave out.
    await adminPool.query(
      `INSERT INTO idempotent_responses (tenant_id, user_id, key, route, request_hash, status, body, expires_at)
       VALUES ($1, $2, 'export-probe-key', 'PATCH /api/proposals/:id/values', 'h', 200, '{}'::jsonb, now() + interval '1 hour')`,
      [tenantA, randomUUID()],
    );
    const aliasIds: string[] = [];
    for (const tenant of [tenantA, tenantB]) {
      const id = await runInTenant(tenant, () =>
        withTransaction(pool, async (client) => {
          const from = await createMailThread(client);
          const to = await createMailThread(client);
          await reassignThread(client, from.id, to.id);
          return from.id;
        }),
      );
      aliasIds.push(id);
    }
    for (const [tenant, seeded] of [
      [tenantA, seededA],
      [tenantB, seededB],
    ] as const) {
      await runInTenant(tenant, () =>
        withTransaction(pool, (client) =>
          insertItemOrigins(client, [seeded.itemIds[0]!], {
            proposalId: seeded.itemIds[1]!,
            inboxItemId: null,
            sourceTranscriptId: null,
            capturedAt: null,
            captureChannel: "inbox",
            captureTimeBasis: "unknown",
          }),
        ),
      );
    }
    for (const [tenant, seeded] of [
      [tenantA, seededA],
      [tenantB, seededB],
    ] as const) {
      await runInTenant(tenant, () =>
        withTransaction(pool, (client) =>
          replaceCoverCandidates(client, seeded.itemIds[0]!, [
            {
              source: "openLibrary",
              title: `Cover of ${tenant}`,
              subtitle: null,
              imageUrl: "https://covers.example.test/e.jpg",
            },
          ]),
        ),
      );
    }
    const exportId = await requestExportIn(tenantA);

    await runExport(tenantA, exportId);

    const row = await exportRow(exportId);
    expect(row?.status).toBe("ready");
    const archiveBytes = readFileSync(archivePath(tenantA, exportId));
    expect(row?.storage_key).toBe(`${tenantA}/exports/${exportId}.zip`);
    expect(Number(row?.byte_size)).toBe(archiveBytes.length);
    expect(row?.completed_at).not.toBeNull();
    expect(row!.expires_at!.getTime() - row!.completed_at!.getTime()).toBe(7 * 24 * 60 * 60 * 1000);

    const entries = readZip(archiveBytes);
    const aliasFile = entries.get("tables/mail_thread_aliases.jsonl");
    if (!aliasFile) throw new Error("Missing mail thread aliases in export");
    const exportedAliases = aliasFile
      .toString("utf8")
      .trim()
      .split("\n")
      .map((line): unknown => JSON.parse(line));
    expect(exportedAliases).toHaveLength(1);
    expect(exportedAliases[0]).toMatchObject({ from_thread_id: aliasIds[0], tenant_id: tenantA });
    const originFile = entries.get("tables/item_origins.jsonl");
    if (!originFile) throw new Error("Missing origin table in export");
    const exportedOrigin: unknown = JSON.parse(originFile.toString("utf8").trim());
    expect(exportedOrigin).toMatchObject({
      item_id: seededA.itemIds[0],
      capture_time_basis: "unknown",
      captured_at: null,
    });
    const candidateFile = entries.get("tables/library_cover_candidates.jsonl");
    if (!candidateFile) throw new Error("Missing cover candidates table in export");
    const exportedCandidates: unknown = JSON.parse(candidateFile.toString("utf8").trim());
    expect(exportedCandidates).toMatchObject({
      item_id: seededA.itemIds[0],
      tenant_id: tenantA,
      title: `Cover of ${tenantA}`,
    });
    expect(candidateFile.toString("utf8")).not.toContain(tenantB);
    const tableNames = await expectedTableNames();
    expect(tableNames).toEqual(
      expect.arrayContaining(["items", "item_relations", "docs", "mail_attachments", "blobs"]),
    );
    expect([...entries.keys()].sort()).toEqual(
      [
        "account.json",
        "manifest.json",
        ...tableNames.map((name) => `tables/${name}.jsonl`),
        ...seededA.blobIds.map((id) => `blobs/${id}`),
      ].sort(),
    );

    const account: unknown = JSON.parse(entries.get("account.json")!.toString("utf8"));
    expect(account).toEqual({
      email: seededA.email,
      displayName: null,
      locale: "cs",
      role: "member",
      createdAt: expect.any(String),
    });

    const manifest = manifestSchema.parse(JSON.parse(entries.get("manifest.json")!.toString("utf8")));
    expect(manifest.exportId).toBe(exportId);
    expect(manifest.blobCount).toBe(seededA.blobIds.length);
    expect(manifest.missingBlobIds).toEqual([]);
    expect(manifest.tables.map((table) => table.name)).toEqual(tableNames);
    for (const table of manifest.tables) {
      // The name comes from the catalog and is quoted by escapeIdentifier.
      const { rows } = await adminPool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM ${escapeIdentifier(table.name)} WHERE tenant_id = $1`,
        [tenantA],
      );
      expect(table.rowCount, table.name).toBe(Number(rows[0]?.count));
      const text = entries.get(table.file)!.toString("utf8");
      const lines = text === "" ? [] : text.trimEnd().split("\n");
      expect(lines.length, table.name).toBe(table.rowCount);
    }
    expect(manifest.tables.find((table) => table.name === "items")?.rowCount).toBeGreaterThan(0);

    for (const blobId of seededA.blobIds) {
      const { rows } = await adminPool.query<{ storage_key: string }>("SELECT storage_key FROM blobs WHERE id = $1", [
        blobId,
      ]);
      const dir = blobId === seededA.mailBlobId ? mailDir : filesDir;
      const stored = readFileSync(join(dir, rows[0]!.storage_key));
      const sha = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
      expect(sha(entries.get(`blobs/${blobId}`)!)).toBe(sha(stored));
    }

    const everything = [...entries.values()].map((bytes) => bytes.toString("utf8")).join("\n");
    for (const foreign of [tenantB, seededB.email, ...seededB.itemIds, ...seededB.blobIds, ...seededB.blobContents]) {
      expect(everything).not.toContain(foreign);
    }
    for (const own of seededA.blobContents) expect(everything).toContain(own);

    const { rows: secrets } = await adminPool.query<{ ciphertext: string; nonce: string }>(
      "SELECT encode(ciphertext, 'hex') AS ciphertext, encode(nonce, 'hex') AS nonce FROM external_credentials WHERE tenant_id = $1",
      [tenantA],
    );
    const { rows: keys } = await adminPool.query<{ wrapped_key: string }>(
      "SELECT encode(wrapped_key, 'hex') AS wrapped_key FROM tenant_keys WHERE tenant_id = $1",
      [tenantA],
    );
    const { rows: users } = await adminPool.query<{ password_hash: string }>(
      "SELECT password_hash FROM users WHERE tenant_id = $1",
      [tenantA],
    );
    expect(secrets).toHaveLength(1);
    expect(keys).toHaveLength(1);
    for (const forbidden of [
      '"ciphertext"',
      '"nonce"',
      "password_hash",
      "tables/tenant_keys",
      "tables/external_credentials",
      secrets[0]!.ciphertext,
      secrets[0]!.nonce,
      keys[0]!.wrapped_key,
      users[0]!.password_hash,
    ]) {
      expect(everything).not.toContain(forbidden);
    }
    expect(
      [...entries.keys()].some((name) => name.includes("tenant_keys") || name.includes("external_credentials")),
    ).toBe(false);
    expect([...entries.keys()].some((name) => name.includes("idempotent_responses"))).toBe(false);
    expect(everything).not.toContain("export-probe-key");
    expect(manifest.tables.map((table) => table.name)).not.toContain("idempotent_responses");
  });

  it("exports a mail account's sync state without the secret its Graph webhook is checked against", async () => {
    await seedTenant(tenantA);
    const mailboxId = await runInTenant(tenantA, () =>
      withTransaction(pool, async (client) => {
        const { mailboxesDatabaseId } = await resolveMailModuleIds(client);
        const mailbox = await createItemWithClient(client, {
          databaseId: mailboxesDatabaseId,
          properties: { name: "Outlook", provider: "outlook" },
        });
        await ensureMailAccountSyncState(client, { itemId: mailbox.id, syncMode: "graph_api" });
        await recordGraphSubscriptionRegistration(client, mailbox.id, {
          subscriptionId: "graph-subscription-1",
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
          clientState: "SENTINEL-CLIENT-STATE",
        });
        return mailbox.id;
      }),
    );
    const exportId = await requestExportIn(tenantA);

    await runExport(tenantA, exportId);

    const entries = readZip(readFileSync(archivePath(tenantA, exportId)));
    const file = entries.get("tables/mail_account_sync_state.jsonl");
    if (!file) throw new Error("Missing mail account sync state in export");
    const rows = file
      .toString("utf8")
      .trim()
      .split("\n")
      .map((line): unknown => JSON.parse(line));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ item_id: mailboxId, graph_subscription_id: "graph-subscription-1" });
    expect(rows[0]).not.toHaveProperty("graph_client_state");
    expect(file.toString("utf8")).not.toContain("SENTINEL-CLIENT-STATE");
  });

  it("writes the account's displayName into account.json when one is set", async () => {
    const email = `${randomUUID()}@example.com`;
    await createUser(adminPool, {
      email,
      passwordHash: `hash-${randomUUID()}`,
      tenantId: tenantB,
      displayName: "Ada Lovelace",
    });
    const exportId = await requestExportIn(tenantB);

    await runExport(tenantB, exportId);

    const entries = readZip(readFileSync(archivePath(tenantB, exportId)));
    const account: unknown = JSON.parse(entries.get("account.json")!.toString("utf8"));
    expect(account).toEqual({
      email,
      displayName: "Ada Lovelace",
      locale: "cs",
      role: "member",
      createdAt: expect.any(String),
    });
  });

  it("exports a Files upload reused by an identical mail attachment from the files root", async () => {
    const seeded = await seedTenant(tenantA, true);
    expect(seeded.mailBlobId).toBe(seeded.blobIds[0]);
    const { rows } = await runInTenant(tenantA, () =>
      pool.query<{ storage_key: string }>("SELECT storage_key FROM blobs WHERE id = $1", [seeded.mailBlobId]),
    );
    const key = rows[0]!.storage_key;
    expect(readFileSync(join(filesDir, key)).toString()).toBe(seeded.blobContents[0]);
    expect(existsSync(join(mailDir, key))).toBe(false);
    const exportId = await requestExportIn(tenantA);

    await runExport(tenantA, exportId);

    expect((await exportRow(exportId))?.status).toBe("ready");
    const entries = readZip(readFileSync(archivePath(tenantA, exportId)));
    expect(entries.get(`blobs/${seeded.mailBlobId}`)?.toString()).toBe(seeded.blobContents[0]);
    const manifest = manifestSchema.parse(JSON.parse(entries.get("manifest.json")!.toString("utf8")));
    expect(manifest.blobCount).toBe(1);
    expect(manifest.missingBlobIds).toEqual([]);
  });

  it("finds a blob in the mail root when it has no attachment reference", async () => {
    await seedTenant(tenantA);
    const content = `mail-only-${randomUUID()}`;
    const key = `${tenantA}/mail/${randomUUID()}`;
    await mailStorage.writeStream(key, Readable.from([content]));
    const blob = await runInTenant(tenantA, () =>
      createBlob(pool, { mimeType: "text/plain", byteSize: Buffer.byteLength(content), storageKey: key }),
    );
    const exportId = await requestExportIn(tenantA);

    await runExport(tenantA, exportId);

    expect((await exportRow(exportId))?.status).toBe("ready");
    const entries = readZip(readFileSync(archivePath(tenantA, exportId)));
    expect(entries.get(`blobs/${blob.id}`)?.toString()).toBe(content);
    const manifest = manifestSchema.parse(JSON.parse(entries.get("manifest.json")!.toString("utf8")));
    expect(manifest.missingBlobIds).toEqual([]);
  });

  it("completes and lists a blob whose file is missing in missingBlobIds", async () => {
    await seedTenant(tenantA);
    const missing = await runInTenant(tenantA, () =>
      createBlob(pool, { mimeType: "text/plain", byteSize: 4, storageKey: `${tenantA}/files/gone-${randomUUID()}` }),
    );
    const exportId = await requestExportIn(tenantA);

    await runExport(tenantA, exportId);

    expect((await exportRow(exportId))?.status).toBe("ready");
    const entries = readZip(readFileSync(archivePath(tenantA, exportId)));
    const manifest = manifestSchema.parse(JSON.parse(entries.get("manifest.json")!.toString("utf8")));
    expect(manifest.missingBlobIds).toEqual([missing.id]);
    expect(entries.has(`blobs/${missing.id}`)).toBe(false);
  });

  it("marks the export failed, leaves no file and rethrows when the storage write fails mid-archive", async () => {
    await seedTenant(tenantA);
    const exportId = await requestExportIn(tenantA);
    // The write is cut off after 256 bytes, well inside the archive.
    const failingFiles: BlobStorageWriter = {
      writeStream: (key, source) => filesStorage.writeStream(key, source, { maxBytes: 256 }),
      delete: (key) => filesStorage.delete(key),
      readStream: (key, range) => filesStorage.readStream(key, range),
    };

    await expect(
      runExport(tenantA, exportId, {}, { files: failingFiles, mailAttachments: mailStorage }),
    ).rejects.toBeInstanceOf(MaxBytesExceededError);

    expect((await exportRow(exportId))?.status).toBe("failed");
    expect(existsSync(archivePath(tenantA, exportId))).toBe(false);
  });

  it("marks the export failed and settles output errors when storage initialization fails before pipeline attaches", async () => {
    await seedTenant(tenantA);
    const exportId = await requestExportIn(tenantA);
    const invalidRoot = join(filesDir, "not-a-directory");
    writeFileSync(invalidRoot, "file");
    const invalidStorage = new LocalFsBlobStorageWriter(invalidRoot);
    const write = vi.spyOn(invalidStorage, "writeStream");
    const logError = vi.spyOn(logger, "error").mockImplementation(() => {});

    await expect(
      runExport(tenantA, exportId, {}, { files: invalidStorage, mailAttachments: mailStorage }),
    ).rejects.toMatchObject({ code: "ENOTDIR" });

    expect((await exportRow(exportId))?.status).toBe("failed");
    expect(existsSync(archivePath(tenantA, exportId))).toBe(false);
    expect(write.mock.calls[0]![1].destroyed).toBe(true);
    expect(logError).toHaveBeenCalledWith(
      { errorName: "Error", exportId },
      "Deleting a partial tenant export archive failed",
    );
  });

  it("settles output errors and requeues when shutdown is already requested before the first entry", async () => {
    await seedTenant(tenantA);
    const exportId = await requestExportIn(tenantA);
    await adminPool.query("SELECT graphile_worker.remove_job($1)", [`tenantExport:${exportId}`]);
    const controller = new AbortController();
    controller.abort();
    const write = vi.spyOn(filesStorage, "writeStream");

    await expect(runExport(tenantA, exportId, { abortSignal: controller.signal })).resolves.toBeUndefined();

    expect((await exportRow(exportId))?.status).toBe("pending");
    expect(existsSync(archivePath(tenantA, exportId))).toBe(false);
    expect(write.mock.calls[0]![1].destroyed).toBe(true);
    const payloads = await readJobPayloadsByIdentifier(adminPool, CORE_TASK_NAMES.TENANT_EXPORT);
    expect(payloads).toEqual([expect.objectContaining({ tenantId: tenantA, payload: { exportId } })]);
    const { rows } = await adminPool.query<{ key: string | null }>(
      "SELECT key FROM graphile_worker.jobs WHERE task_identifier = $1",
      [CORE_TASK_NAMES.TENANT_EXPORT],
    );
    expect(rows).toEqual([{ key: `tenantExport:${exportId}` }]);
  });

  it("removes the partial file, puts the export back to pending and queues it again when the worker shuts down", async () => {
    await seedTenant(tenantA);
    const exportId = await requestExportIn(tenantA);
    // The request's own job stands for the running one: graphile-worker holds it locked, not queued.
    await adminPool.query("SELECT graphile_worker.remove_job($1)", [`tenantExport:${exportId}`]);
    const controller = new AbortController();
    const readMailBlob = mailStorage.readStream.bind(mailStorage);
    // Shutdown arrives while the blob entries are being written, after every table entry.
    vi.spyOn(mailStorage, "readStream").mockImplementation((key, range) => {
      controller.abort();
      return readMailBlob(key, range);
    });

    await expect(runExport(tenantA, exportId, { abortSignal: controller.signal })).resolves.toBeUndefined();

    expect((await exportRow(exportId))?.status).toBe("pending");
    expect(existsSync(archivePath(tenantA, exportId))).toBe(false);
    const { rows } = await adminPool.query<{ key: string | null }>(
      "SELECT key FROM graphile_worker.jobs WHERE task_identifier = $1",
      [CORE_TASK_NAMES.TENANT_EXPORT],
    );
    expect(rows).toEqual([{ key: `tenantExport:${exportId}` }]);
    const payloads = await readJobPayloadsByIdentifier(adminPool, CORE_TASK_NAMES.TENANT_EXPORT);
    expect(payloads).toEqual([expect.objectContaining({ tenantId: tenantA, payload: { exportId } })]);
  });

  it("fails the export when a blob file exists but cannot be read", async () => {
    const seeded = await seedTenant(tenantA);
    const { rows: mailRows } = await runInTenant(tenantA, () =>
      pool.query<{ storage_key: string }>("SELECT storage_key FROM blobs WHERE id = $1", [seeded.mailBlobId]),
    );
    const exportId = await requestExportIn(tenantA);
    const unreadable = Object.assign(new Error("permission denied"), { code: "EACCES" });
    const alternateRead = vi.spyOn(filesStorage, "readStream");
    vi.spyOn(mailStorage, "readStream").mockImplementation(() => {
      const stream = new Readable({ read() {} });
      process.nextTick(() => stream.destroy(unreadable));
      return stream;
    });

    await expect(runExport(tenantA, exportId)).rejects.toBe(unreadable);
    expect(alternateRead).not.toHaveBeenCalledWith(mailRows[0]!.storage_key);

    expect((await exportRow(exportId))?.status).toBe("failed");
    expect(existsSync(archivePath(tenantA, exportId))).toBe(false);
  });

  it("propagates a read failure from the alternate root instead of reporting the blob missing", async () => {
    await seedTenant(tenantA);
    const key = `${tenantA}/files/missing-${randomUUID()}`;
    await runInTenant(tenantA, () => createBlob(pool, { mimeType: "text/plain", byteSize: 4, storageKey: key }));
    const exportId = await requestExportIn(tenantA);
    const unreadable = Object.assign(new Error("alternate root permission denied"), { code: "EACCES" });
    const readMail = mailStorage.readStream.bind(mailStorage);
    vi.spyOn(mailStorage, "readStream").mockImplementation((storageKey, range) => {
      if (storageKey !== key) return readMail(storageKey, range);
      const stream = new Readable({ read() {} });
      process.nextTick(() => stream.destroy(unreadable));
      return stream;
    });

    await expect(runExport(tenantA, exportId)).rejects.toBe(unreadable);

    expect((await exportRow(exportId))?.status).toBe("failed");
    expect(existsSync(archivePath(tenantA, exportId))).toBe(false);
  });

  it("fails instead of staying running when an interrupted export cannot be put back to pending", async () => {
    await seedTenant(tenantA);
    const exportId = await requestExportIn(tenantA);
    await adminPool.query("SELECT graphile_worker.remove_job($1)", [`tenantExport:${exportId}`]);
    const controller = new AbortController();
    const readMailBlob = mailStorage.readStream.bind(mailStorage);
    vi.spyOn(mailStorage, "readStream").mockImplementation((key, range) => {
      controller.abort();
      return readMailBlob(key, range);
    });
    // The queue refuses the job, as when its schema is missing.
    await adminPool.query("ALTER SCHEMA graphile_worker RENAME TO graphile_worker_away");
    try {
      await expect(runExport(tenantA, exportId, { abortSignal: controller.signal })).rejects.toThrow("graphile_worker");
    } finally {
      await adminPool.query("ALTER SCHEMA graphile_worker_away RENAME TO graphile_worker");
    }

    expect((await exportRow(exportId))?.status).toBe("failed");
    expect(existsSync(archivePath(tenantA, exportId))).toBe(false);
    const { rows } = await adminPool.query("SELECT 1 FROM graphile_worker.jobs WHERE task_identifier = $1", [
      CORE_TASK_NAMES.TENANT_EXPORT,
    ]);
    expect(rows).toEqual([]);
  });

  it("rethrows the error that failed the export when marking it failed does not succeed either", async () => {
    await seedTenant(tenantA);
    const exportId = await requestExportIn(tenantA);
    const buildError = new Error("disk full");
    vi.spyOn(filesStorage, "writeStream").mockRejectedValue(buildError);
    const logError = vi.spyOn(logger, "error").mockImplementation(() => {});
    // The database refuses the status, as when it cannot be reached.
    await adminPool.query(
      "ALTER TABLE tenant_exports ADD CONSTRAINT refuses_failed_probe CHECK (status <> 'failed') NOT VALID",
    );
    try {
      await expect(runExport(tenantA, exportId)).rejects.toBe(buildError);
    } finally {
      await adminPool.query("ALTER TABLE tenant_exports DROP CONSTRAINT refuses_failed_probe");
    }

    expect((await exportRow(exportId))?.status).toBe("running");
    expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({ exportId }),
      "Marking a tenant export failed did not succeed",
    );
  });

  it("deletes its file and ends without an error when the sweep failed the export while it was built", async () => {
    await seedTenant(tenantA);
    const exportId = await requestExportIn(tenantA);
    const write = filesStorage.writeStream.bind(filesStorage);
    vi.spyOn(filesStorage, "writeStream").mockImplementationOnce(async (key, source, options) => {
      await adminPool.query("UPDATE tenant_exports SET created_at = created_at - interval '25 hours' WHERE id = $1", [
        exportId,
      ]);
      await runDetachedAsSystem("test", () => handleTenantExportExpirySweepTask(pool, filesStorage));
      return write(key, source, options);
    });

    await expect(runExport(tenantA, exportId)).resolves.toBeUndefined();

    expect((await exportRow(exportId))?.status).toBe("failed");
    expect(existsSync(archivePath(tenantA, exportId))).toBe(false);
  });

  it("leaves an export that is not pending, and an unknown id, untouched", async () => {
    await seedTenant(tenantA);
    const exportId = await requestExportIn(tenantA);
    await runExport(tenantA, exportId);
    const before = await exportRow(exportId);

    await runExport(tenantA, exportId);
    await expect(runExport(tenantA, randomUUID())).resolves.toBeUndefined();

    expect(await exportRow(exportId)).toEqual(before);
  });

  describe("expiry sweep", () => {
    async function readyExportIn(tenantId: string): Promise<string> {
      await seedTenant(tenantId);
      const exportId = await requestExportIn(tenantId);
      await runExport(tenantId, exportId);
      return exportId;
    }

    async function backdate(exportId: string, days: number): Promise<void> {
      await adminPool.query(
        `UPDATE tenant_exports
            SET created_at = created_at - make_interval(days => $2),
                completed_at = completed_at - make_interval(days => $2),
                expires_at = expires_at - make_interval(days => $2)
          WHERE id = $1`,
        [exportId, days],
      );
    }

    it("removes tenant A's expired export and its file and keeps tenant B's unexpired one", async () => {
      const expiredA = await readyExportIn(tenantA);
      const liveB = await readyExportIn(tenantB);
      await backdate(expiredA, 8);

      await handleTenantExportExpirySweepTask(pool, filesStorage);

      expect(await exportRow(expiredA)).toBeUndefined();
      expect(existsSync(archivePath(tenantA, expiredA))).toBe(false);
      expect((await exportRow(liveB))?.status).toBe("ready");
      expect(existsSync(archivePath(tenantB, liveB))).toBe(true);
    });

    it("logs a failed file delete and still removes the row", async () => {
      const expiredA = await readyExportIn(tenantA);
      await backdate(expiredA, 8);
      vi.spyOn(filesStorage, "delete").mockRejectedValue(new Error("storage unavailable"));
      const logError = vi.spyOn(logger, "error").mockImplementation(() => {});

      await expect(handleTenantExportExpirySweepTask(pool, filesStorage)).resolves.toBeUndefined();

      expect(await exportRow(expiredA)).toBeUndefined();
      expect(logError).toHaveBeenCalledWith(
        { errorName: "Error", tenantId: tenantA },
        "Deleting an expired tenant export archive failed",
      );
    });

    describe("an export left pending or running", () => {
      beforeEach(async () => {
        for (const tenantId of [tenantA, tenantB]) {
          await createUser(adminPool, { email: `${randomUUID()}@example.com`, passwordHash: "unused", tenantId });
        }
      });

      async function activeExportIn(tenantId: string, status: "pending" | "running"): Promise<string> {
        const exportId = await requestExportIn(tenantId);
        if (status === "running") {
          await runInTenant(tenantId, () =>
            withTransaction(pool, (client) => markTenantExportRunning(client, exportId)),
          );
        }
        return exportId;
      }

      async function ageHours(exportId: string, hours: number): Promise<void> {
        await adminPool.query(
          "UPDATE tenant_exports SET created_at = created_at - make_interval(hours => $2) WHERE id = $1",
          [exportId, hours],
        );
      }

      it.each(["pending", "running"] as const)(
        "fails a %s export older than a day, deletes its partial archive and lets the tenant request again",
        async (status) => {
          const stale = await activeExportIn(tenantA, status);
          const partial = archivePath(tenantA, stale);
          mkdirSync(dirname(partial), { recursive: true });
          writeFileSync(partial, "partial");
          await ageHours(stale, 25);

          await handleTenantExportExpirySweepTask(pool, filesStorage);

          expect((await exportRow(stale))?.status).toBe("failed");
          expect(existsSync(partial)).toBe(false);
          const replacement = await requestExportIn(tenantA);
          expect(replacement).not.toBe(stale);
          expect((await exportRow(replacement))?.status).toBe("pending");
        },
      );

      it("leaves a recent running export and another tenant's untouched", async () => {
        const recent = await activeExportIn(tenantA, "running");
        const staleB = await activeExportIn(tenantB, "running");
        await ageHours(staleB, 25);

        await handleTenantExportExpirySweepTask(pool, filesStorage);

        expect((await exportRow(recent))?.status).toBe("running");
        expect((await exportRow(staleB))?.status).toBe("failed");
      });
    });

    it("removes a failed export older than seven days and keeps a recent failed one", async () => {
      await seedTenant(tenantA);
      const failingFiles: BlobStorageWriter = {
        writeStream: (key, source) => filesStorage.writeStream(key, source, { maxBytes: 64 }),
        delete: (key) => filesStorage.delete(key),
        readStream: (key, range) => filesStorage.readStream(key, range),
      };
      const fail = async (): Promise<string> => {
        const exportId = await requestExportIn(tenantA);
        await expect(
          runExport(tenantA, exportId, {}, { files: failingFiles, mailAttachments: mailStorage }),
        ).rejects.toThrow();
        return exportId;
      };
      const oldFailed = await fail();
      const recentFailed = await fail();
      await backdate(oldFailed, 8);

      await handleTenantExportExpirySweepTask(pool, filesStorage);

      expect(await exportRow(oldFailed)).toBeUndefined();
      expect((await exportRow(recentFailed))?.status).toBe("failed");
    });
  });

  describe("of a space", () => {
    interface Person {
      userId: string;
      tenantId: string;
      email: string;
    }

    interface Space {
      id: string;
      owner: Person;
      editor: Person;
    }

    async function newPerson(): Promise<Person> {
      const tenantId = await createTestTenant(adminPool, { status: "provisioning" });
      const email = `${randomUUID()}@example.com`;
      const user = await createUser(adminPool, { email, passwordHash: "unused", tenantId });
      await provisionTenant(pool, tenantId);
      return { userId: user.id, tenantId, email };
    }

    async function newSpace(): Promise<Space> {
      const owner = await newPerson();
      const editor = await newPerson();
      const id = await createSpace(pool, { ownerUserId: owner.userId, name: "Family" });
      await joinSpace(id, editor, "editor");
      return { id, owner, editor };
    }

    const joinSpace = (spaceId: string, person: Person, role: "editor" | "viewer"): Promise<void> =>
      runAsSystem("test", () =>
        withTransaction(pool, (client) => activateMembership(client, spaceId, person.userId, role)),
      );

    /** As a route of the owner's level runs. */
    const asOwner = <T>(space: Space, person: Person, fn: (client: PoolClient) => Promise<T>): Promise<T> =>
      runInSpace(space.id, { userId: person.userId, role: "owner", ownerOnly: true }, () => withTransaction(pool, fn));

    const requestAs = async (space: Space, person: Person): Promise<string> =>
      (await asOwner(space, person, (client) => requestTenantExport(client, person.userId))).export.id;

    const listAs = async (space: Space, person: Person) =>
      asOwner(space, person, (client) => listTenantExports(client, person.userId));

    /** Out of the scope of the job, when it runs while the job writes. */
    const transfer = (space: Space): Promise<void> =>
      runDetachedAsSystem("test", () =>
        transferSpaceOwnership(pool, {
          spaceId: space.id,
          actorUserId: space.owner.userId,
          newOwnerUserId: space.editor.userId,
        }),
      );

    const downloadable = (space: Space, exportId: string) =>
      runInTenant(space.id, () => getDownloadableTenantExport(pool, exportId));

    it("has every tenant table in exactly one class", async () => {
      const classified = Object.values(SPACE_EXPORT_TABLES).flat();
      expect([...classified].sort()).toEqual(await tenantTables());

      await adminPool.query("CREATE TABLE export_probe (tenant_id uuid)");
      try {
        await adminPool.query("COMMENT ON TABLE export_probe IS 'alldots:tenancy=tenant'");
        expect((await tenantTables()).filter((name) => !(classified as string[]).includes(name))).toEqual([
          "export_probe",
        ]);
      } finally {
        await adminPool.query("DROP TABLE export_probe");
      }
    });

    it("holds the shared content and the owner's own values, and nothing of another member or of a secret", async () => {
      const space = await newSpace();
      const { owner, editor } = space;
      const viewer = await newPerson();
      await joinSpace(space.id, viewer, "viewer");
      const formerMember = await newPerson();
      await joinSpace(space.id, formerMember, "viewer");
      await runAsSystem("test", () => leaveSpace(pool, space.id, formerMember.userId));
      const databases = {
        events: await databaseIdIn(space.id, EVENTS_MODULE_ID),
        files: await databaseIdIn(space.id, "files"),
        projects: await databaseIdIn(space.id, PROJECTS_MODULE_ID),
        transcripts: await databaseIdIn(space.id, TRANSCRIPTS_MODULE_ID),
        personalServers: await databaseIdIn(owner.tenantId, MCP_SERVERS_MODULE_ID),
      };
      const chokePoint = createChokePoint(pool);
      const as = <T>(person: Person, role: SpaceMemberRole, fn: () => Promise<T>): Promise<T> =>
        runInSpace(space.id, { userId: person.userId, role }, fn);

      const fileContent = `space-file-${randomUUID()}`;
      const shared = await as(editor, "editor", async () => {
        const event = await chokePoint.createItem({
          databaseId: databases.events,
          properties: { name: "Dinner", date: "2026-12-24" },
        });
        const transcript = await chokePoint.createItem({
          databaseId: databases.transcripts,
          properties: { name: "Minutes" },
        });
        const project = await chokePoint.createItem({ databaseId: databases.projects, properties: { name: "Garden" } });
        const transcriptProperty = (await chokePoint.listProperties(databases.events)).find(
          (property) => property.key === "transcript",
        );
        if (!transcriptProperty) throw new Error("no 'transcript' property on Events");
        const relation = await chokePoint.createRelation({
          relationPropertyId: transcriptProperty.id,
          callerItemId: event.id,
          targetItemId: transcript.id,
        });
        const { blob } = await ingestUploadedFile(pool, {
          filesDatabaseId: databases.files,
          filename: "plan.txt",
          contentType: "text/plain",
          source: Readable.from([fileContent]),
          storageKeyPrefix: "files",
          maxBytes: 1024,
          storage: filesStorage,
        });
        const docId = await withTransaction(pool, async (client) => {
          const doc = await getOrCreateDoc(client, project.id, "page");
          await mutateDocWithClient(client, doc.id, "user", (ydoc) => ydoc.getText("probe").insert(0, "text"));
          return doc.id;
        });
        return {
          eventId: event.id,
          transcriptId: transcript.id,
          projectId: project.id,
          relationId: relation.id,
          blobId: blob.id,
          docId,
        };
      });

      const ownValues = { privateNote: "OWNER-NOTE", alertMinutes: 15, response: "accepted" };
      const editorValues = { privateNote: "EDITOR-NOTE", alertMinutes: 4567, response: "declined" };
      for (const [person, role, values] of [
        [owner, "owner", ownValues],
        [editor, "editor", editorValues],
      ] as const) {
        await as(person, role, () =>
          chokePoint.setPersonalValues({ itemId: shared.eventId, values }, person.userId, person.userId, {
            writerKind: "user",
          }),
        );
      }

      const { heartbeatId, runId } = await runInTenant(space.id, () =>
        withTransaction(pool, async (client) => {
          const heartbeat = await createHeartbeat(client, {
            projectItemId: shared.projectId,
            name: "Weekly look",
            rule: { kind: "interval", minutes: 5 },
            actionId: "runAgent",
          });
          const run = await createAgentRun(client, {
            triggeredBy: "user",
            task: "RUN-TASK",
            userId: owner.userId,
          });
          for (const person of [owner, editor]) {
            await writeNotification(client, {
              userId: person.userId,
              kind: NOTIFICATION_KINDS[0],
              titleParams: { toolName: "NOTIFICATION-PROBE" },
              linkHref: null,
              sourceTable: "agent_runs",
              sourceId: run.id,
              transitionInstance: randomUUID(),
            });
          }
          await raiseProblem(client, {
            userId: editor.userId,
            category: "transcription",
            kind: "transcriptionFailed",
            severity: "warning",
            sourceTable: "agent_runs",
            sourceId: run.id,
            dedupeKey: "PROBLEM-PROBE",
            occurrenceKey: run.id,
          });
          return { heartbeatId: heartbeat.id, runId: run.id };
        }),
      );

      const serverId = await runInTenant(owner.tenantId, () =>
        withTransaction(pool, async (client) => {
          const server = await createItemWithClient(client, {
            databaseId: databases.personalServers,
            properties: {
              name: "Tools",
              active: true,
              connectionConfig: { transport: "http", url: "https://mcp.example.com/ADDRESS-PROBE" },
            },
          });
          await storeCredential(client, {
            itemId: server.id,
            credentialType: "api_key",
            plaintext: "CREDENTIAL-PROBE",
          });
          return server.id;
        }),
      );
      const { mcpServerItemId } = await copyMcpServerToSpace(pool, {
        userId: owner.userId,
        mcpServerItemId: serverId,
        spaceId: space.id,
      });
      const { rows: stored } = await adminPool.query<{ ciphertext: string; connection: string }>(
        `SELECT encode(c.ciphertext, 'hex') AS ciphertext, i.properties ->> 'connectionConfig' AS connection
           FROM items i JOIN external_credentials c ON c.item_id = i.id WHERE i.id = $1`,
        [mcpServerItemId],
      );
      expect(stored[0]?.connection).toContain("ADDRESS-PROBE");

      await runInTenant(space.id, () =>
        withTransaction(pool, (client) =>
          insertMailCalendarFacts(
            client,
            shared.eventId,
            { lock: "organizedByOthers", organizer: null, attendees: [] },
            { invitedBy: owner.userId, meetingUid: "MEETING-UID-PROBE", revision: 0 },
          ),
        ),
      );

      const exportId = await requestAs(space, owner);
      await runExport(space.id, exportId);

      const row = await exportRow(exportId);
      expect(row?.status).toBe("ready");
      expect(row!.expires_at!.getTime() - row!.completed_at!.getTime()).toBe(7 * 24 * 60 * 60 * 1000);
      const entries = readZip(readFileSync(archivePath(space.id, exportId)));
      const linesOf = (table: string): Record<string, unknown>[] => {
        const file = entries.get(`tables/${table}.jsonl`);
        if (!file) throw new Error(`no '${table}' in the archive`);
        return file
          .toString("utf8")
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => z.record(z.string(), z.unknown()).parse(JSON.parse(line)));
      };
      const idsOf = (table: string): unknown[] => linesOf(table).map((row) => row.id);
      expect(linesOf("event_calendar_facts").map((facts) => Object.keys(facts).sort())).toEqual([
        ["attendees", "event_id", "lock", "organizer", "sequence", "tenant_id"],
      ]);

      const tables = [...SPACE_EXPORT_TABLES.sharedContent, ...SPACE_EXPORT_TABLES.requesterValues].sort();
      expect([...entries.keys()].sort()).toEqual(
        [
          "space.json",
          "members.json",
          "manifest.json",
          ...tables.map((name) => `tables/${name}.jsonl`),
          `blobs/${shared.blobId}`,
        ].sort(),
      );
      const manifest = manifestSchema.parse(JSON.parse(entries.get("manifest.json")!.toString("utf8")));
      expect(manifest.tables.map((table) => table.name)).toEqual(tables);
      for (const table of manifest.tables) {
        expect(table.rowCount, table.name).toBe(linesOf(table.name).length);
        if (table.name === "member_property_values") continue;
        // The name comes from `SPACE_EXPORT_TABLES` and is quoted by escapeIdentifier.
        const { rows } = await adminPool.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM ${escapeIdentifier(table.name)} WHERE tenant_id = $1`,
          [space.id],
        );
        expect(table.rowCount, table.name).toBe(Number(rows[0]?.count));
      }

      expect(JSON.parse(entries.get("space.json")!.toString("utf8"))).toEqual({
        name: "Family",
        timezone: expect.any(String),
        locale: "cs",
        createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      });
      const memberOf = (person: Person, role: SpaceMemberRole, state = "active") => ({
        userId: person.userId,
        displayName: null,
        email: person.email,
        role,
        state,
      });
      expect(JSON.parse(entries.get("members.json")!.toString("utf8"))).toEqual([
        memberOf(owner, "owner"),
        memberOf(editor, "editor"),
        memberOf(viewer, "viewer"),
        memberOf(formerMember, "viewer", "left"),
      ]);

      expect(idsOf("items")).toEqual(
        expect.arrayContaining([shared.eventId, shared.transcriptId, shared.projectId, mcpServerItemId]),
      );
      expect(idsOf("item_relations")).toContain(shared.relationId);
      expect(idsOf("docs")).toContain(shared.docId);
      expect(idsOf("project_heartbeats")).toContain(heartbeatId);
      expect(idsOf("agent_runs")).toContain(runId);
      expect(entries.get(`blobs/${shared.blobId}`)?.toString("utf8")).toBe(fileContent);

      const values = linesOf("member_property_values");
      expect(values.map((row) => row.value)).toEqual(expect.arrayContaining(Object.values(ownValues)));
      expect(values.map((row) => row.user_id)).toEqual(values.map(() => owner.userId));

      const server = linesOf("items").find((row) => row.id === mcpServerItemId);
      expect(server?.properties).toMatchObject({ name: "Tools", active: true });
      expect(server?.properties).not.toHaveProperty("connectionConfig");
      const everything = [...entries.values()].map((bytes) => bytes.toString("utf8")).join("\n");
      expect(everything).toContain("OWNER-NOTE");
      for (const withheld of [
        "EDITOR-NOTE",
        // As JSON writes the value; the digits alone may occur in an id.
        ": 4567",
        "NOTIFICATION-PROBE",
        "PROBLEM-PROBE",
        "ADDRESS-PROBE",
        "CREDENTIAL-PROBE",
        stored[0]!.ciphertext,
      ]) {
        expect(everything, withheld).not.toContain(withheld);
      }
    });

    describe("ended by a transfer of the ownership", () => {
      /** Transfers the space while the job writes the archive. */
      function transferWhileWriting(space: Space, then: () => void = () => {}): void {
        const write = filesStorage.writeStream.bind(filesStorage);
        vi.spyOn(filesStorage, "writeStream").mockImplementationOnce(async (key, source, options) => {
          await transfer(space);
          then();
          return write(key, source, options);
        });
      }

      /** A shutdown stops the build, and the space is transferred before the job queues the export again. */
      function transferAfterInterruption(space: Space, controller: AbortController): void {
        const write = filesStorage.writeStream.bind(filesStorage);
        vi.spyOn(filesStorage, "writeStream").mockImplementationOnce((key, source, options) => {
          controller.abort();
          return write(key, source, options);
        });
        const deleteFile = filesStorage.delete.bind(filesStorage);
        vi.spyOn(filesStorage, "delete").mockImplementationOnce(async (key) => {
          await transfer(space);
          await deleteFile(key);
        });
      }

      const expectEndedQuietly = async (space: Space, exportId: string): Promise<void> => {
        expect(await exportRow(exportId)).toMatchObject({ status: "failed", storage_key: null });
        expect(existsSync(archivePath(space.id, exportId))).toBe(false);
        expect(await readJobPayloadsByIdentifier(adminPool, CORE_TASK_NAMES.TENANT_EXPORT)).toEqual([]);
      };

      it("fails a pending export, whose job then does nothing", async () => {
        const space = await newSpace();
        const exportId = await requestAs(space, space.owner);

        await transfer(space);

        expect((await exportRow(exportId))?.status).toBe("failed");
        const write = vi.spyOn(filesStorage, "writeStream");
        await expect(runExport(space.id, exportId)).resolves.toBeUndefined();
        expect(write).not.toHaveBeenCalled();
        expect((await exportRow(exportId))?.status).toBe("failed");
      });

      it.each([
        ["finishes the archive", () => {}, "Tenant export was ended while it was built"],
        [
          "hits an error",
          () => {
            throw new Error("disk full");
          },
          "Tenant export failed after it had been ended",
        ],
      ] as const)(
        "fails a running export, whose job then deletes its file and ends quietly when it %s",
        async (_label, then, logged) => {
          const space = await newSpace();
          const exportId = await requestAs(space, space.owner);
          await adminPool.query("SELECT graphile_worker.remove_job($1)", [`tenantExport:${exportId}`]);
          transferWhileWriting(space, then);
          const deleteFile = vi.spyOn(filesStorage, "delete");
          const log = vi.spyOn(logger, "info");

          await expect(runExport(space.id, exportId)).resolves.toBeUndefined();

          expect(deleteFile).toHaveBeenCalledWith(`${space.id}/exports/${exportId}.zip`);
          expect(log).toHaveBeenCalledWith(expect.objectContaining({ exportId }), logged);
          await expectEndedQuietly(space, exportId);
        },
      );

      it("does not queue a running export again that a shutdown interrupted", async () => {
        const space = await newSpace();
        const exportId = await requestAs(space, space.owner);
        await adminPool.query("SELECT graphile_worker.remove_job($1)", [`tenantExport:${exportId}`]);
        const controller = new AbortController();
        transferAfterInterruption(space, controller);
        const log = vi.spyOn(logger, "info");

        await expect(runExport(space.id, exportId, { abortSignal: controller.signal })).resolves.toBeUndefined();

        expect(log).toHaveBeenCalledWith({ exportId }, "Tenant export interrupted by shutdown after it had been ended");
        await expectEndedQuietly(space, exportId);
      });

      it("expires an export whose job stores its result while the transfer waits", async () => {
        const space = await newSpace();
        const exportId = await requestAs(space, space.owner);
        const inSpace = <T>(fn: (client: PoolClient) => Promise<T>): Promise<T> =>
          runInTenant(space.id, () => withTransaction(pool, fn));
        await inSpace((client) => markTenantExportRunning(client, exportId));

        const { waited, outcome } = await actWhileHeld(
          adminPool,
          inSpace,
          (client) => markTenantExportReady(client, exportId, { storageKey: "unused", byteSize: 1 }),
          () => transfer(space),
        );

        expect(waited).toBe(true);
        expect(outcome.status).toBe("fulfilled");
        expect((await exportRow(exportId))?.status).toBe("ready");
        expect(await downloadable(space, exportId)).toBeNull();
      });

      it("leaves the partial archive of a worker that died to the next sweep", async () => {
        const space = await newSpace();
        const exportId = await requestAs(space, space.owner);
        await runInTenant(space.id, () => withTransaction(pool, (client) => markTenantExportRunning(client, exportId)));
        const partial = archivePath(space.id, exportId);
        mkdirSync(dirname(partial), { recursive: true });
        writeFileSync(partial, "partial");

        await transfer(space);
        await handleTenantExportExpirySweepTask(pool, filesStorage);

        expect((await exportRow(exportId))?.status).toBe("failed");
        expect(existsSync(partial)).toBe(false);
      });

      it("expires a ready export at once, and the sweep deletes its row and file", async () => {
        const space = await newSpace();
        const exportId = await requestAs(space, space.owner);
        await runExport(space.id, exportId);
        expect(await downloadable(space, exportId)).not.toBeNull();

        await transfer(space);

        expect(await downloadable(space, exportId)).toBeNull();
        expect(existsSync(archivePath(space.id, exportId))).toBe(true);
        await handleTenantExportExpirySweepTask(pool, filesStorage);
        expect(await exportRow(exportId)).toBeUndefined();
        expect(existsSync(archivePath(space.id, exportId))).toBe(false);
      });

      it("leaves a failed and an expired export as they are", async () => {
        const space = await newSpace();
        const expired = await requestAs(space, space.owner);
        await runExport(space.id, expired);
        // Nothing in production moves an expiry into the past.
        await adminPool.query("UPDATE tenant_exports SET expires_at = now() - interval '1 hour' WHERE id = $1", [
          expired,
        ]);
        const failed = await requestAs(space, space.owner);
        await runInTenant(space.id, () =>
          withTransaction(pool, async (client) => {
            await markTenantExportRunning(client, failed);
            await markTenantExportFailed(client, failed);
          }),
        );
        const before = [await exportRow(expired), await exportRow(failed)];

        await transfer(space);

        expect([await exportRow(expired), await exportRow(failed)]).toEqual(before);
      });

      it("is refused to a request that waited for the transfer", async () => {
        const space = await newSpace();
        const { waited, outcome } = await actWhileHeld(
          adminPool,
          (fn) => runAsSystem("test", () => withTransaction(pool, fn)),
          async (client) => {
            await lockSpaceMemberships(client, space.id, [space.owner.userId, space.editor.userId]);
            await setMembershipRole(client, space.id, space.owner.userId, "editor");
            await setMembershipRole(client, space.id, space.editor.userId, "owner");
          },
          () => requestAs(space, space.owner),
        );

        expect(waited).toBe(true);
        expect(outcome).toMatchObject({
          status: "rejected",
          reason: { status: 403, code: "space_owner_required" },
        });
        expect(await listAs(space, space.editor)).toEqual([]);
      });

      it("fails the export of a request that commits first", async () => {
        const space = await newSpace();
        let exportId = "";
        const { waited, outcome } = await actWhileHeld(
          adminPool,
          (fn) => asOwner(space, space.owner, fn),
          async (client) => {
            exportId = (await requestTenantExport(client, space.owner.userId)).export.id;
          },
          () => transfer(space),
        );

        expect(waited).toBe(true);
        expect(outcome.status).toBe("fulfilled");
        expect((await exportRow(exportId))?.status).toBe("failed");
      });

      it("shows the new owner an empty list and gives them an export of their own", async () => {
        const space = await newSpace();
        const ready = await requestAs(space, space.owner);
        await runExport(space.id, ready);
        const pending = await requestAs(space, space.owner);
        expect((await listAs(space, space.owner)).map((row) => row.id)).toEqual([pending, ready]);

        await transfer(space);

        expect(await listAs(space, space.editor)).toEqual([]);
        const own = await requestAs(space, space.editor);
        expect([ready, pending]).not.toContain(own);
        await runExport(space.id, own);
        expect(await listAs(space, space.editor)).toEqual([expect.objectContaining({ id: own, status: "ready" })]);
      });
    });

    it("is removed with the space, its row and its file", async () => {
      const space = await newSpace();
      const exportId = await requestAs(space, space.owner);
      await runExport(space.id, exportId);

      await deleteSpace(pool, { spaceId: space.id, actorUserId: space.owner.userId, confirmName: "Family" });
      await handleTenantPurgeTask(pool, { files: filesDir, mailAttachments: mailDir });

      expect(await exportRow(exportId)).toBeUndefined();
      expect(existsSync(archivePath(space.id, exportId))).toBe(false);
    });
  });
});
