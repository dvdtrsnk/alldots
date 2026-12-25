import "../domainWriteHooks.js";
import { Readable } from "node:stream";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runInTenant } from "@alldots/shared";
import { createRelationWithClient } from "../chokePoint/relationOps.js";
import { withTransaction } from "../db/pool.js";
import { listMailThreads } from "../mail/mailThreadListQuery.js";
import { getMailSummary } from "../mail/mailSummary.js";
import { createMailThreadSpaceProjectSetRouteHandler } from "../mail/mailThreadSpaceProjectRoutes.js";
import { handleShareMailThreadTask } from "../mail/sharedMail/shareMailThreadJob.js";
import { getSpaceMailThreadDetail, listSpaceMailThreads } from "../mail/sharedMail/spaceReads.js";
import { listProjectMailThreadIds } from "../projectTransfer/shareMail.js";
import { TRANSFER_STEPS } from "../projectTransfer/transferSteps.js";
import { transferStorages } from "../projectTransfer/transferStorage.js";
import {
  createMoveFixtureIngest,
  createMoveFixtureMailbox,
  MOVE_FIXTURE_OWN_ADDRESS,
  moveFixtureThreadOf,
  type MoveFixtureMailbox,
} from "../testSupport/mailThreadMoveFixtures.js";
import { endShare, shareWithEditor, type SharedProject } from "../testSupport/projectReturnFixtures.js";
import {
  newShareOwner,
  queuedJobs,
  runTransferStrictly,
  transfersOf,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

const PDF = Buffer.from(`%PDF-1.4 ${"report ".repeat(50)}`);

interface Account extends ShareOwner {
  mailbox: MoveFixtureMailbox;
}

let admin: Pool;
let pool: Pool;
let owner: Account;
let member: Account;
let shared: SharedProject;
let project: string;
let ingest: ReturnType<typeof createMoveFixtureIngest>;

async function newAccount(): Promise<Account> {
  const account = await newShareOwner(admin, pool);
  const mailbox = await runInTenant(account.tenantId, () =>
    createMoveFixtureMailbox(pool, { name: "Account", kind: "gmail", ownAddress: MOVE_FIXTURE_OWN_ADDRESS }),
  );
  return { ...account, mailbox };
}

async function receive(
  account: Account,
  sent: { id: string; day: number; refs?: string[]; file?: boolean },
): Promise<{ emailId: string; threadId: string; threadItemId: string }> {
  return runInTenant(account.tenantId, async () => {
    const emailId = await ingest({
      id: sent.id,
      day: sent.day,
      mailbox: account.mailbox,
      folders: ["inbox"],
      refs: sent.refs ?? [],
      subject: "Garden plan",
      from: "writer@example.test",
      content: {
        contentState: "full",
        bodyText: sent.id,
        attachments: sent.file
          ? [
              {
                filename: "plan.pdf",
                contentType: "application/pdf",
                contentId: null,
                disposition: "attachment" as const,
                openStream: () => Readable.from([PDF]),
              },
            ]
          : [],
      },
    });
    const threadId = await moveFixtureThreadOf(pool, emailId);
    const { rows } = await pool.query<{ item_id: string }>("SELECT item_id FROM mail_threads WHERE id = $1", [
      threadId,
    ]);
    return { emailId, threadId, threadItemId: rows[0]!.item_id };
  });
}

const providers = () => {
  const storage = transferStorages();
  return { attachmentStorage: storage.mailAttachments, filesStorage: storage.files };
};

/** Runs the copy jobs the queue holds, each in the tenant that queued it. */
async function copyConversations(): Promise<void> {
  for (const job of await queuedJobs(admin)) {
    if (job.task !== "shareMailThread" || job.tenantId === null) continue;
    await runInTenant(job.tenantId, () => handleShareMailThreadTask(pool, { providers: providers() }, job.payload));
  }
}

const inSpace = <T>(work: () => Promise<T>): Promise<T> =>
  runInTenant(shared.spaceId, () => work()) as Promise<T>;

const spaceThreads = () => inSpace(() => listSpaceMailThreads(pool, new URL(`http://x/?projectId=${project}`)));

const list = (account: Account, filters: { box?: "inbox" | "all"; projectId?: string; unread?: boolean } = {}) =>
  runInTenant(account.tenantId, () =>
    withTransaction(pool, (client) =>
      listMailThreads(client, 50, null, {
        box: filters.box ?? "inbox",
        folderId: null,
        unread: filters.unread ?? false,
        mailboxId: null,
        projectId: filters.projectId ?? null,
      }),
    ),
  );

const count = async (tenantId: string, sql: string, params: unknown[] = []): Promise<number> =>
  (await admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, [tenantId, ...params])).rows[0]!.n;

let linked: Awaited<ReturnType<typeof receive>>;
let filed: Awaited<ReturnType<typeof receive>>;
let task: string;
let file: string;
let preview: number;
let ownerInbox: Awaited<ReturnType<typeof list>>;

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  ingest = createMoveFixtureIngest(pool, transferStorages().mailAttachments);
  owner = await newAccount();
  member = await newAccount();
  const { world } = owner;
  project = await world.run(
    async () =>
      (await world.cp.createItem({ databaseId: world.databaseId("projects"), properties: { name: "Garden" } })).id,
  );
  linked = await receive(owner, { id: "<a@x>", day: 1 });
  filed = await receive(owner, { id: "<b@x>", day: 2, file: true });
  await world.link("threads", "project", linked.threadItemId, project);
  await world.link("threads", "project", filed.threadItemId, project);
  task = await world.newLinkedItem("tasks", "project", project, { name: "Plant" });
  await world.link("threads", "tasks", linked.threadItemId, task);
  file = await world.run(
    async () => (await world.cp.createItem({ databaseId: world.databaseId("files"), properties: { name: "Sketch" } })).id,
  );
  await world.link("tasks", "files", task, file);
  await world.run(() =>
    withTransaction(pool, async (client) => {
      const property = await world.cp.getPropertyByKey(world.databaseId("threads"), "attachments");
      await createRelationWithClient(
        client,
        { relationPropertyId: property!.id, callerItemId: filed.threadItemId, targetItemId: file },
        { ownerProcess: "emails" },
      );
    }),
  );
  preview = await runInTenant(owner.tenantId, () =>
    withTransaction(pool, async (client) => (await listProjectMailThreadIds(client, [project])).length),
  );
  ownerInbox = (await list(owner));
  shared = await shareWithEditor(admin, pool, owner, project, member);
  await copyConversations();
});

afterAll(async () => {
  await pool?.end();
});

describe("sharing a project with conversations", () => {
  it("gives the space both conversations once, as many as the preview counts", async () => {
    const threads = await spaceThreads();

    expect(preview).toBe(2);
    expect(threads.threads).toHaveLength(preview);
  });

  it("leads from the task and to the file of the space", async () => {
    const threads = (await spaceThreads()).threads;
    const details = await Promise.all(
      threads.map((thread) => inSpace(() =>
        getSpaceMailThreadDetail(pool, { spaceId: shared.spaceId, userId: member.userId, role: "editor" }, thread.threadId, false),
      )),
    );

    expect(details.flatMap((detail) => detail.tasks.map((row) => row.id))).toEqual([task]);
    expect(
      await count(
        shared.spaceId,
        `item_relations r JOIN mail_threads t ON t.tenant_id = r.tenant_id AND t.item_id IN (r.item_a, r.item_b)
           JOIN items i ON i.tenant_id = r.tenant_id AND i.id IN (r.item_a, r.item_b) AND i.id <> t.item_id
          WHERE r.tenant_id = $1 AND i.properties->>'name' = 'Sketch'`,
      ),
    ).toBe(1);
  });

  it("changes nothing of the owner's mail", async () => {
    const unread = await runInTenant(owner.tenantId, () => withTransaction(pool, getMailSummary));

    // The project is in the space now, so the personal list names none; everything else of the rows is as before.
    const without = (rows: Awaited<ReturnType<typeof list>>) => rows.map((row) => ({ ...row, project: null, links: {} }));
    expect(without(await list(owner))).toEqual(without(ownerInbox));
    expect(unread.unreadInbox).toBe(2);
  });

  it("adds nothing twice when the step runs again", async () => {
    const [transfer] = await transfersOf(admin, project);
    const step = TRANSFER_STEPS.share.settle.find((row) => row.name === "shareProjectMail");
    await step!.run({
      pool,
      transfer: {
        id: transfer!.id,
        direction: "share",
        ownerUserId: owner.userId,
        personalTenantId: owner.tenantId,
        spaceTenantId: shared.spaceId,
        projectItemId: project,
      } as never,
      hold: async () => {},
      progress: async () => {},
      bytes: async () => {},
      storage: transferStorages(),
    });
    await copyConversations();

    expect((await spaceThreads()).threads).toHaveLength(2);
    expect(await count(shared.spaceId, "shared_mail_sources WHERE tenant_id = $1")).toBe(2);
  });
});

describe("returning a project with conversations", () => {
  let added: Awaited<ReturnType<typeof receive>>;
  let memberMailBefore: number;

  beforeAll(async () => {
    // The member has the first conversation too, with an answer only they received, and one of their own.
    const copy = await receive(member, { id: "<a@x>", day: 1 });
    await receive(member, { id: "<a2@x>", day: 3, refs: ["<a@x>"] });
    added = await receive(member, { id: "<c@x>", day: 4, file: true });
    for (const threadId of [copy.threadId, added.threadId]) {
      await runInTenant(member.tenantId, () =>
        createMailThreadSpaceProjectSetRouteHandler(pool)({
          params: { threadId },
          body: { spaceId: shared.spaceId, projectId: project },
          identity: { user: { id: member.userId } },
        }),
      );
    }
    await copyConversations();
    memberMailBefore = await count(member.tenantId, "mail_message_meta WHERE tenant_id = $1");
    const transfer = await endShare(pool, owner, project);
    await runTransferStrictly(pool, transfer.id);
  });

  it("leaves the owner their two threads and the member's third", async () => {
    const threads = (await list(owner, { projectId: project }));

    expect(threads.map((thread) => thread.threadId).sort()).toHaveLength(3);
    expect(threads.map((thread) => thread.threadId)).toEqual(
      expect.arrayContaining([linked.threadId, filed.threadId]),
    );
  });

  it("moves the message only the member received into the owner's thread", async () => {
    const mine = (await list(owner, { projectId: project })).find(
      (thread) => thread.threadId === linked.threadId,
    );

    expect(mine?.messageCount).toBe(2);
    expect(mine?.unread).toBe(true);
    expect(
      await count(owner.tenantId, "mail_message_meta WHERE tenant_id = $1 AND message_id = $2", ["<a@x>"]),
    ).toBe(1);
  });

  it("keeps the third out of the folder lists and unread counts and finds it in search", async () => {
    const inbox = (await list(owner)).map((thread) => thread.threadId);
    const unread = await runInTenant(owner.tenantId, () => withTransaction(pool, getMailSummary));
    const all = (await list(owner, { box: "all" }));
    const third = all.find((thread) => thread.threadId !== linked.threadId && thread.threadId !== filed.threadId);

    expect(inbox.sort()).toEqual([linked.threadId, filed.threadId].sort());
    expect(unread.unreadInbox).toBe(2);
    expect(third).toMatchObject({ unread: false, hasAttachment: true, mailboxes: [] });
  });

  it("leaves no mail row in the space and the member's mail as it was", async () => {
    for (const table of ["mail_threads", "mail_message_meta", "mail_attachments", "shared_mail_sources"]) {
      expect(await count(shared.spaceId, `${table} WHERE tenant_id = $1`)).toBe(0);
    }
    expect(await count(member.tenantId, "mail_message_meta WHERE tenant_id = $1")).toBe(memberMailBefore);
    expect(await count(member.tenantId, "personal_space_links WHERE tenant_id = $1")).toBe(0);
    expect(await count(owner.tenantId, "personal_space_links WHERE tenant_id = $1")).toBe(0);
  });

  it("trashes the third when it is taken out of its project", async () => {
    const third = (await list(owner, { projectId: project })).find(
      (thread) => thread.threadId !== linked.threadId && thread.threadId !== filed.threadId,
    )!;
    const { rows } = await admin.query<{ item_id: string }>("SELECT item_id FROM mail_threads WHERE id = $1", [
      third.threadId,
    ]);
    const { world } = owner;

    await world.run(async () => {
      const property = await world.cp.getPropertyByKey(world.databaseId("threads"), "project");
      await world.cp.deleteRelation({
        relationPropertyId: property!.id,
        callerItemId: rows[0]!.item_id,
        targetItemId: project,
      });
    });

    expect((await list(owner, { box: "all" }))).toHaveLength(2);
    expect(
      await count(owner.tenantId, "items WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NOT NULL", [
        rows[0]!.item_id,
      ]),
    ).toBe(1);

    await world.run(() => world.cp.restoreItem(world.databaseId("threads"), rows[0]!.item_id));
    expect((await list(owner, { box: "all" }))).toHaveLength(3);
  });
});
