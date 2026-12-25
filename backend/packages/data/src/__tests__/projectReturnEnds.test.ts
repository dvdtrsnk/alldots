import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runAsSystem, runInTenant, runMemberlessContentWork } from "@alldots/shared";
import { createSession, markSessionReauthenticated } from "../auth/sessionsStore.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { withTransaction } from "../db/pool.js";
import { createMailThread, getMailThreadItemId } from "../mail/mailMessageMetaStore.js";
import { upsertMailThreadLink } from "../projectTransfer/personalSpaceLinksStore.js";
import { deleteOwnAccount } from "../tenancy/deleteAccount.js";
import { deleteSpace } from "../tenancy/spaceDeletion.js";
import { acceptSpaceInvitation, inviteToSpace } from "../tenancy/spaceInvitations.js";
import { changeSpaceMemberRole, removeSpaceMember, transferSpaceOwnership } from "../tenancy/spaceMembers.js";
import {
  beforeStatementsAfter,
  failingStatement,
  losingAnswerOfCommitAfter,
  runningAfterCommit,
} from "../testSupport/lostConnection.js";
import { backendPid, waitForBackendBlockedBy } from "../testSupport/lockWaits.js";
import { createFullProject } from "../testSupport/projectMoveFixtures.js";
import {
  asEditor,
  endShare,
  purgeDeletedTenants,
  shareWithEditor,
  spaceWorld,
  type SharedProject,
} from "../testSupport/projectReturnFixtures.js";
import {
  letLeaseRunOut,
  MOVE_MARK,
  newShareOwner,
  runTransfer,
  runTransferStrictly,
  tenantStatus,
  transfersOf,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { seedKeptMail } from "../testSupport/keptMailFixture.js";
import { differenceOf, snapshotTenant } from "../testSupport/tenantSnapshot.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

let adminPool: Pool;
let pool: Pool;
let owner: ShareOwner;
let projectId: string;
let taskId: string;
let shared: SharedProject;

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

beforeEach(async () => {
  owner = await newShareOwner(adminPool, pool);
  projectId = await owner.world.newProject({ name: "Garden" });
  taskId = await owner.world.newLinkedItem("tasks", "project", projectId, { name: "Dig" });
  shared = await shareWithEditor(adminPool, pool, owner, projectId);
});

const asSystem = <T>(work: () => Promise<T>): Promise<T> => runAsSystem("test", work);

async function emailOf(userId: string): Promise<string> {
  const { rows } = await adminPool.query<{ email: string }>("SELECT email FROM users WHERE id = $1", [userId]);
  return rows[0]?.email ?? "";
}

async function itemRows(tenantId: string, id: string): Promise<{ trashed: boolean }[]> {
  const { rows } = await adminPool.query<{ trashed: boolean }>(
    "SELECT deleted_at IS NOT NULL AS trashed FROM items WHERE tenant_id = $1 AND id = $2",
    [tenantId, id],
  );
  return rows;
}

function invite(email: string): Promise<void> {
  return asSystem(() =>
    inviteToSpace(pool, {
      spaceId: shared.spaceId,
      inviterUserId: owner.userId,
      email,
      role: "editor",
      appBaseUrl: "https://app.example.test",
      mailer: null,
    }),
  );
}

async function pendingInvitation(email: string): Promise<string> {
  await invite(email);
  const { rows } = await adminPool.query<{ id: string }>(
    "SELECT id FROM space_invitations WHERE tenant_id = $1 AND email = $2",
    [shared.spaceId, email],
  );
  return rows[0]?.id ?? "";
}

describe("the start of a return", () => {
  it("is the owner's alone, and repeating it returns the running transfer", async () => {
    const stranger = await newShareOwner(adminPool, pool);
    await expect(endShare(pool, stranger, projectId)).rejects.toMatchObject({ status: 404 });
    await expect(endShare(pool, shared.editor, projectId)).rejects.toMatchObject({ code: "space_owner_required" });

    const first = await endShare(pool, owner, projectId);
    const second = await endShare(pool, owner, projectId, true);

    expect(second.id).toBe(first.id);
    expect(second.trashAfter).toBe(false);
  });

  it("revokes open invitations and refuses every change of who is in the space until it ends", async () => {
    const invited = await newShareOwner(adminPool, pool);
    const invitation = await pendingInvitation(await emailOf(invited.userId));

    await endShare(pool, owner, projectId);

    const member = { spaceId: shared.spaceId, actorUserId: owner.userId, memberUserId: shared.editor.userId };
    const attempts: [string, () => Promise<void>][] = [
      ["invitation", () => invite("new@example.test")],
      ["acceptance", () => asSystem(() => acceptSpaceInvitation(pool, invitation, invited.userId))],
      ["role change", () => asSystem(() => changeSpaceMemberRole(pool, { ...member, role: "viewer" }))],
      ["removal", () => asSystem(() => removeSpaceMember(pool, member))],
      [
        "handover",
        () => asSystem(() => transferSpaceOwnership(pool, { ...member, newOwnerUserId: shared.editor.userId })),
      ],
    ];
    for (const [name, attempt] of attempts) {
      await expect(attempt(), name).rejects.toMatchObject({ code: "project_transfer_running" });
    }
    const { rows } = await adminPool.query<{ revoked: boolean }>(
      "SELECT revoked_at IS NOT NULL AS revoked FROM space_invitations WHERE id = $1",
      [invitation],
    );
    expect(rows).toEqual([{ revoked: true }]);
  });

  it("cannot be replaced by deleting the space", async () => {
    await expect(
      asSystem(() => deleteSpace(pool, { spaceId: shared.spaceId, actorUserId: owner.userId, confirmName: "Garden" })),
    ).rejects.toMatchObject({ code: "project_shared" });
    expect(await tenantStatus(adminPool, shared.spaceId)).toBe("active");
  });
});

describe("a return that cannot run yet or at all", () => {
  it("waits for an owner who is suspended and goes on once the account is active", async () => {
    const transfer = await endShare(pool, owner, projectId);
    const setStatus = (status: string) =>
      adminPool.query("UPDATE tenants SET status = $2 WHERE id = $1", [owner.tenantId, status]);
    await setStatus("suspended");
    await runTransferStrictly(pool, transfer.id);
    expect(await transfersOf(adminPool, projectId)).toMatchObject([{ state: "done" }, { state: "preparing" }]);
    expect(await tenantStatus(adminPool, shared.spaceId)).toBe("active");

    await setStatus("active");
    await letLeaseRunOut(adminPool, transfer.id);
    await runTransferStrictly(pool, transfer.id);

    expect(await itemRows(owner.tenantId, taskId)).toHaveLength(1);
    expect(await tenantStatus(adminPool, shared.spaceId)).toBe("deleting");
  });

  it("is cancelled when its space started deleting, and neither tenant changes", async () => {
    const transfer = await endShare(pool, owner, projectId);
    await adminPool.query("UPDATE tenants SET status = 'deleting' WHERE id = $1", [shared.spaceId]);
    const before = [await snapshotTenant(adminPool, owner.tenantId), await snapshotTenant(adminPool, shared.spaceId)];

    await runTransferStrictly(pool, transfer.id);

    expect(await transfersOf(adminPool, projectId)).toMatchObject([
      { state: "done" },
      { state: "cancelled", error_code: "space_closed" },
    ]);
    expect([...differenceOf(before[0]!, await snapshotTenant(adminPool, owner.tenantId)).keys()]).toEqual([]);
    expect([...differenceOf(before[1]!, await snapshotTenant(adminPool, shared.spaceId)).keys()]).toEqual([]);
  });

  it("leaves the space shared and usable after ten failures, and a new one can start", async () => {
    const transfer = await endShare(pool, owner, projectId);
    const failing = failingStatement(pool, "INSERT INTO items");
    const before = await snapshotTenant(adminPool, owner.tenantId);

    for (let attempt = 0; attempt < 10; attempt += 1) {
      await runTransfer(failing, transfer.id);
      if (attempt < 9) await letLeaseRunOut(adminPool, transfer.id);
    }

    expect(await transfersOf(adminPool, projectId)).toMatchObject([{ state: "done" }, { state: "failed" }]);
    expect(await tenantStatus(adminPool, shared.spaceId)).toBe("active");
    expect([...differenceOf(before, await snapshotTenant(adminPool, owner.tenantId)).keys()]).toEqual([]);
    const space = await spaceWorld(pool, shared);
    await asEditor(shared, () =>
      space.cp.createItem({ databaseId: space.databaseId("tasks"), properties: { name: "Still working" } }),
    );
    expect((await endShare(pool, owner, projectId)).id).not.toBe(transfer.id);
  });

  // Without the attachment no other part of the move refuses: the messages alone have to.
  it.each([true, false])(
    "is refused while the space keeps mail (with an attachment: %s), which stays with the space",
    async (attached) => {
      await asEditor(shared, () => seedKeptMail(pool, { userId: shared.editor.userId, projectId }));
      if (!attached) {
        await adminPool.query("DELETE FROM mail_attachments WHERE tenant_id = $1", [shared.spaceId]);
        await adminPool.query("DELETE FROM blobs WHERE tenant_id = $1", [shared.spaceId]);
      }
      const transfer = await endShare(pool, owner, projectId);

      await runTransfer(pool, transfer.id);

      expect(await transfersOf(adminPool, projectId)).toMatchObject([
        { state: "done" },
        { state: "failed", error_code: "project_not_shareable" },
      ]);
      expect(await tenantStatus(adminPool, shared.spaceId)).toBe("active");
      const kept = await adminPool.query("SELECT 1 FROM mail_message_meta WHERE tenant_id = $1", [shared.spaceId]);
      expect(kept.rows).toHaveLength(1);
    },
  );

  it("gives a mail thread of the owner that pointed at the project its project back", async () => {
    const threadItemId = await runInTenant(owner.tenantId, () =>
      withTransaction(pool, async (client) => {
        const thread = await createMailThread(client, "Fence");
        const itemId = await getMailThreadItemId(client, thread.id);
        await upsertMailThreadLink(client, { threadItemId: itemId, spaceId: shared.spaceId, projectId });
        return itemId;
      }),
    );
    const transfer = await endShare(pool, owner, projectId);

    await runTransferStrictly(pool, transfer.id);

    const edges = await adminPool.query(
      "SELECT 1 FROM item_relations WHERE tenant_id = $1 AND $2 IN (item_a, item_b) AND $3 IN (item_a, item_b)",
      [owner.tenantId, threadItemId, projectId],
    );
    expect(edges.rows).toHaveLength(1);
    const links = await adminPool.query("SELECT 1 FROM personal_space_links WHERE item_a = $1", [threadItemId]);
    expect(links.rows).toEqual([]);
  });

  it.each([
    ["while the space is read", (target: Pool) => failingStatement(target, "DELETE FROM item_relations", { times: 1 })],
    ["while the owner is written", (target: Pool) => failingStatement(target, "INSERT INTO items", { times: 1 })],
    ["at the commit", (target: Pool) => losingAnswerOfCommitAfter(target, MOVE_MARK)],
  ])("ends with the project once when the connection is lost %s", async (_name, failing) => {
    const transfer = await endShare(pool, owner, projectId);

    await runTransfer(failing(pool), transfer.id);
    await letLeaseRunOut(adminPool, transfer.id);
    await runTransferStrictly(pool, transfer.id);

    expect(await transfersOf(adminPool, projectId)).toMatchObject([{ state: "done" }, { state: "done" }]);
    expect(await itemRows(owner.tenantId, taskId)).toEqual([{ trashed: false }]);
    expect(await itemRows(shared.spaceId, taskId)).toEqual([]);
  });

  it("puts the project in the trash in the move itself when asked to", async () => {
    const transfer = await endShare(pool, owner, projectId, true);

    await runTransferStrictly(pool, transfer.id);

    expect(await itemRows(owner.tenantId, projectId)).toEqual([{ trashed: true }]);
    // As the ordinary trash of a project leaves its content.
    expect(await itemRows(owner.tenantId, taskId)).toEqual([{ trashed: false }]);
    await owner.world.restore(projectId);
    expect(await itemRows(owner.tenantId, projectId)).toEqual([{ trashed: false }]);
    expect(await itemRows(owner.tenantId, taskId)).toHaveLength(1);
  });
});

describe("a write that runs while the project leaves", () => {
  const writers: [string, (create: () => Promise<unknown>) => Promise<unknown>][] = [
    ["a member", (create) => asEditor(shared, create)],
    ["work without a member", (create) => runMemberlessContentWork(() => runInTenant(shared.spaceId, create))],
  ];

  it.each(writers)("is refused for %s and lands nowhere", async (_name, write) => {
    const space = await spaceWorld(pool, shared);
    const tasks = space.databaseId("tasks");
    const transfer = await endShare(pool, owner, projectId);
    let pending: Promise<unknown> | undefined;
    let outcome: unknown;
    const racing = beforeStatementsAfter(pool, MOVE_MARK, async (statement, client) => {
      if (pending !== undefined || !statement.startsWith("SET CONSTRAINTS")) return;
      const cp = createChokePoint(pool);
      pending = write(() => cp.createItem({ databaseId: tasks, properties: { name: "Late" } })).catch(
        (error: unknown) => {
          outcome = error;
        },
      );
      await waitForBackendBlockedBy(adminPool, await backendPid(client));
    });

    await runTransferStrictly(racing, transfer.id);
    await pending;

    expect(outcome).toMatchObject({ name: "NotFoundError" });
    const { rows } = await adminPool.query("SELECT 1 FROM items WHERE properties ->> 'name' = 'Late'");
    expect(rows).toEqual([]);
  });
});

describe("a return that waits for an original", () => {
  it("holds no relation of the owner, so a new task with a person elsewhere is made meanwhile", async () => {
    const other = await newShareOwner(adminPool, pool);
    const { projects, contacts } = await createFullProject(pool, other.world);
    await shareWithEditor(adminPool, pool, other, projects.root, shared.editor);
    const transfer = await endShare(pool, other, projects.root);
    const holder = await adminPool.connect();
    let returning: Promise<void>;
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM items WHERE id = $1 FOR NO KEY UPDATE", [contacts.person]);
      returning = runTransferStrictly(pool, transfer.id);
      await waitForBackendBlockedBy(adminPool, await backendPid(holder));

      const task = await other.world.newLinkedItem("tasks", "project", projects.foreign, { name: "Meanwhile" });
      await other.world.link("tasks", "people", task, contacts.person);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
    await returning;
    expect(await transfersOf(adminPool, projects.root)).toMatchObject([{ state: "done" }, { state: "done" }]);
  });
});

describe("the purge of a returned space", () => {
  it("moves a row that reached the space late before it erases the space", async () => {
    const transfer = await endShare(pool, owner, projectId);
    await runTransferStrictly(pool, transfer.id);
    const late = randomUUID();
    // No write reaches a deleting space, so the row is planted.
    await adminPool.query(
      `INSERT INTO items (tenant_id, id, database_id, properties)
       SELECT $1, $2, id, '{"name": "Late"}' FROM databases WHERE tenant_id = $1 AND owner_module_id = 'tasks'`,
      [shared.spaceId, late],
    );

    await purgeDeletedTenants(pool);

    expect(await tenantStatus(adminPool, shared.spaceId)).toBe("deleting");
    expect(await itemRows(owner.tenantId, late)).toHaveLength(1);
    await purgeDeletedTenants(pool);
    expect(await tenantStatus(adminPool, shared.spaceId)).toBeNull();
  });
});

describe("the deletion of an account with a shared project", () => {
  async function reauthenticatedSession(): Promise<string> {
    const session = await createSession(adminPool, {
      userId: owner.userId,
      tokenHash: randomUUID(),
      platform: "web",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    await asSystem(() =>
      withTransaction(adminPool, (client) =>
        markSessionReauthenticated(client, { userId: owner.userId, sessionId: session.id }),
      ),
    );
    return session.id;
  }

  const deleteAccountWith = (using: Pool, sessionId: string): Promise<void> =>
    asSystem(() => deleteOwnAccount(using, { userId: owner.userId, tenantId: owner.tenantId, sessionId }));

  it("is refused while another person is a member", async () => {
    await expect(deleteAccountWith(pool, await reauthenticatedSession())).rejects.toMatchObject({
      code: "space_ownership_pending",
    });
    expect(await tenantStatus(adminPool, shared.spaceId)).toBe("active");
  });

  it("goes through without members, past an open invitation and a confirmation that lapses in between", async () => {
    await asSystem(() =>
      removeSpaceMember(pool, {
        spaceId: shared.spaceId,
        actorUserId: owner.userId,
        memberUserId: shared.editor.userId,
      }),
    );
    await invite("pending@example.test");
    await endShare(pool, owner, projectId);
    const sessionId = await reauthenticatedSession();
    const lapsing = runningAfterCommit(pool, 1, async () => {
      await adminPool.query("UPDATE sessions SET reauthenticated_at = NULL WHERE id = $1", [sessionId]);
    });

    await deleteAccountWith(lapsing, sessionId);

    expect(await tenantStatus(adminPool, shared.spaceId)).toBe("deleting");
    expect(await tenantStatus(adminPool, owner.tenantId)).toBe("deleting");
    expect(await transfersOf(adminPool, projectId)).toMatchObject([{ state: "done" }, { state: "cancelled" }]);
  });
});
