import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import "../domainWriteHooks.js";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { createRuntimeRolePool, getTenantZeroId, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { createItemWithClient } from "../chokePoint/itemWrites.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { withTransaction } from "../db/pool.js";
import { seedSystem } from "../seed/seedSystem.js";
import { ensureMailAccountSyncState } from "../mail/mailAccountSyncStateStore.js";
import {
  GMAIL_ARCHIVE_PROVIDER_ID,
  reconcileGmailAccount,
  type GmailLabelRef,
  type GmailMailClient,
} from "../mail/gmailReconcile.js";
import type { BlobStorageWriter } from "../mail/blobStorage.js";
import { gmailHistory, recentGmailListing } from "../testSupport/gmailListing.js";
import { UNGUARDED_MAIL_SYNC_PASS } from "../testSupport/mailSyncPass.js";

let admin: Pool;
let pool: Pool;
let tenantId: string;

const storage: BlobStorageWriter = {
  async writeStream() {
    return { byteSize: 0, contentHash: "0" };
  },
  async delete() {},
  readStream: () => {
    throw new Error("not used");
  },
};

const LABELS: GmailLabelRef[] = [
  { id: "INBOX", name: "INBOX", type: "system" },
  { id: "SENT", name: "SENT", type: "system" },
  { id: "DRAFT", name: "DRAFT", type: "system" },
  { id: "UNREAD", name: "UNREAD", type: "system" },
  { id: "STARRED", name: "STARRED", type: "system" },
  { id: "IMPORTANT", name: "IMPORTANT", type: "system" },
  { id: "CHAT", name: "CHAT", type: "system" },
  { id: "CATEGORY_PROMOTIONS", name: "CATEGORY_PROMOTIONS", type: "system" },
  { id: "Label_1", name: "Work", type: "user" },
];

function gmailClient(messages: Record<string, string[]>): GmailMailClient {
  return {
    getCurrentHistoryId: async () => "100",
    listHistorySince: async () => gmailHistory("101", Object.keys(messages)),
    listMessageIds: recentGmailListing(Object.keys(messages)),
    fetchMessage: async (id) => ({
      id,
      threadId: `t-${id}`,
      labelIds: messages[id] ?? [],
      message: { messageId: `<${id}@x>`, envelope: { from: { address: "a@x.com" } }, subject: id, attachments: [] },
    }),
    listLabels: async () => LABELS,
    modifyMessageLabels: async () => {},
  };
}

interface Setup {
  mailboxItemId: string;
  emailsDatabaseId: string;
  filesDatabaseId: string;
  foldersDatabaseId: string;
  folderRelationPropertyId: string;
  mailboxFolderRelationPropertyId: string;
  attachmentsRelationPropertyId: string;
  storage: BlobStorageWriter;
  storageKeyPrefix: string;
}

async function setup(scopeTenant = tenantId): Promise<Setup> {
  return runInTenant(scopeTenant, () =>
    withTransaction(pool, async (client) => {
      const [emails, files, folders, mailboxes] = await Promise.all(
        ["emails", "files", "folders", "mailboxes"].map((m) => getDatabaseByModuleId(client, m)),
      );
      if (!emails || !files || !folders || !mailboxes) throw new Error("mail databases were not seeded");
      const folderProperty = await getPropertyByKey(client, emails.id, "folder");
      const attachmentsProperty = await getPropertyByKey(client, emails.id, "attachments");
      const mailboxProperty = await getPropertyByKey(client, folders.id, "mailbox");
      if (!folderProperty || !attachmentsProperty || !mailboxProperty) throw new Error("schema missing");
      const mailbox = await createItemWithClient(client, {
        databaseId: mailboxes.id,
        properties: { name: "M", provider: "gmail" },
      });
      await ensureMailAccountSyncState(client, { itemId: mailbox.id, syncMode: "gmail_api" });
      return {
        mailboxItemId: mailbox.id,
        emailsDatabaseId: emails.id,
        filesDatabaseId: files.id,
        foldersDatabaseId: folders.id,
        folderRelationPropertyId: folderProperty.id,
        mailboxFolderRelationPropertyId: mailboxProperty.id,
        attachmentsRelationPropertyId: attachmentsProperty.id,
        storage,
        storageKeyPrefix: "test",
      };
    }),
  );
}

async function sync(params: Setup, messages: Record<string, string[]>): Promise<void> {
  await runInTenant(tenantId, () =>
    reconcileGmailAccount(pool, gmailClient(messages), { ...params, pass: UNGUARDED_MAIL_SYNC_PASS }),
  );
}

async function folderProviderIds(params: Setup): Promise<string[]> {
  const { rows } = await admin.query<{ pid: string }>(
    `SELECT properties ->> 'providerId' AS pid FROM items WHERE database_id = $1 AND deleted_at IS NULL ORDER BY 1`,
    [params.foldersDatabaseId],
  );
  return rows.map((r) => r.pid);
}

async function foldersOf(params: Setup, providerMessageId: string): Promise<string[]> {
  const { rows } = await admin.query<{ pid: string }>(
    `SELECT f.properties ->> 'providerId' AS pid
       FROM mail_message_meta m
       JOIN item_relations r ON r.item_a = m.item_id OR r.item_b = m.item_id
       JOIN items f ON f.id = CASE WHEN r.item_a = m.item_id THEN r.item_b ELSE r.item_a END
      WHERE m.provider_message_id = $1 AND f.database_id = $2 AND f.deleted_at IS NULL
      ORDER BY 1`,
    [providerMessageId, params.foldersDatabaseId],
  );
  return rows.map((r) => r.pid);
}

describe("Gmail label folders (issue #1496)", () => {
  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data");
  });

  beforeEach(async () => {
    await resetDatabase(admin);
    tenantId = getTenantZeroId();
    await runInTenant(tenantId, () => seedSystem(pool));
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("creates folders only for user labels, the five system labels and Archive", async () => {
    const params = await setup();
    await sync(params, { m1: ["INBOX", "UNREAD", "CATEGORY_PROMOTIONS"] });
    expect(await folderProviderIds(params)).toEqual(
      ["DRAFT", "INBOX", "Label_1", "SENT", GMAIL_ARCHIVE_PROVIDER_ID].sort(),
    );
    expect(await foldersOf(params, "m1")).toEqual(["INBOX"]);
  });

  it("puts archived mail in Archive, a sent mail and a draft not", async () => {
    const params = await setup();
    await sync(params, {
      archived: ["IMPORTANT", "UNREAD"],
      withUserLabel: ["Label_1"],
      sent: ["SENT"],
      draft: ["DRAFT", "UNREAD"],
    });
    expect(await foldersOf(params, "archived")).toEqual([GMAIL_ARCHIVE_PROVIDER_ID]);
    expect(await foldersOf(params, "withUserLabel")).toEqual(["Label_1", GMAIL_ARCHIVE_PROVIDER_ID].sort());
    expect(await foldersOf(params, "sent")).toEqual(["SENT"]);
    expect(await foldersOf(params, "draft")).toEqual(["DRAFT"]);
  });

  it("ingests a message with no labels into Archive", async () => {
    const params = await setup();
    await sync(params, { bare: [] });
    expect(await foldersOf(params, "bare")).toEqual([GMAIL_ARCHIVE_PROVIDER_ID]);
  });

  it("removes the Archive edge when the message moves back to the inbox, and the INBOX edge when archived", async () => {
    const params = await setup();
    await sync(params, { m1: ["UNREAD"] });
    expect(await foldersOf(params, "m1")).toEqual([GMAIL_ARCHIVE_PROVIDER_ID]);
    await sync(params, { m1: ["INBOX"] });
    expect(await foldersOf(params, "m1")).toEqual(["INBOX"]);
    await sync(params, { m1: [] });
    expect(await foldersOf(params, "m1")).toEqual([GMAIL_ARCHIVE_PROVIDER_ID]);
  });

  it("trashes a message Gmail reports deleted and drops its meta row, leaving the others", async () => {
    const params = await setup();
    await sync(params, { m1: ["INBOX"], m2: ["INBOX"] });
    const deletedGmail: GmailMailClient = {
      ...gmailClient({ m2: ["INBOX"] }),
      listHistorySince: async () => gmailHistory("102", [], ["m1"]),
      fetchMessage: async () => null,
    };
    await runInTenant(tenantId, () =>
      reconcileGmailAccount(pool, deletedGmail, { ...params, pass: UNGUARDED_MAIL_SYNC_PASS }),
    );
    const { rows } = await admin.query<{ subject: string; trashed: boolean; meta: boolean }>(
      `SELECT i.properties ->> 'name' AS subject, i.deleted_at IS NOT NULL AS trashed,
              EXISTS (SELECT 1 FROM mail_message_meta m WHERE m.item_id = i.id) AS meta
         FROM items i WHERE i.database_id = $1 ORDER BY 1`,
      [params.emailsDatabaseId],
    );
    expect(rows).toEqual([
      { subject: "m1", trashed: true, meta: false },
      { subject: "m2", trashed: false, meta: true },
    ]);
    expect(await foldersOf(params, "m2")).toEqual(["INBOX"]);
  });

  it("renames the Folder of a renamed label and retires the Folder of a deleted label once it is empty", async () => {
    const params = await setup();
    const withLabels = (labels: GmailLabelRef[], messages: Record<string, string[]>): GmailMailClient => ({
      ...gmailClient(messages),
      listLabels: async () => labels,
    });
    const work = (name: string): GmailLabelRef => ({ id: "Label_1", name, type: "user" });
    const systemLabels = LABELS.filter((label) => label.type === "system");
    const pass = (gmail: GmailMailClient) =>
      runInTenant(tenantId, () => reconcileGmailAccount(pool, gmail, { ...params, pass: UNGUARDED_MAIL_SYNC_PASS }));
    const folderNames = async (): Promise<Array<{ pid: string; name: string }>> => {
      const { rows } = await admin.query<{ pid: string; name: string }>(
        `SELECT properties ->> 'providerId' AS pid, properties ->> 'name' AS name FROM items
          WHERE database_id = $1 AND deleted_at IS NULL AND properties ->> 'providerId' = 'Label_1'`,
        [params.foldersDatabaseId],
      );
      return rows;
    };

    await pass(withLabels([...systemLabels, work("Work")], { m1: ["INBOX", "Label_1"] }));
    await pass(withLabels([...systemLabels, work("Práce")], { m1: ["INBOX", "Label_1"] }));
    expect(await folderNames()).toEqual([{ pid: "Label_1", name: "Práce" }]);

    // Gone from the label list while a message is still linked to it: kept until the message leaves it.
    const stillLinked = withLabels(systemLabels, {});
    stillLinked.listHistorySince = async () => gmailHistory("103");
    await pass(stillLinked);
    expect(await folderNames()).toEqual([{ pid: "Label_1", name: "Práce" }]);

    const relabelled = withLabels(systemLabels, { m1: ["INBOX"] });
    relabelled.listHistorySince = async () => gmailHistory("104", ["m1"]);
    await pass(relabelled);
    expect(await foldersOf(params, "m1")).toEqual(["INBOX"]);
    await pass(stillLinked);
    expect(await folderNames()).toEqual([]);
    expect(await folderProviderIds(params)).toEqual(["DRAFT", "INBOX", "SENT", GMAIL_ARCHIVE_PROVIDER_ID].sort());
  });

  it("rejects missing and system tenant scope before Gmail reconciliation queries or provider calls", async () => {
    const params = await setup();
    const connect = vi.spyOn(pool, "connect");
    const gmail = gmailClient({});
    const listLabels = vi.spyOn(gmail, "listLabels");
    try {
      const passParams = { ...params, pass: UNGUARDED_MAIL_SYNC_PASS };
      await expect(reconcileGmailAccount(pool, gmail, passParams)).rejects.toThrow(/tenant scope/i);
      await expect(
        runAsSystem("gmail-scope-test", () => reconcileGmailAccount(pool, gmail, passParams)),
      ).rejects.toThrow(/tenant scope/i);
      expect(connect).not.toHaveBeenCalled();
      expect(listLabels).not.toHaveBeenCalled();
    } finally {
      connect.mockRestore();
    }
  });
});
