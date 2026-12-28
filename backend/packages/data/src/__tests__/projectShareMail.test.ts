import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runInTenant } from "@alldots/shared";
import { createRelationWithClient, deleteRelationWithClient } from "../chokePoint/relationOps.js";
import { withTransaction } from "../db/pool.js";
import { ConflictError } from "../errors.js";
import { listMailThreads } from "../mail/mailThreadListQuery.js";
import {
  createMailThreadArchiveRouteHandler,
  createMailThreadFlagRouteHandler,
  createMailThreadListRouteHandler,
  createMailThreadReadRouteHandler,
  createMailThreadRestoreRouteHandler,
  createMailThreadTrashRouteHandler,
} from "../mail/mailThreadRoutes.js";
import { searchItemGroups } from "../search/searchItemsQuery.js";
import { getMailSummary } from "../mail/mailSummary.js";
import {
  createMailThreadSpaceProjectClearRouteHandler,
  createMailThreadSpaceProjectSetRouteHandler,
} from "../mail/mailThreadSpaceProjectRoutes.js";
import { getSpaceMailThreadDetail, listSpaceMailThreads } from "../mail/sharedMail/spaceReads.js";
import { lockMailThreadMutation } from "../mail/mailThreadMutationGuard.js";
import { moveIntoSpace } from "../projectTransfer/shareMove.js";
import { listProjectMailThreadIds } from "../projectTransfer/shareMail.js";
import { moveBackFromSpace } from "../projectTransfer/returnMove.js";
import { TRANSFER_STEPS } from "../projectTransfer/transferSteps.js";
import { transferStorages } from "../projectTransfer/transferStorage.js";
import {
  addMailAccount,
  copyConversations,
  receiveMail,
  type MailAccount,
} from "../testSupport/projectMailFixtures.js";
import {
  asEditor,
  endShare,
  shareWithEditor,
  spaceWorld,
  type SharedProject,
} from "../testSupport/projectReturnFixtures.js";
import {
  newShareOwner,
  letLeaseRunOut,
  prepareShare,
  runTransfer,
  runTransferStrictly,
  transfersOf,
} from "../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

let admin: Pool;
let pool: Pool;
let owner: MailAccount;
let member: MailAccount;
let shared: SharedProject;
let project: string;

const newAccount = async () => addMailAccount(pool, await newShareOwner(admin, pool));

let unrelated: Awaited<ReturnType<typeof receiveMail>>;

const receive = (account: MailAccount, sent: Parameters<typeof receiveMail>[2]) => receiveMail(pool, account, sent);

const inSpace = <T>(work: () => Promise<T>): Promise<T> => runInTenant(shared.spaceId, () => work());

const spaceThreads = () => inSpace(() => listSpaceMailThreads(pool, new URL(`http://x/?projectId=${project}`)));

const list = (account: MailAccount, filters: { box?: "inbox" | "all"; projectId?: string; unread?: boolean } = {}) =>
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

/** `sql` is a `FROM` clause written in this file, its parameters from `$2` on; no input reaches it. */
const count = async (tenantId: string, sql: string, params: unknown[] = []): Promise<number> =>
  (await admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, [tenantId, ...params])).rows[0]!.n;

let linked: Awaited<ReturnType<typeof receive>>;
let filed: Awaited<ReturnType<typeof receive>>;
let task: string;
let file: string;
let conversations: number;
let ownerInbox: Awaited<ReturnType<typeof list>>;

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  owner = await newAccount();
  member = await newAccount();
  const { world } = owner;
  project = await world.run(
    async () =>
      (await world.cp.createItem({ databaseId: world.databaseId("projects"), properties: { name: "Garden" } })).id,
  );
  linked = await receive(owner, { id: "<a@x>", day: 1 });
  unrelated = await receive(owner, { id: "<planted-unrelated@x>", day: 1 });
  await admin.query(
    `UPDATE mail_message_meta SET envelope = envelope || '{"bcc":[{"address":"planted-bcc@example.test"}]}'
      WHERE tenant_id = $1 AND item_id = $2`,
    [owner.tenantId, linked.emailId],
  );
  filed = await receive(owner, { id: "<b@x>", day: 2, file: true });
  await world.link("threads", "project", linked.threadItemId, project);
  await world.link("threads", "project", filed.threadItemId, project);
  task = await world.newLinkedItem("tasks", "project", project, { name: "Plant" });
  await world.link("threads", "tasks", linked.threadItemId, task);
  file = await world.run(
    async () =>
      (await world.cp.createItem({ databaseId: world.databaseId("files"), properties: { name: "Sketch" } })).id,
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
  conversations = await runInTenant(owner.tenantId, () =>
    withTransaction(pool, async (client) => (await listProjectMailThreadIds(client, [project])).length),
  );
  ownerInbox = await list(owner);
  shared = await shareWithEditor(admin, pool, owner, project, member);
  await copyConversations(admin, pool);
});

afterAll(async () => {
  await pool?.end();
});

describe("sharing a project with conversations", () => {
  it("gives the space both conversations once, as many as the set holds", async () => {
    const threads = await spaceThreads();

    expect(conversations).toBe(2);
    expect(threads.threads).toHaveLength(conversations);
  });

  it("leads from the task and to the file of the space", async () => {
    const threads = (await spaceThreads()).threads;
    const details = await Promise.all(
      threads.map((thread) =>
        inSpace(() =>
          getSpaceMailThreadDetail(
            pool,
            { spaceId: shared.spaceId, userId: member.userId, role: "editor" },
            thread.threadId,
            false,
          ),
        ),
      ),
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
    const without = (rows: Awaited<ReturnType<typeof list>>) =>
      rows.map((row) => ({ ...row, project: null, links: {} }));
    expect(without(await list(owner))).toEqual(without(ownerInbox));
    expect(unread.unreadInbox).toBe(3);
  });

  it("carries nothing of the owner's other mail and no Bcc", async () => {
    for (const table of ["items", "mail_message_meta", "mail_attachments", "mail_threads"]) {
      expect(await count(shared.spaceId, `${table} x WHERE tenant_id = $1 AND x::text LIKE '%planted-%'`)).toBe(0);
    }
  });

  async function runShareStep() {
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
  }

  it("leaves a conversation that was taken out as it is, though its link is not deleted yet", async () => {
    await admin.query(
      "UPDATE personal_space_links SET metadata = '{}' WHERE tenant_id = $1 AND item_a = $2 AND relation_key = 'project'",
      [owner.tenantId, linked.threadItemId],
    );
    await admin.query(
      "UPDATE shared_mail_sources SET removed_at = now() WHERE tenant_id = $1 AND source_thread_id = $2",
      [shared.spaceId, linked.threadId],
    );

    await runShareStep();

    expect(await count(shared.spaceId, "shared_mail_sources WHERE tenant_id = $1 AND removed_at IS NULL")).toBe(1);
    await admin.query("UPDATE shared_mail_sources SET removed_at = NULL WHERE tenant_id = $1", [shared.spaceId]);
  });

  it.each([
    ["of a move's pointer, stopped before the source was opened", false, { pointer: true }],
    ["of a move's pointer, stopped before the link was confirmed", true, { pointer: true }],
    ["asked for without a move, stopped before the source was opened", false, {}],
  ])("finishes an add %s, and gives each conversation once", async (_name, opened, pointer) => {
    await admin.query(
      `UPDATE personal_space_links
          SET metadata = $3::jsonb || jsonb_build_object('pending', true, 'askedAt', now())
        WHERE tenant_id = $1 AND item_a = $2 AND relation_key = 'project'`,
      [owner.tenantId, linked.threadItemId, JSON.stringify(pointer)],
    );
    if (!opened) {
      await admin.query("DELETE FROM shared_mail_sources WHERE tenant_id = $1 AND source_thread_id = $2", [
        shared.spaceId,
        linked.threadId,
      ]);
    }
    await runShareStep();

    // Before any queued job runs: the step itself finishes the add.
    expect(await count(owner.tenantId, "personal_space_links WHERE tenant_id = $1 AND metadata ? 'pending'")).toBe(0);
    expect(await count(shared.spaceId, "shared_mail_sources WHERE tenant_id = $1")).toBe(2);
    await copyConversations(admin, pool);
    expect((await spaceThreads()).threads).toHaveLength(2);
  });
});

describe("returning a project with conversations", () => {
  let added: Awaited<ReturnType<typeof receive>>;
  let memberMailBefore: number;
  let readableAfterFailure: number;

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
    await copyConversations(admin, pool);
    memberMailBefore = await count(member.tenantId, "mail_message_meta WHERE tenant_id = $1");
    const transfer = await endShare(pool, owner, project);
    // A move whose files nobody copied writes nothing.
    await runTransfer(pool, transfer.id, {
      ...TRANSFER_STEPS,
      return: { prepare: [], move: moveBackFromSpace, settle: [] },
    });
    readableAfterFailure = (await spaceThreads()).threads.length;
    await letLeaseRunOut(admin, transfer.id);
    await runTransferStrictly(pool, transfer.id);
  });

  it("kept the mail of the space readable while the move could not run", () => {
    expect(readableAfterFailure).toBe(3);
  });

  it("leaves the owner their two threads and the member's third", async () => {
    const threads = await list(owner, { projectId: project });

    expect(threads.map((thread) => thread.threadId).sort()).toHaveLength(3);
    expect(threads.map((thread) => thread.threadId)).toEqual(expect.arrayContaining([linked.threadId, filed.threadId]));
  });

  it("moves the message only the member received into the owner's thread", async () => {
    const mine = (await list(owner, { projectId: project })).find((thread) => thread.threadId === linked.threadId);

    expect(mine?.messageCount).toBe(2);
    expect(mine?.unread).toBe(true);
    expect(await count(owner.tenantId, "mail_message_meta WHERE tenant_id = $1 AND message_id = $2", ["<a@x>"])).toBe(
      1,
    );
  });

  it("keeps the third out of the folder lists and unread counts and finds it in search", async () => {
    const inbox = (await list(owner)).map((thread) => thread.threadId);
    const unread = await runInTenant(owner.tenantId, () => withTransaction(pool, getMailSummary));
    const all = await list(owner, { box: "all" });
    const third = all.find(
      (thread) => ![linked.threadId, filed.threadId, unrelated.threadId].includes(thread.threadId),
    );

    expect(inbox.sort()).toEqual([linked.threadId, filed.threadId, unrelated.threadId].sort());
    expect(unread.unreadInbox).toBe(3);
    expect(third).toMatchObject({ unread: false, hasAttachment: true, mailboxes: [] });
    expect((await list(owner, { box: "all", unread: true })).map((thread) => thread.threadId)).not.toContain(
      third!.threadId,
    );
    const found = await runInTenant(owner.tenantId, () =>
      searchItemGroups(pool, { q: "Garden", scope: ["mail"], perGroupLimit: 20, humanActor: true }),
    );
    expect(JSON.stringify(found)).toContain(third!.threadId);
    const unreadOnes = await runInTenant(owner.tenantId, () =>
      searchItemGroups(pool, { q: "Garden is:unread", scope: ["mail"], perGroupLimit: 20, humanActor: true }),
    );
    expect(JSON.stringify(unreadOnes)).toContain(linked.threadId);
    expect(JSON.stringify(unreadOnes)).not.toContain(third!.threadId);
  });

  it("lists the third for a person it is linked to", async () => {
    const third = (await list(owner, { box: "all" })).find(
      (thread) => ![linked.threadId, filed.threadId, unrelated.threadId].includes(thread.threadId),
    )!;
    const { rows } = await admin.query<{ item_id: string }>(
      "SELECT item_id FROM mail_message_meta WHERE thread_id = $1",
      [third.threadId],
    );
    const { world } = owner;
    const person = await world.run(
      async () =>
        (await world.cp.createItem({ databaseId: world.databaseId("people"), properties: { name: "Writer" } })).id,
    );
    await world.run(() =>
      withTransaction(pool, async (client) => {
        const property = await world.cp.getPropertyByKey(world.databaseId("emails"), "senderPeople");
        await createRelationWithClient(
          client,
          { relationPropertyId: property!.id, callerItemId: rows[0]!.item_id, targetItemId: person },
          { ownerProcess: "emails" },
        );
      }),
    );

    const threads = await runInTenant(owner.tenantId, () =>
      createMailThreadListRouteHandler(pool)({ req: { url: `/api/mail/threads?personId=${person}` } }),
    );

    expect(threads.body.threads.map((thread) => thread.threadId)).toContain(third.threadId);
  });

  it.each([
    ["only mail without a mailbox", "third"],
    ["mail with and without a mailbox", "linked"],
  ] as const)("archives, trashes and reads a thread of %s, writing nothing for that mail", async (_, which) => {
    const third = (await list(owner, { box: "all" })).find(
      (thread) => ![linked.threadId, filed.threadId, unrelated.threadId].includes(thread.threadId),
    )!;
    const threadId = which === "third" ? third.threadId : linked.threadId;
    const context = { params: { threadId }, identity: { user: { id: owner.userId } } };

    await runInTenant(owner.tenantId, async () => {
      await createMailThreadReadRouteHandler(pool)({ ...context, body: { read: true } });
      await createMailThreadFlagRouteHandler(pool)({ ...context, body: { flagged: false } });
      for (const handler of [createMailThreadArchiveRouteHandler, createMailThreadTrashRouteHandler]) {
        expect((await handler(pool)(context)).status).toBe(200);
      }
      await createMailThreadRestoreRouteHandler(pool)(context).catch((error: unknown) => {
        expect(error).toBeInstanceOf(ConflictError);
      });
    });

    for (const table of ["mail_message_flag_sync_state", "mail_message_move_sync_state"]) {
      expect(
        await count(
          owner.tenantId,
          `${table} s JOIN mail_message_meta m ON m.tenant_id = s.tenant_id AND m.item_id = s.message_item_id
            WHERE s.tenant_id = $1 AND m.mailbox_item_id IS NULL`,
        ),
      ).toBe(0);
    }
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
      (thread) => ![linked.threadId, filed.threadId, unrelated.threadId].includes(thread.threadId),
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

    expect(await list(owner, { box: "all" })).toHaveLength(3);
    expect(
      await count(owner.tenantId, "items WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NOT NULL", [
        rows[0]!.item_id,
      ]),
    ).toBe(1);

    await world.run(() => world.cp.restoreItem(world.databaseId("threads"), rows[0]!.item_id));
    expect(await list(owner, { box: "all" })).toHaveLength(4);
  });

  it("sends no write for the third to a provider", async () => {
    for (const table of ["mail_message_flag_sync_state", "mail_message_move_sync_state"]) {
      expect(
        await count(
          owner.tenantId,
          `${table} s JOIN mail_message_meta m ON m.tenant_id = s.tenant_id AND m.item_id = s.message_item_id
            WHERE s.tenant_id = $1 AND m.mailbox_item_id IS NULL`,
        ),
      ).toBe(0);
    }
  });

  it("shares the third again, once", async () => {
    const third = (await list(owner, { box: "all" })).find(
      (thread) => ![linked.threadId, filed.threadId, unrelated.threadId].includes(thread.threadId),
    )!;
    const { rows } = await admin.query<{ item_id: string }>("SELECT item_id FROM mail_threads WHERE id = $1", [
      third.threadId,
    ]);
    await owner.world.link("threads", "project", rows[0]!.item_id, project);
    shared = await shareWithEditor(admin, pool, owner, project, member);
    await copyConversations(admin, pool);

    expect((await spaceThreads()).threads).toHaveLength(3);
  });
});

describe("the place of a thread without a mailbox", () => {
  const unplaced = async (name: string) => {
    const { world } = owner;
    return world.run(
      async () => (await world.cp.createItem({ databaseId: world.databaseId("projects"), properties: { name } })).id,
    );
  };

  /** A thread of the owner whose only message lost its mailbox, linked to `projectId`. */
  async function mailboxless(id: string, projectId: string) {
    const received = await receive(owner, { id, day: 5 });
    await admin.query("UPDATE mail_message_meta SET mailbox_item_id = NULL WHERE tenant_id = $1 AND item_id = $2", [
      owner.tenantId,
      received.emailId,
    ]);
    await owner.world.link("threads", "project", received.threadItemId, projectId);
    return received;
  }

  const stored = async (itemId: string) =>
    (
      await admin.query<{ trashed: boolean }>(
        "SELECT deleted_at IS NOT NULL AS trashed FROM items WHERE tenant_id = $1 AND id = $2",
        [owner.tenantId, itemId],
      )
    ).rows[0] ?? null;

  it("stays when its project is replaced in one transaction", async () => {
    const from = await unplaced("From");
    const to = await unplaced("To");
    const received = await mailboxless("<replace@x>", from);
    const { world } = owner;

    await world.run(async () => {
      const property = await world.cp.getPropertyByKey(world.databaseId("threads"), "project");
      await withTransaction(pool, async (client) => {
        const edge = { relationPropertyId: property!.id, callerItemId: received.threadItemId };
        await deleteRelationWithClient(client, { ...edge, targetItemId: from });
        await createRelationWithClient(client, { ...edge, targetItemId: to });
      });
    });

    expect(await stored(received.emailId)).toEqual({ trashed: false });
  });

  it("goes to the trash when it is taken out of its last project, one of a space", async () => {
    const local = await unplaced("Before the space");
    const received = await mailboxless("<out-of-space@x>", local);
    const projectId = randomUUID();
    await admin.query(
      `INSERT INTO personal_space_links (tenant_id, database_key, relation_key, item_a_tenant_id, item_a,
         item_b_tenant_id, item_b) VALUES ($1, 'threads', 'project', $1, $2, $3, $4)`,
      [owner.tenantId, received.threadItemId, shared.spaceId, projectId],
    );
    const { world } = owner;
    await world.run(async () => {
      const property = await world.cp.getPropertyByKey(world.databaseId("threads"), "project");
      await world.cp.deleteRelation({
        relationPropertyId: property!.id,
        callerItemId: received.threadItemId,
        targetItemId: local,
      });
    });
    expect(await stored(received.emailId)).toEqual({ trashed: false });

    await runInTenant(owner.tenantId, () =>
      createMailThreadSpaceProjectClearRouteHandler(pool)({
        params: { threadId: received.threadId },
        req: { url: `/?spaceId=${shared.spaceId}&projectId=${projectId}` },
        identity: { user: { id: owner.userId } },
      }),
    );

    expect(await stored(received.emailId)).toEqual({ trashed: true });
    expect(await stored(received.threadItemId)).toEqual({ trashed: true });
  });

  it("stays when its local project is purged while it is in a project of a space too", async () => {
    const local = await unplaced("Local");
    const received = await mailboxless("<also-shared@x>", local);
    await admin.query(
      `INSERT INTO personal_space_links (tenant_id, database_key, relation_key, item_a_tenant_id, item_a,
         item_b_tenant_id, item_b) VALUES ($1, 'threads', 'project', $1, $2, $3, gen_random_uuid())`,
      [owner.tenantId, received.threadItemId, shared.spaceId],
    );
    const { world } = owner;
    await world.run(() => world.cp.softDeleteItem(world.databaseId("projects"), local));

    await world.run(() => world.cp.purgeExpiredTrashSubtree(local, new Date(Date.now() + 60_000)));

    expect(await stored(received.emailId)).toEqual({ trashed: false });
  });

  it("is erased when its last project is purged, and not while the project is only trashed", async () => {
    const gone = await unplaced("Gone");
    const received = await mailboxless("<purged@x>", gone);
    const { world } = owner;
    await world.run(() => world.cp.softDeleteItem(world.databaseId("projects"), gone));
    expect(await stored(received.emailId)).toEqual({ trashed: false });

    await world.run(() => world.cp.purgeExpiredTrashSubtree(gone, new Date(Date.now() + 60_000)));

    expect(await stored(received.emailId)).toBeNull();
    expect(await stored(received.threadItemId)).toBeNull();
  });

  it("leaves a thread with a mailbox alone when its project is purged", async () => {
    const gone = await unplaced("Also gone");
    const received = await receive(owner, { id: "<kept@x>", day: 6 });
    await owner.world.link("threads", "project", received.threadItemId, gone);
    const { world } = owner;
    await world.run(() => world.cp.softDeleteItem(world.databaseId("projects"), gone));

    await world.run(() => world.cp.purgeExpiredTrashSubtree(gone, new Date(Date.now() + 60_000)));

    expect(await stored(received.emailId)).toEqual({ trashed: false });
  });
});

describe("a return after the owner deleted the conversation", () => {
  const AFTER_RETENTION = () => new Date(Date.now() + 31 * 24 * 60 * 60 * 1000);

  /** A project of the owner with one conversation of their own, shared and copied into the space. */
  async function sharedWithOneConversation(name: string, id: string) {
    const { world } = owner;
    const root = await world.run(
      async () => (await world.cp.createItem({ databaseId: world.databaseId("projects"), properties: { name } })).id,
    );
    const received = await receive(owner, { id, day: 7 });
    await world.link("threads", "project", received.threadItemId, root);
    await shareWithEditor(admin, pool, owner, root, member);
    await copyConversations(admin, pool);
    return { root, received };
  }

  /** Puts the message in the Trash folder of the owner's mailbox instead of its Inbox. */
  async function moveToMailboxTrash(emailId: string) {
    const { inbox, trash } = owner.mailbox.folders;
    await admin.query(
      `UPDATE item_relations SET item_a = CASE WHEN item_a = $3 THEN $4 ELSE item_a END,
              item_b = CASE WHEN item_b = $3 THEN $4 ELSE item_b END
        WHERE tenant_id = $1 AND (item_a, item_b) IN (($2, $3), ($3, $2))`,
      [owner.tenantId, emailId, inbox, trash],
    );
  }

  async function bringBack(root: string) {
    const transfer = await endShare(pool, owner, root);
    await runTransferStrictly(pool, transfer.id);
  }

  it("brings the copy back as a thread of its own when the messages are in the trash", async () => {
    const { world } = owner;
    const { root, received } = await sharedWithOneConversation("Trash", "<binned@x>");
    await world.run(() => world.cp.softDeleteItem(world.databaseId("emails"), received.emailId));

    await bringBack(root);
    await world.run(() => world.cp.purgeExpiredTrashSubtree(received.emailId, AFTER_RETENTION()));

    const threads = await list(owner, { projectId: root });
    expect(threads).toHaveLength(1);
    expect(threads[0]).toMatchObject({ messageCount: 1, mailboxes: [] });
    expect(threads[0]!.threadId).not.toBe(received.threadId);
  });

  it("brings the copy back when the owner moved theirs to the mailbox's Trash", async () => {
    const { world } = owner;
    const { root, received } = await sharedWithOneConversation("Mailbox trash", "<mail-trash@x>");
    await moveToMailboxTrash(received.emailId);

    await bringBack(root);
    await world.run(() => world.cp.softDeleteItem(world.databaseId("emails"), received.emailId));
    await world.run(() => world.cp.purgeExpiredTrashSubtree(received.emailId, AFTER_RETENTION()));

    const threads = await list(owner, { projectId: root });
    expect(threads).toHaveLength(1);
    expect(threads[0]).toMatchObject({ messageCount: 1, mailboxes: [] });
    expect(threads[0]!.threadId).not.toBe(received.threadId);
  });

  it("turns a link whose add is still pending into the thread's project", async () => {
    const { root } = await sharedWithOneConversation("Pending", "<pending-base@x>");
    const received = await receive(owner, { id: "<pending@x>", day: 9 });
    await admin.query(
      `INSERT INTO personal_space_links (tenant_id, database_key, relation_key, item_a_tenant_id, item_a,
         item_b_tenant_id, item_b, metadata)
       SELECT $1, 'threads', 'project', $1, $2, id, $3, jsonb_build_object('pending', true, 'askedAt', now())
         FROM tenants WHERE id = (SELECT item_b_tenant_id FROM personal_space_links WHERE item_b = $3 LIMIT 1)`,
      [owner.tenantId, received.threadItemId, root],
    );

    await bringBack(root);

    const threads = await list(owner, { projectId: root });
    expect(threads.map((thread) => thread.threadId)).toContain(received.threadId);
    expect(
      await count(owner.tenantId, "personal_space_links WHERE tenant_id = $1 AND item_a = $2", [received.threadItemId]),
    ).toBe(0);
  });

  it("gives a thread that had nothing to share its project back, without a copy in between", async () => {
    const { world } = owner;
    const root = await world.run(
      async () =>
        (await world.cp.createItem({ databaseId: world.databaseId("projects"), properties: { name: "Only trash" } }))
          .id,
    );
    const received = await receive(owner, { id: "<aside@x>", day: 10 });
    await world.link("threads", "project", received.threadItemId, root);
    await moveToMailboxTrash(received.emailId);
    const kept = await shareWithEditor(admin, pool, owner, root, member);
    await copyConversations(admin, pool);
    expect(await count(kept.spaceId, "mail_threads WHERE tenant_id = $1")).toBe(0);

    await bringBack(root);

    expect(
      await count(
        owner.tenantId,
        "item_relations WHERE tenant_id = $1 AND $2 IN (item_a, item_b) AND $3 IN (item_a, item_b)",
        [received.threadItemId, root],
      ),
    ).toBe(1);
  });

  it("leaves a member's thread without a mailbox that was only in the space where it is", async () => {
    const { world } = owner;
    const root = await world.run(
      async () =>
        (await world.cp.createItem({ databaseId: world.databaseId("projects"), properties: { name: "Theirs" } })).id,
    );
    const theirs = await receive(member, { id: "<theirs@x>", day: 13 });
    await admin.query("UPDATE mail_message_meta SET mailbox_item_id = NULL WHERE tenant_id = $1 AND item_id = $2", [
      member.tenantId,
      theirs.emailId,
    ]);
    const kept = await shareWithEditor(admin, pool, owner, root, member);
    await admin.query(
      `INSERT INTO personal_space_links (tenant_id, database_key, relation_key, item_a_tenant_id, item_a,
         item_b_tenant_id, item_b) VALUES ($1, 'threads', 'project', $1, $2, $3, $4)`,
      [member.tenantId, theirs.threadItemId, kept.spaceId, root],
    );

    await bringBack(root);

    expect(
      await count(member.tenantId, "personal_space_links WHERE tenant_id = $1 AND item_a = $2", [theirs.threadItemId]),
    ).toBe(0);
    expect(
      await count(member.tenantId, "items WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL", [
        [theirs.emailId, theirs.threadItemId],
      ]),
    ).toBe(2);
  });

  it("does not bring back a message the owner moved to the mailbox's Trash from a thread that stays", async () => {
    const { world } = owner;
    const root = await world.run(
      async () =>
        (await world.cp.createItem({ databaseId: world.databaseId("projects"), properties: { name: "Partly" } })).id,
    );
    const first = await receive(owner, { id: "<stays@x>", day: 11 });
    const second = await receive(owner, { id: "<binned-one@x>", day: 12, refs: ["<stays@x>"] });
    expect(second.threadId).toBe(first.threadId);
    await world.link("threads", "project", first.threadItemId, root);
    await shareWithEditor(admin, pool, owner, root, member);
    await copyConversations(admin, pool);
    await moveToMailboxTrash(second.emailId);

    await bringBack(root);

    expect(
      await count(owner.tenantId, "mail_message_meta WHERE tenant_id = $1 AND thread_id = $2", [first.threadId]),
    ).toBe(2);
  });

  it("takes the owner's thread out of the trash when its messages are live", async () => {
    const { world } = owner;
    const { root, received } = await sharedWithOneConversation("Binned thread", "<binned-thread@x>");
    await world.run(() => world.cp.softDeleteItem(world.databaseId("threads"), received.threadItemId));

    await bringBack(root);
    await world.run(() => world.cp.purgeExpiredTrashSubtree(received.threadItemId, AFTER_RETENTION()));

    const threads = await list(owner, { projectId: root });
    expect(threads.map((thread) => thread.threadId)).toEqual([received.threadId]);
    expect(threads[0]).toMatchObject({ messageCount: 1 });
  });
});

describe("a project of a space that holds kept mail", () => {
  it("can be purged, and the mail of the space stays", async () => {
    const { world } = owner;
    const root = await world.run(
      async () =>
        (await world.cp.createItem({ databaseId: world.databaseId("projects"), properties: { name: "Purged" } })).id,
    );
    const sub = await world.newLinkedItem("projects", "parent", root, { name: "Purged sub" });
    const received = await receive(owner, { id: "<in-space@x>", day: 8 });
    await world.link("threads", "project", received.threadItemId, sub);
    const kept = await shareWithEditor(admin, pool, owner, root, member);
    await copyConversations(admin, pool);
    const space = await spaceWorld(pool, kept);
    const projects = space.databaseId("projects");

    await asEditor(kept, async () => {
      await space.cp.softDeleteItem(projects, sub);
      await space.cp.purgeExpiredTrashSubtree(sub, new Date(Date.now() + 60_000));
    });

    expect(await count(kept.spaceId, "mail_threads WHERE tenant_id = $1")).toBe(1);
    expect(await count(kept.spaceId, "items WHERE tenant_id = $1 AND id = $2", [sub])).toBe(0);
  });
});

describe("sharing a project with many conversations", () => {
  const COUNT = 500;

  it("moves without waiting for mail and then adds every one", { timeout: 240_000 }, async () => {
    const { world } = owner;
    const root = await world.run(
      async () =>
        (await world.cp.createItem({ databaseId: world.databaseId("projects"), properties: { name: "Many" } })).id,
    );
    for (let i = 0; i < COUNT; i += 1) {
      const received = await receive(owner, { id: `<many-${i}@x>`, day: 9 });
      await world.link("threads", "project", received.threadItemId, root);
    }
    const share = await prepareShare(admin, pool, owner, root);

    // A move that needed the mail guard or a thread's row would wait here past its lock timeout.
    const signal = () => {
      let resolve = () => {};
      const promise = new Promise<void>((done) => (resolve = done));
      return { promise, resolve };
    };
    const held = signal();
    const release = signal();
    const notYet = { name: "notYet", run: () => Promise.reject(new Error("The settle steps come later")) };
    const holder = runInTenant(owner.tenantId, () =>
      withTransaction(pool, async (client) => {
        await lockMailThreadMutation(client);
        await client.query("SELECT 1 FROM mail_threads WHERE tenant_id = app_tenant_default() FOR UPDATE");
        held.resolve();
        await release.promise;
      }),
    );
    await held.promise;
    try {
      await runTransfer(pool, share.id, {
        ...TRANSFER_STEPS,
        share: { prepare: [], move: moveIntoSpace, settle: [notYet] },
      });
    } finally {
      release.resolve();
      await holder;
    }
    expect((await transfersOf(admin, root))[0]?.state).toBe("settling");

    await letLeaseRunOut(admin, share.id);
    await runTransferStrictly(pool, share.id);

    expect(await count(share.spaceTenantId, "shared_mail_sources WHERE tenant_id = $1")).toBe(COUNT);
    expect(await count(share.spaceTenantId, "mail_threads WHERE tenant_id = $1")).toBe(COUNT);
  });
});
