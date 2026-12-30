import "../../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import type { Pool } from "pg";
import { runAsSystem, runDetachedAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createUser } from "../../auth/usersStore.js";
import { getBlob } from "../../blobs/blobsStore.js";
import { ingestUploadedFile } from "../../blobs/fileUploadStore.js";
import { createChokePoint } from "../../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { itemDeleteWithClient } from "../../chokePoint/itemTrash.js";
import { withTransaction } from "../../db/pool.js";
import { readPageMarkdown } from "../../docs/pageMarkdown.js";
import { createActionQueueAffinity } from "../../scheduler/actions.js";
import { activateMembership, setMembershipRole } from "../../tenancy/membershipsStore.js";
import { provisionTenant } from "../../tenancy/provisionTenant.js";
import {
  changeSpaceMemberRole,
  leaveSpace,
  removeSpaceMember,
  transferSpaceOwnership,
} from "../../tenancy/spaceMembers.js";
import { holdTransaction, outcomeOf } from "../../testSupport/heldTransaction.js";
import { waitForBackendBlockedBy } from "../../testSupport/lockWaits.js";
import { losingAnswerOfCommit, losingAnswerOfCommitAfter } from "../../testSupport/lostConnection.js";
import {
  createMoveFixtureIngest,
  createMoveFixtureMailbox,
  MOVE_FIXTURE_CLIENT_ADDRESS,
  MOVE_FIXTURE_OWN_ADDRESS,
  moveFixtureThreadOf,
  type MoveFixtureMailbox,
} from "../../testSupport/mailThreadMoveFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { LocalFsBlobStorageWriter } from "../blobStorage.js";
import { createMailAttachmentSaveRouteHandler } from "../mailAttachmentSave.js";
import type { MailContentRouteDependencies } from "../mailMessageContent.js";
import { reassignThread } from "../mailMessageMetaStore.js";
import { getMailThreadDetail } from "../mailThreadDetail.js";
import {
  createMailAttachmentCopyToSpaceRouteHandler,
  createMailThreadSpaceTaskRouteHandler,
} from "../mailThreadSpaceCopyRoutes.js";
import {
  createMailThreadSpaceProjectClearRouteHandler,
  createMailThreadSpaceProjectSetRouteHandler,
} from "../mailThreadSpaceProjectRoutes.js";
import { AttachmentCapExceededError, MAX_ATTACHMENT_BYTES } from "../providerTypes.js";
import { createSeededSpace, endSpace } from "../../testSupport/spaceFixtures.js";

const SPACE_NAME = "Shared";
const SUBJECT = "Confidential offer from the client";
const FILENAME = "report.pdf";
const LINK_CHANGED = { status: 409, code: "mail_thread_link_changed" };
const READ_ONLY = { status: 403, code: "space_read_only" };
const PDF = Buffer.from(`%PDF-1.4 ${"report ".repeat(200)}`);
/** A cutoff every trashed row is older than. */
const EVERYTHING_EXPIRED = new Date("2999-01-01T00:00:00Z");

interface Member {
  userId: string;
  tenantId: string;
}

interface TestThread {
  threadId: string;
  emailId: string;
}

type Stored = "stored" | "remote";

let admin: Pool;
let pool: Pool;
let filesRoot: string;
let mailRoot: string;
let owner: Member;
let spaceId: string;
/** Two projects of the space, unrelated to each other. */
let garden: string;
let kitchen: string;
let mailbox: MoveFixtureMailbox;
let ingest: ReturnType<typeof createMoveFixtureIngest>;
let messages = 0;

/** What the provider answers for the bytes of an attachment; replaced by a test that needs another answer. */
let provide: () => Promise<Readable | null>;
/** The fetches the throttle was asked for, by user. */
let fetches: string[];
let fetchLimit: number;
/** Runs when the space's ingest has written the bytes and before its transaction begins. */
let afterBytesStored: () => Promise<void>;

class HookedFilesStorage extends LocalFsBlobStorageWriter {
  override async writeStream(...args: Parameters<LocalFsBlobStorageWriter["writeStream"]>) {
    const written = await super.writeStream(...args);
    await afterBytesStored();
    return written;
  }
}

async function newMember(): Promise<Member> {
  const tenantId = await createTestTenant(admin, { status: "provisioning" });
  const user = await createUser(admin, { email: `${randomUUID()}@example.test`, passwordHash: "unused", tenantId });
  await provisionTenant(pool, tenantId);
  return { userId: user.id, tenantId };
}

const newSpace = (member: Member): Promise<string> =>
  createSeededSpace(pool, { ownerUserId: member.userId, name: SPACE_NAME });

async function newSpaceMember(role: "editor" | "viewer"): Promise<Member> {
  const member = await newMember();
  await runAsSystem("test", () =>
    withTransaction(pool, (client) => activateMembership(client, spaceId, member.userId, role)),
  );
  return member;
}

const transfer = (from: Member, to: Member): Promise<void> =>
  runAsSystem("test", () =>
    transferSpaceOwnership(pool, { spaceId, actorUserId: from.userId, newOwnerUserId: to.userId }),
  );

const changeRole = (actor: Member, member: Member, role: "editor" | "viewer"): Promise<unknown> =>
  runAsSystem("test", () =>
    changeSpaceMemberRole(pool, { spaceId, actorUserId: actor.userId, memberUserId: member.userId, role }),
  );

/** An editor of the space with a mailbox of their own and a conversation of it added to `garden`. */
async function editorWithThread(held: Stored = "stored", bytes: Buffer = PDF) {
  const editor = await newSpaceMember("editor");
  const box = await runInTenant(editor.tenantId, () =>
    createMoveFixtureMailbox(pool, { name: "Own", kind: "gmail", ownAddress: MOVE_FIXTURE_OWN_ADDRESS }),
  );
  const thread = await newThread(held, bytes, editor, box);
  await link(thread.threadId, garden, spaceId, editor);
  return { editor, box, thread };
}

/** Run inside the tenant the database belongs to. */
async function databaseId(moduleId: string): Promise<string> {
  const database = await withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId));
  if (!database) throw new Error(`Missing ${moduleId}`);
  return database.id;
}

/** Run inside the tenant the property belongs to. */
async function propertyId(moduleId: string, key: string): Promise<string> {
  const properties = await createChokePoint(pool).listProperties(await databaseId(moduleId));
  const property = properties.find((entry) => entry.key === key);
  if (!property) throw new Error(`Missing ${moduleId}.${key}`);
  return property.id;
}

const newProject = (tenantId: string, name: string): Promise<string> =>
  runInTenant(tenantId, async () => {
    const item = await createChokePoint(pool).createItem({
      databaseId: await databaseId("projects"),
      properties: { name },
    });
    return item.id;
  });

const trashItem = (tenantId: string, moduleId: string, itemId: string): Promise<void> =>
  runInTenant(tenantId, async () => {
    expect(await createChokePoint(pool).softDeleteItem(await databaseId(moduleId), itemId)).not.toBeNull();
  });

const purgeItem = async (tenantId: string, moduleId: string, itemId: string): Promise<void> => {
  await trashItem(tenantId, moduleId, itemId);
  await runInTenant(tenantId, () => createChokePoint(pool).purgeExpiredTrashSubtree(itemId, EVERYTHING_EXPIRED));
};

const asOwner = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(owner.tenantId, fn);
const inSpace = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(spaceId, fn);

/** One message in the owner's Inbox with one attachment, whose bytes the user's storage or only the provider holds. */
function newThread(
  held: Stored = "stored",
  bytes: Buffer = PDF,
  member: Member = owner,
  box: MoveFixtureMailbox = mailbox,
): Promise<TestThread> {
  messages += 1;
  const part = {
    filename: FILENAME,
    contentType: "application/pdf",
    contentId: null,
    disposition: "attachment" as const,
  };
  return runInTenant(member.tenantId, async () => {
    const emailId = await ingest({
      id: `<${messages}-${randomUUID()}@example.test>`,
      day: messages,
      mailbox: box,
      folders: ["inbox"],
      subject: SUBJECT,
      content:
        held === "stored"
          ? {
              contentState: "full",
              bodyText: "The price is confidential",
              attachments: [{ ...part, openStream: () => Readable.from([bytes]) }],
            }
          : {
              contentState: "index",
              snippet: "The price is confidential",
              attachments: [{ ...part, providerPart: "1", byteSize: bytes.length }],
            },
    });
    return { threadId: await moveFixtureThreadOf(pool, emailId), emailId };
  });
}

const link = (threadId: string, projectId: string, space = spaceId, member: Member = owner) =>
  runInTenant(member.tenantId, () =>
    createMailThreadSpaceProjectSetRouteHandler(pool)({
      params: { threadId },
      body: { spaceId: space, projectId },
      identity: { user: { id: member.userId } },
    }),
  );

const unlink = (threadId: string) =>
  asOwner(() =>
    createMailThreadSpaceProjectClearRouteHandler(pool)({
      params: { threadId },
      req: {},
      identity: { user: { id: owner.userId } },
    }),
  );

/** Replaces the thread's links by one. */
async function moveLink(threadId: string, projectId: string, space = spaceId): Promise<void> {
  await unlink(threadId);
  await link(threadId, projectId, space);
}

async function linkedThread(held: Stored = "stored", bytes: Buffer = PDF): Promise<TestThread> {
  const thread = await newThread(held, bytes);
  await link(thread.threadId, garden);
  return thread;
}

interface Target {
  spaceId: string;
  projectId: string;
}

/** What `linkedThread` links a thread to, and so what a person is shown who has not seen the link move. */
const gardenTarget = (): Target => ({ spaceId, projectId: garden });

interface TaskRequest {
  /** What the person was shown; sent next to `body`. */
  shown?: Target;
  body?: Record<string, unknown> | null;
  key?: string;
  member?: Member;
  /** The pool the handler runs on. */
  on?: Pool;
}

const makeTask = (
  threadId: string,
  { shown = gardenTarget(), body = { name: "Order soil" }, key, member = owner, on = pool }: TaskRequest = {},
) =>
  runInTenant(member.tenantId, () =>
    createMailThreadSpaceTaskRouteHandler(on)({
      params: { threadId },
      body: body === null ? null : { ...shown, ...body },
      identity: { user: { id: member.userId } },
      req: { headers: key === undefined ? {} : { "idempotency-key": key } },
    }),
  );

/** `PDF` as an upload of the tenant named `uploaded.pdf`. */
const uploadPdf = (tenantId: string) =>
  runInTenant(tenantId, async () =>
    ingestUploadedFile(pool, {
      filesDatabaseId: await databaseId("files"),
      filename: "uploaded.pdf",
      contentType: "application/pdf",
      source: Readable.from([PDF]),
      storageKeyPrefix: "files",
      maxBytes: MAX_ATTACHMENT_BYTES,
      storage: new LocalFsBlobStorageWriter(filesRoot),
    }),
  );

const attachmentOf = async (emailId: string): Promise<{ id: string; blobId: string | null }> => {
  const { rows } = await admin.query<{ id: string; blobId: string | null }>(
    `SELECT id, blob_id AS "blobId" FROM mail_attachments WHERE message_item_id = $1`,
    [emailId],
  );
  const [row] = rows;
  if (!row) throw new Error("No attachment row");
  return row;
};

const dependencies = (): MailContentRouteDependencies => ({
  mailContent: {
    createGmailClient: () => ({
      fetchMessage: () => Promise.reject(new Error("The copy reads no message")),
      searchMessageIds: () => Promise.reject(new Error("The copy searches nothing")),
      openAttachmentContent: () => provide(),
    }),
    attachmentStorage: new LocalFsBlobStorageWriter(mailRoot),
    filesStorage: new HookedFilesStorage(filesRoot),
  },
  throttle: {
    tryAcquire: (_action, userId) => {
      fetches.push(userId);
      return fetches.length <= fetchLimit ? { granted: true } : { granted: false, retryAfterSeconds: 42 };
    },
  },
});

interface CopyRequest {
  attachmentId?: string;
  member?: Member;
  shown?: Target;
  body?: Record<string, unknown> | null;
  on?: Pool;
}

async function copy(emailId: string, options: CopyRequest = {}) {
  const { member = owner, shown = gardenTarget(), body = {}, on = pool } = options;
  const attachmentId = options.attachmentId ?? (await attachmentOf(emailId)).id;
  return runInTenant(member.tenantId, () =>
    createMailAttachmentCopyToSpaceRouteHandler(
      on,
      dependencies(),
    )({
      params: { emailId, attachmentId },
      body: body === null ? null : { ...shown, ...body },
      identity: { user: { id: member.userId } },
    }),
  );
}

/** Every file of a storage root, by its key. */
async function filesUnder(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
    .sort();
}

/** What a request could have written in the two tenants and both storages, read as the superuser. */
async function written(tenantIds: string[] = [owner.tenantId, spaceId]) {
  const rowsOf = async (text: string) => (await admin.query<{ row: string }>(text, [tenantIds])).rows;
  return {
    items: await rowsOf("SELECT id || '/' || version AS row FROM items WHERE tenant_id = ANY($1) ORDER BY 1"),
    edges: await rowsOf("SELECT id::text AS row FROM item_relations WHERE tenant_id = ANY($1) ORDER BY 1"),
    blobs: await rowsOf("SELECT id || '/' || storage_key AS row FROM blobs WHERE tenant_id = ANY($1) ORDER BY 1"),
    attachments: await rowsOf(
      "SELECT id || '/' || coalesce(blob_id::text, '') AS row FROM mail_attachments WHERE tenant_id = ANY($1) ORDER BY 1",
    ),
    links: await rowsOf(
      "SELECT item_a || '/' || item_b AS row FROM personal_space_links WHERE tenant_id = ANY($1) ORDER BY 1",
    ),
    jobs: await rowsOf(
      `SELECT j.id::text AS row FROM graphile_worker._private_jobs j
        WHERE (j.payload::jsonb->>'tenantId')::uuid = ANY($1) ORDER BY 1`,
    ),
    answers: await rowsOf("SELECT key AS row FROM idempotent_responses WHERE tenant_id = ANY($1) ORDER BY 1"),
    files: await filesUnder(filesRoot),
    mailFiles: await filesUnder(mailRoot),
  };
}

const itemsOf = async (tenantId: string, moduleId: string) =>
  runInTenant(tenantId, async () => {
    const { rows } = await pool.query<{ id: string; properties: Record<string, unknown>; created_by: string | null }>(
      `SELECT i.id, i.properties, i.created_by FROM items i
        WHERE i.database_id = $1 AND i.deleted_at IS NULL ORDER BY i.created_at, i.id`,
      [await databaseId(moduleId)],
    );
    return rows;
  });

/** The project edges of an item of the space, as ids. */
const projectsOf = (moduleId: string, itemId: string, key: string): Promise<string[]> =>
  inSpace(async () => {
    const edges = await createChokePoint(pool).listItemRelations(itemId, await propertyId(moduleId, key));
    return (edges ?? []).map((edge) => edge.targetItemId).sort();
  });

/** A Files item of the space as a member with `role` reads it, with its bytes. */
const downloadAs = (member: Member, role: "owner" | "editor" | "viewer", fileItemId: string) =>
  runAsSystem("test", () =>
    runInSpace(spaceId, { userId: member.userId, role }, async () => {
      const item = await createChokePoint(pool).getItem(await databaseId("files"), fileItemId);
      const file = item?.properties.file;
      if (typeof file !== "object" || file === null || !("blobId" in file) || typeof file.blobId !== "string")
        throw new Error("The Files item has no blob");
      const { blobId } = file;
      const blob = await withTransaction(pool, (client) => getBlob(client, blobId));
      if (!blob) throw new Error("The space has no such blob");
      return {
        name: item?.properties.name,
        type: item?.properties.type,
        mimeType: blob.mimeType,
        storageKey: blob.storageKey,
        bytes: await buffer(new LocalFsBlobStorageWriter(filesRoot).readStream(blob.storageKey)),
      };
    }),
  );

describe("what an owner or editor makes in the linked space from a mail thread", () => {
  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data", { max: 8 });
  });

  beforeEach(async () => {
    await resetDatabase(admin);
    filesRoot = await mkdtemp(join(tmpdir(), "alldots-mail-space-copy-files-"));
    mailRoot = await mkdtemp(join(tmpdir(), "alldots-mail-space-copy-mail-"));
    messages = 0;
    fetches = [];
    fetchLimit = Number.MAX_SAFE_INTEGER;
    afterBytesStored = () => Promise.resolve();
    provide = () => Promise.resolve(Readable.from([PDF]));
    owner = await newMember();
    spaceId = await newSpace(owner);
    garden = await newProject(spaceId, "Garden");
    kitchen = await newProject(spaceId, "Kitchen");
    mailbox = await asOwner(() =>
      createMoveFixtureMailbox(pool, { name: "Personal", kind: "gmail", ownAddress: MOVE_FIXTURE_OWN_ADDRESS }),
    );
    ingest = createMoveFixtureIngest(pool, new LocalFsBlobStorageWriter(mailRoot));
  });

  afterEach(async () => {
    await rm(filesRoot, { recursive: true, force: true });
    await rm(mailRoot, { recursive: true, force: true });
  });

  afterAll(async () => {
    await pool.end();
    await admin.end();
  });

  describe("a task", () => {
    it("is in the space for an editor and a viewer with its name, day and project, made by the owner, and names nothing of the mail", async () => {
      const { threadId, emailId } = await linkedThread();
      const personalBefore = await written([owner.tenantId]);
      const [editor, viewer] = [await newSpaceMember("editor"), await newSpaceMember("viewer")];

      const answer = await makeTask(threadId, { body: { name: "  Order soil ", date: "2099-12-24" } });

      expect(answer).toEqual({ status: 201, body: { spaceId, taskId: expect.any(String) } });
      const { taskId } = answer.body;
      for (const [member, role] of [
        [editor, "editor"],
        [viewer, "viewer"],
      ] as const) {
        const seen = await runAsSystem("test", () =>
          runInSpace(spaceId, { userId: member.userId, role }, async () => {
            const chokePoint = createChokePoint(pool);
            return {
              item: await chokePoint.getItem(await databaseId("tasks"), taskId),
              links: (await chokePoint.getValueLinksForItems([taskId])).get(taskId),
              edges: await chokePoint.listItemRelations(taskId),
              page: await withTransaction(pool, (client) => readPageMarkdown(client, taskId)),
            };
          }),
        );
        expect(seen.item).toMatchObject({
          properties: { name: "Order soil", date: "2099-12-24" },
          createdBy: owner.userId,
        });
        expect(seen.edges?.map((edge) => edge.targetItemId)).toEqual([garden]);
        expect(seen.page.markdown).toBe("");
        const everything = JSON.stringify(seen);
        for (const ofTheMail of [threadId, emailId, SUBJECT, MOVE_FIXTURE_CLIENT_ADDRESS, "confidential"])
          expect(everything).not.toContain(ofTheMail);
      }
      expect(await projectsOf("tasks", taskId, "project")).toEqual([garden]);
      // The personal tenant keeps no pointer to it, the thread's own tasks included.
      expect(await written([owner.tenantId])).toEqual(personalBefore);
      const detail = await asOwner(() =>
        withTransaction(pool, (client) => getMailThreadDetail(client, threadId, false)),
      );
      expect(detail.tasks).toEqual([]);
    });

    it("assigns the task to who makes it from the conversation", async () => {
      const { threadId } = await linkedThread();
      await makeTask(threadId);
      const [task] = await itemsOf(spaceId, "tasks");
      expect(task?.properties.assignees).toEqual([owner.userId]);
    });

    it("has no day when none was given", async () => {
      const { threadId } = await linkedThread();
      await makeTask(threadId);
      const [task] = await itemsOf(spaceId, "tasks");
      expect(task?.properties.date ?? null).toBeNull();
    });

    it("answers a repeated key with the same task, makes a second one for another key and refuses the key for another request", async () => {
      const { threadId } = await linkedThread();

      const first = await makeTask(threadId, { key: "key-1" });
      expect(await makeTask(threadId, { key: "key-1" })).toEqual(first);
      const second = await makeTask(threadId, { key: "key-2" });
      expect(second.body.taskId).not.toBe(first.body.taskId);
      await expect(makeTask(threadId, { key: "key-1", body: { name: "Other" } })).rejects.toMatchObject({
        status: 400,
      });
      await makeTask(threadId);
      await makeTask(threadId);

      expect(await itemsOf(spaceId, "tasks")).toHaveLength(4);
    });

    it("refuses a repeated key after the link moved, for the old target and for another project of the space, and makes a task in another space", async () => {
      const { threadId } = await linkedThread();
      const first = await makeTask(threadId, { key: "key-1" });

      const toKitchen = { spaceId, projectId: kitchen };
      await moveLink(threadId, kitchen);
      await expect(makeTask(threadId, { key: "key-1" })).rejects.toMatchObject(LINK_CHANGED);
      await expect(makeTask(threadId, { key: "key-1", shown: toKitchen })).rejects.toMatchObject({
        status: 400,
        code: "validation_failed",
      });
      expect((await itemsOf(spaceId, "tasks")).map((task) => task.id)).toEqual([first.body.taskId]);

      const otherSpace = await newSpace(owner);
      const elsewhereTarget = { spaceId: otherSpace, projectId: await newProject(otherSpace, "Elsewhere") };
      await moveLink(threadId, elsewhereTarget.projectId, otherSpace);
      const elsewhere = await makeTask(threadId, { key: "key-1", shown: elsewhereTarget });
      expect(elsewhere.body.spaceId).toBe(otherSpace);
      expect((await itemsOf(otherSpace, "tasks")).map((task) => task.id)).toEqual([elsewhere.body.taskId]);
      expect(await itemsOf(spaceId, "tasks")).toHaveLength(1);

      // Back at the first target, the key still answers the first task.
      await moveLink(threadId, garden);
      expect(await makeTask(threadId, { key: "key-1" })).toEqual(first);
    });

    it("answers a repeated key to a former owner who is an editor, refuses a viewer and refuses after the link was removed", async () => {
      const { threadId } = await linkedThread();
      const first = await makeTask(threadId, { key: "key-1" });

      const successor = await newSpaceMember("editor");
      await transfer(owner, successor);
      expect(await makeTask(threadId, { key: "key-1" })).toEqual(first);
      await changeRole(successor, owner, "viewer");
      await expect(makeTask(threadId, { key: "key-1" })).rejects.toMatchObject(READ_ONLY);
      await changeRole(successor, owner, "editor");
      await asOwner(() =>
        createMailThreadSpaceProjectClearRouteHandler(pool)({
          params: { threadId },
          req: {},
          identity: { user: { id: owner.userId } },
        }),
      );
      await expect(makeTask(threadId, { key: "key-1" })).rejects.toMatchObject({
        status: 409,
        code: "mail_thread_not_linked",
      });
      expect(await itemsOf(spaceId, "tasks")).toHaveLength(1);
    });

    it("answers one task to the same key sent twice at once", async () => {
      const { threadId } = await linkedThread();
      const [first, second] = await Promise.all([1, 2].map(() => makeTask(threadId, { key: "key-1" })));
      expect(second).toEqual(first);
      expect(await itemsOf(spaceId, "tasks")).toHaveLength(1);
    });

    it("answers a repeated key with the task whose first answer was lost after the space's commit", async () => {
      const { threadId } = await linkedThread();
      // The first transaction reads the link, the second writes the task.
      const lossy = losingAnswerOfCommit(pool, 2);

      await expect(makeTask(threadId, { key: "key-1", on: lossy })).rejects.toThrow("The connection was lost");
      const tasks = await itemsOf(spaceId, "tasks");
      expect(tasks).toHaveLength(1);

      // Its project was trashed meanwhile, which the stored answer does not depend on.
      await trashItem(spaceId, "projects", garden);
      expect(await makeTask(threadId, { key: "key-1" })).toEqual({
        status: 201,
        body: { spaceId, taskId: tasks[0]?.id },
      });
      expect(await itemsOf(spaceId, "tasks")).toHaveLength(1);

      // The stored answer is not looked up for a link that moved.
      await moveLink(threadId, kitchen);
      await expect(makeTask(threadId, { key: "key-1" })).rejects.toMatchObject(LINK_CHANGED);
      expect(await itemsOf(spaceId, "tasks")).toHaveLength(1);
    });

    it("is made for ids written in upper case", async () => {
      const { threadId } = await linkedThread();
      const shown = { spaceId: spaceId.toUpperCase(), projectId: garden.toUpperCase() };
      const first = await makeTask(threadId, { shown, key: "key-1" });
      expect(await projectsOf("tasks", first.body.taskId, "project")).toEqual([garden]);
      expect(await makeTask(threadId, { key: "key-1" })).toEqual(first);
    });

    it("is made for the id of a thread that was merged into the linked one", async () => {
      const [merged, survivor] = [await newThread(), await linkedThread()];
      await asOwner(() =>
        withTransaction(pool, (client) => reassignThread(client, merged.threadId, survivor.threadId)),
      );
      const { taskId } = (await makeTask(merged.threadId)).body;
      expect(await projectsOf("tasks", taskId, "project")).toEqual([garden]);
    });

    it.each<[string, Record<string, unknown> | null, string]>([
      ["no body", null, "body"],
      ["no name", { date: "2099-12-24" }, "name"],
      ["a blank name", { name: "   " }, "name"],
      ["a name over the bound", { name: "x".repeat(501) }, "name"],
      ["a day that is no date", { name: "Order soil", date: "2026-13-01" }, "date"],
      ["no space", { name: "Order soil", spaceId: undefined }, "spaceId"],
      ["no project", { name: "Order soil", projectId: undefined }, "projectId"],
      ["a project that is no id", { name: "Order soil", projectId: "garden" }, "projectId"],
      ["an unknown field", { name: "Order soil", description: "x" }, "body"],
    ])("is refused for %s", async (_name, body, field) => {
      const { threadId } = await linkedThread();
      const before = await written();
      await expect(makeTask(threadId, { body })).rejects.toMatchObject({
        status: 400,
        code: "validation_failed",
        details: { field },
      });
      expect(await written()).toEqual(before);
    });

    it("waits for a trash of the project that has not committed, and is refused then", async () => {
      const { threadId } = await linkedThread();
      const projects = await inSpace(() => databaseId("projects"));
      const trash = await holdTransaction(inSpace, pool, (client) =>
        itemDeleteWithClient(client, projects, garden, { queueAffinity: createActionQueueAffinity() }),
      );
      const write = outcomeOf(makeTask(threadId));
      try {
        await waitForBackendBlockedBy(admin, trash.pid);
      } finally {
        trash.release();
        await trash.done;
      }
      expect(await write).toMatchObject({ status: 409, code: "space_project_unavailable" });
      expect(await itemsOf(spaceId, "tasks")).toEqual([]);
    });
  });

  describe("a copy of an attachment", () => {
    it.each<{ held: Stored; asked: number }>([
      { held: "stored", asked: 0 },
      { held: "remote", asked: 1 },
    ])(
      "$held: a member downloads its bytes through the space, and the personal tenant stays as it was",
      async (scenario) => {
        const { emailId } = await linkedThread(scenario.held);
        const [editor, viewer] = [await newSpaceMember("editor"), await newSpaceMember("viewer")];
        const personalBefore = await written([owner.tenantId]);

        const answer = await copy(emailId);

        expect(answer).toEqual({ status: 200, body: { spaceId, fileItemId: expect.any(String) } });
        const { fileItemId } = answer.body;
        for (const [member, role] of [
          [editor, "editor"],
          [viewer, "viewer"],
        ] as const) {
          const file = await downloadAs(member, role, fileItemId);
          expect(file).toMatchObject({ name: FILENAME, type: "pdf", mimeType: "application/pdf" });
          expect(file.bytes.equals(PDF)).toBe(true);
          expect(file.storageKey.startsWith(`${spaceId}/`)).toBe(true);
          expect(await filesUnder(filesRoot)).toEqual([file.storageKey]);
        }
        const [item] = await itemsOf(spaceId, "files");
        expect(item).toMatchObject({ id: fileItemId, created_by: owner.userId });
        expect(await projectsOf("files", fileItemId, "projects")).toEqual([garden]);
        expect(await written([owner.tenantId])).toEqual({ ...personalBefore, files: await filesUnder(filesRoot) });
        expect(fetches).toEqual(Array.from({ length: scenario.asked }, () => owner.userId));
      },
    );

    it.each<Stored>(["stored", "remote"])(
      "%s: twice answers one item and keeps one copy of the bytes",
      async (held) => {
        const { emailId } = await linkedThread(held);
        const first = await copy(emailId);
        expect(await copy(emailId)).toEqual(first);
        expect(await itemsOf(spaceId, "files")).toHaveLength(1);
        await expect.poll(() => filesUnder(filesRoot)).toHaveLength(1);
      },
    );

    it("the same file copied from a thread of another project adds that project to the item", async () => {
      const [first, second] = [await linkedThread(), await newThread("remote")];
      await link(second.threadId, kitchen);
      const { fileItemId } = (await copy(first.emailId)).body;
      expect((await copy(second.emailId, { shown: { spaceId, projectId: kitchen } })).body.fileItemId).toBe(fileItemId);
      expect(await projectsOf("files", fileItemId, "projects")).toEqual([garden, kitchen].sort());
    });

    it.each<[string, Record<string, unknown> | null, string]>([
      ["no body", null, "body"],
      ["no space", { spaceId: undefined }, "spaceId"],
      ["no project", { projectId: undefined }, "projectId"],
      ["an unknown field", { name: "x" }, "body"],
    ])("is refused for %s", async (_name, body, field) => {
      const { emailId } = await linkedThread("remote");
      const before = await written();
      await expect(copy(emailId, { body })).rejects.toMatchObject({
        status: 400,
        code: "validation_failed",
        details: { field },
      });
      expect(await written()).toEqual(before);
      expect(fetches).toEqual([]);
    });

    it.each<Stored>(["stored", "remote"])(
      "%s: keeps the bytes of a copy whose answer was lost, and a repeat answers the item that opens",
      async (held) => {
        const { emailId } = await linkedThread(held);
        const lossy = losingAnswerOfCommitAfter(pool, "INSERT INTO blobs");

        await expect(copy(emailId, { on: lossy })).rejects.toThrow("The connection was lost");

        const [item, ...others] = await itemsOf(spaceId, "files");
        expect(others).toEqual([]);
        expect((await downloadAs(owner, "owner", item!.id)).bytes.equals(PDF)).toBe(true);
        expect((await copy(emailId)).body.fileItemId).toBe(item!.id);
        expect((await uploadPdf(spaceId)).item.id).toBe(item!.id);
        expect((await downloadAs(owner, "owner", item!.id)).bytes.equals(PDF)).toBe(true);
      },
    );

    it("answers an existing Files item of the space under the name it has", async () => {
      const uploaded = await uploadPdf(spaceId);
      const { emailId } = await linkedThread();

      const { fileItemId } = (await copy(emailId)).body;

      expect(fileItemId).toBe(uploaded.item.id);
      const [item] = await itemsOf(spaceId, "files");
      expect(item?.properties.name).toBe("uploaded.pdf");
      expect(await projectsOf("files", fileItemId, "projects")).toEqual([garden]);
    });

    it("a trashed Files item of the same bytes is not answered: the copy makes a live one", async () => {
      const { emailId } = await linkedThread();
      const { fileItemId } = (await copy(emailId)).body;
      await trashItem(spaceId, "files", fileItemId);
      const again = (await copy(emailId)).body.fileItemId;
      expect(again).not.toBe(fileItemId);
      expect((await itemsOf(spaceId, "files")).map((item) => item.id)).toEqual([again]);
    });

    it.each<Stored>(["stored", "remote"])("%s: two copies at once end with one item", async (held) => {
      const { emailId } = await linkedThread(held);
      const [first, second] = await Promise.all([copy(emailId), copy(emailId)]);
      expect(second).toEqual(first);
      expect(await itemsOf(spaceId, "files")).toHaveLength(1);
      expect(await projectsOf("files", first.body.fileItemId, "projects")).toEqual([garden]);
      await expect.poll(() => filesUnder(filesRoot)).toHaveLength(1);
    });

    it("stays readable after the personal mail, its file and their bytes are gone", async () => {
      const { emailId } = await linkedThread();
      const personalFiles = await itemsOf(owner.tenantId, "files");
      expect(personalFiles).toHaveLength(1);
      const { fileItemId } = (await copy(emailId)).body;

      for (const file of personalFiles) await purgeItem(owner.tenantId, "files", file.id);
      await purgeItem(owner.tenantId, "emails", emailId);
      await rm(mailRoot, { recursive: true, force: true });

      expect((await downloadAs(owner, "owner", fileItemId)).bytes.equals(PDF)).toBe(true);
    });

    it("reads the bytes of an attachment whose blob is an earlier upload of the same file", async () => {
      await uploadPdf(owner.tenantId);
      const { emailId } = await linkedThread();
      // The ingest kept the upload's blob, so the mail root has no bytes of its own.
      await rm(mailRoot, { recursive: true, force: true });

      const { fileItemId } = (await copy(emailId)).body;

      expect((await downloadAs(owner, "owner", fileItemId)).bytes.equals(PDF)).toBe(true);
    });

    it("reads the bytes of an attachment that the save stored meanwhile, without a second fetch", async () => {
      const { emailId } = await linkedThread("remote");
      const { id: attachmentId } = await attachmentOf(emailId);
      await asOwner(() =>
        createMailAttachmentSaveRouteHandler(
          pool,
          dependencies(),
        )({
          params: { emailId, attachmentId },
          identity: { user: { id: owner.userId } },
        }),
      );
      provide = () => Promise.reject(new Error("The provider is asked again"));
      const { fileItemId } = (await copy(emailId)).body;
      expect((await downloadAs(owner, "owner", fileItemId)).bytes.equals(PDF)).toBe(true);
      expect(fetches).toHaveLength(1);
    });
  });

  describe("a copy that fails leaves no item and no bytes", () => {
    /** Runs after the space was checked and before its transaction: while the provider is read. */
    const whileProviderIsRead = (change: () => Promise<unknown>): void => {
      provide = async () => {
        // The copy reads the provider in the personal tenant's scope, which another person's request does not run in.
        await runDetachedAsSystem("test", change);
        return Readable.from([PDF]);
      };
    };

    interface FailureCase {
      name: string;
      held: Stored;
      bytes?: () => Buffer;
      arrange?: () => Promise<unknown>;
      refusal: Record<string, unknown>;
    }
    const unavailable = (reason: string) => ({ status: 409, code: "mail_content_unavailable", details: { reason } });

    const cases: FailureCase[] = [
      {
        name: "stored bytes over the size cap",
        held: "stored",
        bytes: () => Buffer.alloc(MAX_ATTACHMENT_BYTES + 1, 7),
        refusal: unavailable("attachmentTooLarge"),
      },
      {
        name: "the provider's bytes over the size cap",
        held: "remote",
        arrange: () => {
          provide = () =>
            Promise.resolve(
              Readable.from(
                (async function* () {
                  yield PDF;
                  throw new AttachmentCapExceededError("over the cap");
                })(),
              ),
            );
          return Promise.resolve();
        },
        refusal: unavailable("attachmentTooLarge"),
      },
      {
        name: "a download the provider breaks off",
        held: "remote",
        arrange: () => {
          provide = () =>
            Promise.resolve(
              Readable.from(
                (async function* () {
                  yield PDF;
                  throw new Error("socket hang up");
                })(),
              ),
            );
          return Promise.resolve();
        },
        refusal: unavailable("providerUnreachable"),
      },
      {
        name: "an attachment the provider no longer holds",
        held: "remote",
        arrange: () => {
          provide = () => Promise.resolve(null);
          return Promise.resolve();
        },
        refusal: unavailable("messageNotFound"),
      },
      {
        name: "a fetch over the user's limit",
        held: "remote",
        arrange: () => {
          fetchLimit = 0;
          return Promise.resolve();
        },
        refusal: { status: 429, code: "rate_limited" },
      },
      {
        name: "stored bytes that are missing from the storage",
        held: "stored",
        arrange: async () => {
          await rm(mailRoot, { recursive: true, force: true });
          await mkdir(mailRoot);
        },
        refusal: { status: 404, code: "not_found" },
      },
    ];

    it.each(cases)("$name", async ({ held, bytes, arrange, refusal }) => {
      const { emailId } = await linkedThread(held, bytes?.());
      await arrange?.();
      const before = await written();
      await expect(copy(emailId)).rejects.toMatchObject(refusal);
      expect(await written()).toEqual(before);
    });

    it("the space's transaction, for a project trashed while the provider was read", async () => {
      const { emailId } = await linkedThread("remote");
      whileProviderIsRead(() => trashItem(spaceId, "projects", garden));

      await expect(copy(emailId)).rejects.toMatchObject({ status: 409, code: "space_project_unavailable" });

      expect(await itemsOf(spaceId, "files")).toEqual([]);
      const { files, mailFiles, blobs } = await written();
      expect([files, mailFiles, blobs]).toEqual([[], [], []]);
    });

    it("the entry into the space, for an editor who became a viewer while the provider was read", async () => {
      const { editor, thread } = await editorWithThread("remote");
      const tenants = [owner.tenantId, editor.tenantId, spaceId];
      // The change of role itself queues jobs.
      const { jobs: _jobs, ...before } = await written(tenants);
      whileProviderIsRead(() => changeRole(owner, editor, "viewer"));

      await expect(copy(thread.emailId, { member: editor })).rejects.toMatchObject(READ_ONLY);

      expect(await written(tenants)).toMatchObject(before);
    });

    it("the space's transaction, for a Files item of the same bytes that another request is changing", async () => {
      const [first, second] = [await linkedThread(), await newThread("remote")];
      await link(second.threadId, kitchen);
      const { fileItemId } = (await copy(first.emailId)).body;
      const before = await written();
      const change = await holdTransaction(inSpace, pool, (client) =>
        client.query("SELECT id FROM items WHERE id = $1 FOR UPDATE", [fileItemId]),
      );
      try {
        await expect(copy(second.emailId, { shown: { spaceId, projectId: kitchen } })).rejects.toMatchObject({
          status: 409,
          code: "upload_attach_conflict",
        });
      } finally {
        change.release();
        await change.done;
      }
      expect(await written()).toEqual(before);

      expect((await copy(second.emailId, { shown: { spaceId, projectId: kitchen } })).body.fileItemId).toBe(fileItemId);
    });
  });

  describe("refused, writing nothing in either tenant", () => {
    interface RefusalCase {
      name: string;
      arrange: (thread: TestThread) => Promise<unknown>;
      refusal: Record<string, unknown>;
    }
    const notFound = { status: 404, code: "not_found" };
    const cases: RefusalCase[] = [
      {
        name: "a thread without a link",
        arrange: ({ threadId }) =>
          asOwner(() =>
            createMailThreadSpaceProjectClearRouteHandler(pool)({
              params: { threadId },
              req: {},
              identity: { user: { id: owner.userId } },
            }),
          ),
        refusal: { status: 409, code: "mail_thread_not_linked" },
      },
      {
        name: "a thread linked to another project of the space meanwhile",
        arrange: ({ threadId }) => moveLink(threadId, kitchen),
        refusal: LINK_CHANGED,
      },
      {
        name: "a thread linked to another space meanwhile",
        arrange: async ({ threadId }) => {
          const otherSpace = await newSpace(owner);
          await moveLink(threadId, await newProject(otherSpace, "Elsewhere"), otherSpace);
        },
        refusal: LINK_CHANGED,
      },
      {
        name: "a thread linked to another project of a space the user does not own any more",
        arrange: async ({ threadId }) => {
          await moveLink(threadId, kitchen);
          await transfer(owner, await newSpaceMember("editor"));
        },
        refusal: LINK_CHANGED,
      },
      {
        name: "a thread merged into an older one that is linked to another project",
        arrange: async ({ threadId }) => {
          const survivor = await newThread();
          await link(survivor.threadId, kitchen);
          // The merged thread has the links of both, so the shown one is taken off first.
          await unlink(threadId);
          await admin.query("UPDATE mail_threads SET created_at = created_at - interval '1 day' WHERE id = $1", [
            survivor.threadId,
          ]);
          await asOwner(() => withTransaction(pool, (client) => reassignThread(client, threadId, survivor.threadId)));
        },
        refusal: LINK_CHANGED,
      },
      {
        name: "an owner who became a viewer",
        arrange: async () => {
          const successor = await newSpaceMember("editor");
          await transfer(owner, successor);
          await changeRole(successor, owner, "viewer");
        },
        refusal: READ_ONLY,
      },
      {
        name: "a former member who left",
        arrange: async () => {
          await transfer(owner, await newSpaceMember("editor"));
          await runAsSystem("test", () => leaveSpace(pool, spaceId, owner.userId));
        },
        refusal: notFound,
      },
      {
        name: "a former member who was removed",
        arrange: async () => {
          const successor = await newSpaceMember("editor");
          await transfer(owner, successor);
          await runAsSystem("test", () =>
            removeSpaceMember(pool, { spaceId, actorUserId: successor.userId, memberUserId: owner.userId }),
          );
        },
        refusal: notFound,
      },
      {
        name: "a deleted space",
        arrange: () => runAsSystem("test", () => endSpace(pool, spaceId)),
        refusal: notFound,
      },
      {
        name: "a trashed project",
        arrange: () => trashItem(spaceId, "projects", garden),
        refusal: { status: 409, code: "space_project_unavailable" },
      },
      {
        name: "a project deleted for good",
        arrange: () => purgeItem(spaceId, "projects", garden),
        refusal: { status: 409, code: "space_project_unavailable" },
      },
    ];

    it.each(cases)("$name", async ({ arrange, refusal }) => {
      const thread = await linkedThread("remote");
      await arrange(thread);
      const everyTenant = (await admin.query<{ id: string }>("SELECT id FROM tenants")).rows.map((row) => row.id);
      const before = await written(everyTenant);

      await expect(makeTask(thread.threadId, { key: "key-1" })).rejects.toMatchObject(refusal);
      await expect(copy(thread.emailId)).rejects.toMatchObject(refusal);

      expect(await written(everyTenant)).toEqual(before);
      // Refused before the provider is asked.
      expect(fetches).toEqual([]);
    });

    it("an unknown or foreign thread, message and attachment, and one of another message", async () => {
      const thread = await linkedThread();
      const other = await linkedThread();
      const unlinked = await newThread();
      const stranger = await newMember();
      const trashed = await linkedThread();
      await trashItem(owner.tenantId, "emails", trashed.emailId);
      const attachment = await attachmentOf(thread.emailId);
      const before = await written();

      await expect(makeTask(randomUUID())).rejects.toMatchObject(notFound);
      // Without a link, a thread or message the stranger could reach would answer 409.
      for (const foreign of [thread, unlinked])
        await expect(makeTask(foreign.threadId, { member: stranger })).rejects.toMatchObject(notFound);
      await expect(copy(randomUUID(), { attachmentId: attachment.id })).rejects.toMatchObject(notFound);
      await expect(copy(thread.emailId, { attachmentId: randomUUID() })).rejects.toMatchObject(notFound);
      await expect(copy(other.emailId, { attachmentId: attachment.id })).rejects.toMatchObject(notFound);
      for (const foreign of [thread, unlinked])
        await expect(copy(foreign.emailId, { member: stranger })).rejects.toMatchObject(notFound);
      await expect(copy(trashed.emailId)).rejects.toMatchObject(notFound);
      expect(await written()).toEqual(before);
    });
  });

  describe("an editor, from their own conversation", () => {
    it("makes the task and the copy, which the owner finds in the linked project", async () => {
      const { editor, thread } = await editorWithThread();
      const personalBefore = await written([editor.tenantId]);

      const { taskId } = (await makeTask(thread.threadId, { member: editor })).body;
      const { fileItemId } = (await copy(thread.emailId, { member: editor })).body;

      const [task] = await itemsOf(spaceId, "tasks");
      expect(task).toMatchObject({ id: taskId, created_by: editor.userId });
      expect(task?.properties.assignees).toEqual([editor.userId]);
      for (const ofTheMail of [thread.threadId, thread.emailId, SUBJECT, MOVE_FIXTURE_CLIENT_ADDRESS, "confidential"])
        expect(JSON.stringify(task)).not.toContain(ofTheMail);
      const files = await itemsOf(spaceId, "files");
      expect(files).toMatchObject([{ id: fileItemId, created_by: editor.userId }]);
      expect(await projectsOf("tasks", taskId, "project")).toEqual([garden]);
      expect(await projectsOf("files", fileItemId, "projects")).toEqual([garden]);
      expect((await downloadAs(owner, "owner", fileItemId)).bytes.equals(PDF)).toBe(true);
      expect(await written([editor.tenantId])).toEqual({ ...personalBefore, files: await filesUnder(filesRoot) });
    });

    it.each<{ name: string; arrange: (editor: Member) => Promise<unknown>; refusal: Record<string, unknown> }>([
      { name: "a viewer", arrange: (editor) => changeRole(owner, editor, "viewer"), refusal: READ_ONLY },
      {
        name: "a member who left",
        arrange: (editor) => runAsSystem("test", () => leaveSpace(pool, spaceId, editor.userId)),
        refusal: { status: 404, code: "not_found" },
      },
    ])("is refused as $name, writing nothing", async ({ arrange, refusal }) => {
      const { editor, thread } = await editorWithThread("remote");
      await arrange(editor);
      const tenants = [owner.tenantId, editor.tenantId, spaceId];
      const before = await written(tenants);

      await expect(makeTask(thread.threadId, { member: editor })).rejects.toMatchObject(refusal);
      await expect(copy(thread.emailId, { member: editor })).rejects.toMatchObject(refusal);

      expect(await written(tenants)).toEqual(before);
      expect(fetches).toEqual([]);
    });

    it("reaches nothing of somebody else and no conversation without the named link", async () => {
      const { editor, box, thread } = await editorWithThread();
      const other = await editorWithThread();
      const unlinked = await newThread("stored", PDF, editor, box);
      const attachment = await attachmentOf(thread.emailId);
      const own = await newThread("stored", PDF, editor, box);
      await link(own.threadId, kitchen, spaceId, editor);
      const tenants = [owner.tenantId, editor.tenantId, other.editor.tenantId, spaceId];
      const before = await written(tenants);
      const notFound = { status: 404, code: "not_found" };
      const notLinked = { status: 409, code: "mail_thread_not_linked" };

      await expect(makeTask(other.thread.threadId, { member: editor })).rejects.toMatchObject(notFound);
      await expect(copy(other.thread.emailId, { member: editor })).rejects.toMatchObject(notFound);
      const foreignAttachment = (await attachmentOf(other.thread.emailId)).id;
      await expect(copy(thread.emailId, { member: editor, attachmentId: foreignAttachment })).rejects.toMatchObject(
        notFound,
      );
      await expect(copy(own.emailId, { member: editor, attachmentId: attachment.id })).rejects.toMatchObject(notFound);
      await expect(makeTask(unlinked.threadId, { member: editor })).rejects.toMatchObject(notLinked);
      await expect(copy(unlinked.emailId, { member: editor })).rejects.toMatchObject(notLinked);
      await expect(makeTask(own.threadId, { member: editor })).rejects.toMatchObject(LINK_CHANGED);
      await expect(copy(own.emailId, { member: editor })).rejects.toMatchObject(LINK_CHANGED);

      expect(await written(tenants)).toEqual(before);
    });
  });

  describe("a role that changes after it was read", () => {
    /** Holds the change of `member` to `role` open until `release`, in a scope of its own. */
    const holdRoleChange = (member: Member, role: "editor" | "viewer") =>
      runDetachedAsSystem("test", () =>
        holdTransaction(
          (fn) => fn(),
          pool,
          (client) => setMembershipRole(client, spaceId, member.userId, role),
        ),
      );

    /** A change held open until the transaction of `write` waits for it. */
    async function commitWhileBlocked(change: Awaited<ReturnType<typeof holdRoleChange>>): Promise<void> {
      try {
        await waitForBackendBlockedBy(admin, change.pid);
      } finally {
        change.release();
        await change.done;
      }
    }

    interface Scenario {
      name: string;
      request: (member: Member, thread: TestThread) => Promise<unknown>;
    }
    const scenarios: Scenario[] = [
      { name: "a task", request: (member, { threadId }) => makeTask(threadId, { member }) },
      { name: "a copy", request: (member, { emailId }) => copy(emailId, { member }) },
    ];

    it.each(scenarios)("$name of an editor who becomes a viewer is refused and leaves nothing", async (scenario) => {
      const { editor, thread } = await editorWithThread();
      const tenants = [owner.tenantId, editor.tenantId, spaceId];
      const before = await written(tenants);
      const change = await holdRoleChange(editor, "viewer");
      const write = outcomeOf(scenario.request(editor, thread));
      await commitWhileBlocked(change);

      expect(await write).toMatchObject(READ_ONLY);
      expect(await written(tenants)).toEqual(before);
    });

    it.each(scenarios)("$name of an owner who becomes an editor goes on", async (scenario) => {
      const thread = await linkedThread();
      const change = await holdRoleChange(owner, "editor");
      const write = outcomeOf(scenario.request(owner, thread));
      await commitWhileBlocked(change);

      expect(await write).toBe("committed");
      expect([...(await itemsOf(spaceId, "tasks")), ...(await itemsOf(spaceId, "files"))]).toHaveLength(1);
    });

    it.each<{ name: string; arrange: () => Promise<{ member: Member; emailId: string }>; role: "editor" | "viewer" }>([
      {
        name: "an editor who becomes a viewer",
        role: "viewer",
        arrange: async () => {
          const { editor, thread } = await editorWithThread("remote");
          return { member: editor, emailId: thread.emailId };
        },
      },
      {
        name: "an owner who becomes an editor",
        role: "editor",
        arrange: async () => ({ member: owner, emailId: (await linkedThread("remote")).emailId }),
      },
    ])("the writing transaction of a copy waits for $name after the bytes were stored", async ({ arrange, role }) => {
      const { member, emailId } = await arrange();
      const tenants = [owner.tenantId, member.tenantId, spaceId];
      // The change of role itself queues jobs.
      const { jobs: _jobs, ...before } = await written(tenants);
      let markHeld: (change: Awaited<ReturnType<typeof holdRoleChange>>) => void = () => {};
      const held = new Promise<Awaited<ReturnType<typeof holdRoleChange>>>((resolve) => {
        markHeld = resolve;
      });
      afterBytesStored = async () => {
        markHeld(await holdRoleChange(member, role));
      };

      const write = outcomeOf(copy(emailId, { member }));
      await commitWhileBlocked(await held);

      if (role === "editor") {
        expect(await write).toBe("committed");
        expect(await itemsOf(spaceId, "files")).toHaveLength(1);
        return;
      }
      expect(await write).toMatchObject(READ_ONLY);
      expect(await written(tenants)).toMatchObject(before);
    });
  });
});
