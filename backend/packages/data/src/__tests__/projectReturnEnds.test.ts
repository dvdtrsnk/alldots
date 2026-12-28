import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  currentTenantScope,
  runAsSystem,
  runDetachedAsSystem,
  runInSpace,
  runInTenant,
  runMemberlessContentWork,
} from "@alldots/shared";
import { hashPassword } from "../auth/passwordHash.js";
import { createSession, markSessionReauthenticated } from "../auth/sessionsStore.js";
import { getOrCreateTenantDataKey } from "../credentials/tenantKeysStore.js";
import { updateUserPasswordHash } from "../auth/usersStore.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { withTransaction } from "../db/pool.js";
import { runIdempotent } from "../idempotency/idempotentResponsesStore.js";
import { confirmProposalWithClient } from "../inbox/proposalConfirm.js";
import { upsertMailThreadLink } from "../projectTransfer/personalSpaceLinksStore.js";
import { deleteOwnAccount } from "../tenancy/deleteAccount.js";
import {
  activateMembership,
  insertSpaceOwnerMembership,
  registerAccountErasureHook,
} from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { deleteSpace } from "../tenancy/spaceDeletion.js";
import { acceptSpaceInvitation, inviteToSpace } from "../tenancy/spaceInvitations.js";
import {
  changeSpaceMemberRole,
  leaveSpace,
  removeSpaceMember,
  transferSpaceOwnership,
} from "../tenancy/spaceMembers.js";
import { TENANT_STATUS_CHANNEL } from "../tenancy/tenantStatusSignal.js";
import {
  beforeStatementsAfter,
  failingStatement,
  losingAnswerOfCommitAfter,
  runningAfterCommit,
  stoppingAfterCommit,
} from "../testSupport/lostConnection.js";
import { backendPid, waitForBackendBlockedBy } from "../testSupport/lockWaits.js";
import { createFullProject, createTaskCard } from "../testSupport/projectMoveFixtures.js";
import {
  asEditor,
  endShare,
  purgeDeletedTenants,
  shareWithEditor,
  spaceWorld,
  type SharedProject,
  type SpaceWorld,
} from "../testSupport/projectReturnFixtures.js";
import {
  letLeaseRunOut,
  MOVE_MARK,
  newShareOwner,
  prepareShare,
  runTransfer,
  runTransferStrictly,
  startShare,
  tenantStatus,
  transfersOf,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { seedKeptMail } from "../testSupport/keptMailFixture.js";
import { differenceOf, snapshotTenant } from "../testSupport/tenantSnapshot.js";
import { createTestTenant, withTenantTransaction } from "../testSupport/tenantFixtures.js";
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

function invite(email: string, spaceId = shared.spaceId): Promise<void> {
  return asSystem(() =>
    inviteToSpace(pool, {
      spaceId,
      inviterUserId: owner.userId,
      email,
      role: "editor",
      appBaseUrl: "https://app.example.test",
      mailer: null,
    }),
  );
}

async function pendingInvitation(email: string, spaceId = shared.spaceId): Promise<string> {
  await invite(email, spaceId);
  const { rows } = await adminPool.query<{ id: string }>(
    "SELECT id FROM space_invitations WHERE tenant_id = $1 AND email = $2",
    [spaceId, email],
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
    const attempts: [string, () => Promise<unknown>][] = [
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
    const stranger = await newShareOwner(adminPool, pool);
    await expect(asSystem(() => acceptSpaceInvitation(pool, invitation, stranger.userId))).rejects.toMatchObject({
      name: "NotFoundError",
    });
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

  it("brings the mail the space keeps back to the owner", async () => {
    await asEditor(shared, () => seedKeptMail(pool, { userId: shared.editor.userId, projectId }));
    // The fixture stores no bytes; the transfer of a stored attachment is covered with real ones.
    await adminPool.query("DELETE FROM mail_attachments WHERE tenant_id = $1", [shared.spaceId]);
    await adminPool.query("DELETE FROM blobs WHERE tenant_id = $1", [shared.spaceId]);
    const transfer = await endShare(pool, owner, projectId);

    await runTransferStrictly(pool, transfer.id);

    const messages = await adminPool.query("SELECT mailbox_item_id FROM mail_message_meta WHERE tenant_id = $1", [
      owner.tenantId,
    ]);
    expect(messages.rows).toEqual([{ mailbox_item_id: null }]);
    const kept = await adminPool.query("SELECT 1 FROM mail_message_meta WHERE tenant_id = $1", [shared.spaceId]);
    expect(kept.rows).toEqual([]);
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

describe("what else comes back", () => {
  async function ownerDatabase(moduleId: string): Promise<string> {
    const databases = await owner.world.run(() => owner.world.cp.listDatabases());
    const found = databases.find((database) => database.ownerModuleId === moduleId);
    if (!found) throw new Error(`The owner has no database of ${moduleId}`);
    return found.id;
  }

  async function end(): Promise<void> {
    await runTransferStrictly(pool, (await endShare(pool, owner, projectId)).id);
  }

  it("makes the thread's project of a link to the space's project, and keeps no link", async () => {
    const threadsId = await ownerDatabase("threads");
    const thread = await owner.world.run(
      async () => (await owner.world.cp.createItem({ databaseId: threadsId, properties: {} })).id,
    );
    const mailThreadId = randomUUID();
    await runInTenant(owner.tenantId, () =>
      withTransaction(pool, async (client) => {
        // A thread row is made by ingest alone, which needs a mailbox.
        await client.query("INSERT INTO mail_threads (id, item_id) VALUES ($1, $2)", [mailThreadId, thread]);
        await upsertMailThreadLink(client, { threadItemId: thread, spaceId: shared.spaceId, projectId });
      }),
    );

    await end();

    const { rows } = await adminPool.query<{ edges: number; links: number }>(
      `SELECT (SELECT count(*)::int FROM item_relations
                WHERE tenant_id = $1 AND $2 IN (item_a, item_b) AND $3 IN (item_a, item_b)) AS edges,
              (SELECT count(*)::int FROM personal_space_links WHERE tenant_id = $1 AND item_a = $2) AS links`,
      [owner.tenantId, thread, projectId],
    );
    expect(rows).toEqual([{ edges: 1, links: 0 }]);
  });

  it("answers a repeat of the owner's request in the space from the personal tenant", async () => {
    await runInSpace(shared.spaceId, { userId: owner.userId, role: "owner" }, () =>
      withTransaction(pool, (client) =>
        runIdempotent(
          client,
          {
            tenantScope: currentTenantScope(),
            userId: owner.userId,
            key: "once",
            route: "/test",
            requestHash: "hash",
          },
          () => Promise.resolve({ status: 201, body: { made: true } }),
        ),
      ),
    );

    await end();

    const { rows } = await adminPool.query(
      "SELECT 1 FROM idempotent_responses WHERE tenant_id = $1 AND user_id = $2 AND key = 'once'",
      [owner.tenantId, owner.userId],
    );
    expect(rows).toHaveLength(1);
  });

  it("goes to the new owner after a handover", async () => {
    await asSystem(() =>
      transferSpaceOwnership(pool, {
        spaceId: shared.spaceId,
        actorUserId: owner.userId,
        newOwnerUserId: shared.editor.userId,
      }),
    );

    await runTransferStrictly(pool, (await endShare(pool, shared.editor, projectId)).id);

    expect(await itemRows(shared.editor.tenantId, taskId)).toEqual([{ trashed: false }]);
    expect(await itemRows(owner.tenantId, taskId)).toEqual([]);
  });

  it("comes back past a card in the trash that names the space", async () => {
    await end();
    const cardId = await createTaskCard(pool, owner.world, projectId);
    const cardsId = await ownerDatabase("processingProposals");
    await owner.world.run(() =>
      withTransaction(pool, (client) =>
        confirmProposalWithClient(client, { processingProposalsDatabaseId: cardsId }, cardId),
      ),
    );
    // The confirmation writes a page into the task it makes, and a page does not move yet.
    await adminPool.query(
      "DELETE FROM docs WHERE tenant_id = $1 AND item_id IN (SELECT (r ->> 'itemId')::uuid FROM items c, jsonb_array_elements(c.properties -> 'results') r WHERE c.id = $2)",
      [owner.tenantId, cardId],
    );
    shared = await shareWithEditor(adminPool, pool, owner, projectId, shared.editor);
    await owner.world.run(() => owner.world.cp.softDeleteItem(cardsId, cardId));

    await end();

    expect(await transfersOf(adminPool, projectId)).toMatchObject([
      { state: "done" },
      { state: "done" },
      { state: "done" },
      { state: "done" },
    ]);
    const { rows } = await adminPool.query<{ named: number }>(
      `SELECT count(*)::int AS named FROM items c, jsonb_array_elements(c.properties -> 'results') r
        WHERE c.id = $1 AND r ? 'spaceId'`,
      [cardId],
    );
    expect(rows).toEqual([{ named: 0 }]);
  });
});

const addHeld = (
  space: SpaceWorld,
  moduleId: string,
  properties: Record<string, unknown> = {},
): Promise<{ id: string }> =>
  space.cp.createItem({ databaseId: space.databaseId(moduleId), properties: { name: "Held", ...properties } });

describe("a return of what the space made itself", () => {
  const contents: [string, string, Record<string, unknown>][] = [
    ["an event", "events", { date: "2027-02-01" }],
    ["a transcript", "transcripts", {}],
  ];

  it.each(contents)("brings %s made in the space to the owner", async (_name, moduleId, properties) => {
    const space = await spaceWorld(pool, shared);
    const { id: heldId } = await asEditor(shared, () => addHeld(space, moduleId, properties));
    const transfer = await endShare(pool, owner, projectId);

    await runTransferStrictly(pool, transfer.id);

    expect(await itemRows(owner.tenantId, heldId)).toEqual([{ trashed: false }]);
    expect(await itemRows(shared.spaceId, heldId)).toEqual([]);
  });
});

describe("a return of a space with an agent's server", () => {
  it("leaves the server to end with the space", async () => {
    const space = await spaceWorld(pool, shared);
    const { id: serverId } = await asEditor(shared, () => addHeld(space, "mcpServers"));
    const transfer = await endShare(pool, owner, projectId);

    await runTransferStrictly(pool, transfer.id);

    expect(await itemRows(owner.tenantId, serverId)).toEqual([]);
  });
});

describe("a project shared again while its return still settles", () => {
  it("ends with a return of its own", async () => {
    const first = await endShare(pool, owner, projectId);
    await runTransfer(losingAnswerOfCommitAfter(pool, MOVE_MARK), first.id);
    const again = await shareWithEditor(adminPool, pool, owner, projectId, shared.editor);

    const second = await endShare(pool, owner, projectId);
    await runTransferStrictly(pool, second.id);

    expect(second.id).not.toBe(first.id);
    expect(second.spaceTenantId).toBe(again.spaceId);
    expect(await itemRows(owner.tenantId, taskId)).toEqual([{ trashed: false }]);
  });
});

describe("private notes of the owner", () => {
  it("wait in the personal tenant and are back at the next sharing", async () => {
    const noted = [projectId, taskId];
    for (const itemId of noted) {
      await runInSpace(shared.spaceId, { userId: owner.userId, role: "owner" }, () =>
        createChokePoint(pool).setPersonalValues(
          { itemId, values: { privateNote: "mine" } },
          owner.userId,
          owner.userId,
        ),
      );
    }

    await runTransferStrictly(pool, (await endShare(pool, owner, projectId)).id);
    shared = await shareWithEditor(adminPool, pool, owner, projectId, shared.editor);

    const { rows } = await adminPool.query<{ item_id: string }>(
      "SELECT item_id FROM member_property_values WHERE tenant_id = $1 AND user_id = $2 AND value = '\"mine\"'",
      [shared.spaceId, owner.userId],
    );
    expect(rows.map((row) => row.item_id).sort()).toEqual([...noted].sort());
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
  async function reauthenticatedSession(userId = owner.userId): Promise<string> {
    const session = await createSession(adminPool, {
      userId,
      tokenHash: randomUUID(),
      platform: "web",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    await asSystem(() =>
      withTransaction(adminPool, (client) => markSessionReauthenticated(client, { userId, sessionId: session.id })),
    );
    return session.id;
  }

  const deleteAccountWith = (using: Pool, sessionId: string): Promise<void> =>
    asSystem(() => deleteOwnAccount(using, { userId: owner.userId, tenantId: owner.tenantId, sessionId }));

  const removeEditor = () =>
    asSystem(() =>
      removeSpaceMember(pool, {
        spaceId: shared.spaceId,
        actorUserId: owner.userId,
        memberUserId: shared.editor.userId,
      }),
    );

  it("runs the erasure hooks for every space the account does not own, an active membership included", async () => {
    const other = await owner.world.newProject({ name: "Shed" });
    const second = await shareWithEditor(adminPool, pool, owner, other, shared.editor);
    const { userId, tenantId } = shared.editor;
    await asSystem(() =>
      removeSpaceMember(pool, { spaceId: second.spaceId, actorUserId: owner.userId, memberUserId: userId }),
    );
    const erased: string[] = [];
    registerAccountErasureHook(async (_client, spaceId, erasedUserId) => {
      if (erasedUserId === userId) erased.push(spaceId);
    });
    const sessionId = await reauthenticatedSession(userId);

    await asSystem(() => deleteOwnAccount(pool, { userId, tenantId, sessionId }));

    expect(erased.sort()).toEqual([shared.spaceId, second.spaceId].sort());
  });

  it("cancels no transfer of a space it does not delete", async () => {
    await removeEditor();
    const other = await owner.world.newProject({ name: "Shed" });
    await shareWithEditor(adminPool, pool, owner, other, shared.editor);
    await endShare(pool, owner, other);

    await expect(deleteAccountWith(pool, await reauthenticatedSession())).rejects.toMatchObject({
      code: "space_ownership_pending",
    });

    expect(await transfersOf(adminPool, other)).toMatchObject([{ state: "done" }, { state: "preparing" }]);
  });

  it("leaves every shared project when a person joins one after the deletion of another has begun", async () => {
    const other = await owner.world.newProject({ name: "Shed" });
    const second = await shareWithEditor(adminPool, pool, owner, other, shared.editor);
    const spaces = [shared.spaceId, second.spaceId];
    for (const spaceId of spaces) {
      await asSystem(() =>
        removeSpaceMember(pool, { spaceId, actorUserId: owner.userId, memberUserId: shared.editor.userId }),
      );
    }
    let joined = false;
    const joining = beforeStatementsAfter(pool, "UPDATE tenants SET status", async (statement) => {
      if (joined || statement !== "COMMIT") return;
      joined = true;
      const { rows } = await adminPool.query<{ id: string }>(
        "SELECT id FROM tenants WHERE id = ANY($1::uuid[]) AND status = 'active' ORDER BY id",
        [spaces],
      );
      // The other space, which no transaction of the deletion holds yet.
      const free = await Promise.all(
        rows.map(async ({ id }) => {
          const client = await adminPool.connect();
          try {
            await client.query("BEGIN");
            const { rowCount } = await client.query("SELECT 1 FROM tenants WHERE id = $1 FOR UPDATE SKIP LOCKED", [id]);
            await client.query("ROLLBACK");
            return rowCount === 1 ? [id] : [];
          } finally {
            client.release();
          }
        }),
      );
      const [spaceId] = free.flat();
      if (spaceId === undefined) return;
      await runDetachedAsSystem("test", () =>
        runInTenant(spaceId, () =>
          withTransaction(pool, (client) => activateMembership(client, spaceId, shared.editor.userId, "editor")),
        ),
      );
    });

    const outcome = await deleteAccountWith(joining, await reauthenticatedSession()).then(
      () => "deleted",
      () => "refused",
    );
    expect(joined).toBe(true);
    await purgeDeletedTenants(pool);

    const { rows } = await adminPool.query("SELECT id FROM items WHERE id = ANY($1::uuid[])", [[projectId, other]]);
    expect({ outcome, projects: rows.length }).toEqual({ outcome, projects: outcome === "refused" ? 2 : 0 });
  });

  it("is refused while another person is a member", async () => {
    await expect(deleteAccountWith(pool, await reauthenticatedSession())).rejects.toMatchObject({
      code: "space_ownership_pending",
    });
    expect(await tenantStatus(adminPool, shared.spaceId)).toBe("active");
  });

  it("goes through without members, past an open invitation", async () => {
    await removeEditor();
    await invite("pending@example.test");
    await endShare(pool, owner, projectId);
    await seedKey(shared.spaceId);

    await deleteAccountWith(pool, await reauthenticatedSession());

    expect(await tenantStatus(adminPool, shared.spaceId)).toBe("deleting");
    expect(await tenantStatus(adminPool, owner.tenantId)).toBe("deleting");
    expect(await keysOf([shared.spaceId])).toBe(0);
    expect(await transfersOf(adminPool, projectId)).toMatchObject([{ state: "done" }, { state: "cancelled" }]);
  });

  interface TwoProjects {
    spaces: [string, string];
    projects: [string, string];
  }

  /** Two shared projects, each without another member. */
  async function twoAloneProjects(): Promise<TwoProjects> {
    const other = await owner.world.newProject({ name: "Shed" });
    const second = await shareWithEditor(adminPool, pool, owner, other, shared.editor);
    const spaces: [string, string] = [shared.spaceId, second.spaceId];
    for (const spaceId of spaces) {
      await asSystem(() =>
        removeSpaceMember(pool, { spaceId, actorUserId: owner.userId, memberUserId: shared.editor.userId }),
      );
    }
    return { spaces, projects: [projectId, other] };
  }

  /** What is left after the purge has run. */
  async function afterPurge({ spaces, projects }: TwoProjects): Promise<{ projects: number; tenants: unknown[] }> {
    await purgeDeletedTenants(pool);
    const { rows } = await adminPool.query("SELECT id FROM items WHERE id = ANY($1::uuid[])", [projects]);
    const tenants = [];
    for (const tenantId of [...spaces, owner.tenantId]) tenants.push(await tenantStatus(adminPool, tenantId));
    return { projects: rows.length, tenants };
  }

  const AS_BEFORE = { projects: 2, tenants: ["active", "active", "active"] };
  const ALL_DELETED = { projects: 0, tenants: [null, null, null] };

  type Moment = "before the decision" | "while the decision holds its locks" | 1 | 2 | 3;

  /**
   * `pool` on which `work` runs at `moment` of a deletion: before its first statement, at its commit with every lock
   * held, where `work` must end up waiting for one of them, or right after one of its commits. `done` waits for it.
   */
  function at(moment: Moment, work: () => Promise<unknown>): { using: Pool; done: () => Promise<unknown> } {
    let running: Promise<unknown> | undefined;
    let ran = false;
    const start = (): void => {
      ran = true;
      running = runDetachedAsSystem("test", work).then(
        () => "done",
        (error: unknown) => error,
      );
    };
    let using: Pool;
    if (typeof moment === "number") {
      using = runningAfterCommit(pool, moment, async () => {
        start();
        await running;
      });
    } else if (moment === "before the decision") {
      using = beforeStatementsAfter(pool, "BEGIN", async () => {
        if (ran) return;
        start();
        await running;
      });
    } else {
      using = beforeStatementsAfter(pool, "UPDATE tenants SET status", async (statement, client) => {
        if (ran || statement !== "COMMIT") return;
        start();
        await waitForBackendBlockedBy(adminPool, await backendPid(client));
      });
    }
    return {
      using,
      done: async () => {
        expect(ran).toBe(true);
        return running;
      },
    };
  }

  const MOMENTS: Moment[] = ["before the decision", "while the decision holds its locks", 1, 2, 3];

  it.each(MOMENTS.flatMap((moment) => [0, 1].map((space) => ({ moment, space }))))(
    "has one end for a person who joins space $space $moment",
    async ({ moment, space }) => {
      const two = await twoAloneProjects();
      const joiner = await newShareOwner(adminPool, pool);
      const invitation = await pendingInvitation(await emailOf(joiner.userId), two.spaces[space]);
      const join = at(moment, () => acceptSpaceInvitation(pool, invitation, joiner.userId));

      const deletion = deleteAccountWith(join.using, await reauthenticatedSession());

      if (moment === "before the decision") {
        await expect(deletion).rejects.toMatchObject({ code: "space_ownership_pending" });
        expect(await join.done()).toBe("done");
        expect(await afterPurge(two)).toEqual(AS_BEFORE);
      } else {
        await deletion;
        expect(await join.done()).toMatchObject({ name: "NotFoundError" });
        expect(await afterPurge(two)).toEqual(ALL_DELETED);
      }
    },
  );

  it.each(MOMENTS)("has one end for a password changed %s", async (moment) => {
    const two = await twoAloneProjects();
    const password = "correct horse battery staple";
    await updateUserPasswordHash(adminPool, owner.userId, await hashPassword(password));
    const changed = await hashPassword("another password entirely");
    const change = at(moment, () => updateUserPasswordHash(adminPool, owner.userId, changed));

    const deletion = asSystem(() =>
      deleteOwnAccount(change.using, { userId: owner.userId, tenantId: owner.tenantId, password, ip: "127.0.0.1" }),
    );

    if (moment === "before the decision") {
      await expect(deletion).rejects.toMatchObject({ code: "reauthentication_failed" });
      expect(await change.done()).toBe("done");
      expect(await afterPurge(two)).toEqual(AS_BEFORE);
    } else {
      await deletion;
      expect(await change.done()).toBe("done");
      expect(await afterPurge(two)).toEqual(ALL_DELETED);
    }
  });

  it("refuses a confirmation that lapsed before the decision, and changes nothing", async () => {
    const two = await twoAloneProjects();
    const sessionId = await reauthenticatedSession();
    const lapse = at("before the decision", () =>
      adminPool.query("UPDATE sessions SET reauthenticated_at = NULL WHERE id = $1", [sessionId]),
    );

    await expect(deleteAccountWith(lapse.using, sessionId)).rejects.toMatchObject({
      code: "reauthentication_required",
    });

    expect(await afterPurge(two)).toEqual(AS_BEFORE);
  });

  async function seedKey(spaceId: string): Promise<void> {
    await runInTenant(spaceId, () =>
      withTenantTransaction(adminPool, spaceId, (client) => getOrCreateTenantDataKey(client)),
    );
  }

  async function keysOf(tenantIds: string[]): Promise<number> {
    const { rows } = await adminPool.query("SELECT 1 FROM tenant_keys WHERE tenant_id = ANY($1::uuid[])", [tenantIds]);
    return rows.length;
  }

  it("leaves the purge to finish a run that died after the decision", async () => {
    const two = await twoAloneProjects();
    for (const spaceId of two.spaces) await seedKey(spaceId);
    const sessionId = await reauthenticatedSession();
    await expect(deleteAccountWith(stoppingAfterCommit(pool, 1), sessionId)).rejects.toThrow("The connection was lost");
    expect(await keysOf(two.spaces)).toBe(2);
    const told: string[] = [];
    const listener = await adminPool.connect();
    try {
      listener.on("notification", (message) => told.push(message.payload ?? ""));
      await listener.query(`LISTEN ${TENANT_STATUS_CHANNEL}`);

      expect(await afterPurge(two)).toEqual(ALL_DELETED);

      await listener.query("SELECT 1");
    } finally {
      listener.release(true);
    }
    expect(await keysOf(two.spaces)).toBe(0);
    for (const spaceId of two.spaces) expect(told.join()).toContain(spaceId);
  });

  it("is done when the rest of a space's deletion fails, which the purge repeats", async () => {
    const two = await twoAloneProjects();
    for (const spaceId of two.spaces) await seedKey(spaceId);
    const failing = failingStatement(pool, "SELECT email FROM space_invitations WHERE tenant_id", { times: 1 });

    await deleteAccountWith(failing, await reauthenticatedSession());

    // The first space failed as a whole, the second was completed all the same.
    expect(await keysOf(two.spaces)).toBe(1);
    expect(await afterPurge(two)).toEqual(ALL_DELETED);
  });

  it("waits for a running seed without holding the user's row", async () => {
    const spaceId = await createTestTenant(adminPool, { kind: "space", status: "provisioning" });
    await runInTenant(spaceId, () =>
      withTransaction(pool, (client) => insertSpaceOwnerMembership(client, spaceId, owner.userId)),
    );
    await removeEditor();
    const sessionId = await reauthenticatedSession();
    let deletion: Promise<void> | undefined;
    let userRowFree = false;
    const seeding = beforeStatementsAfter(pool, "FOR SHARE", async (_statement, client) => {
      if (deletion !== undefined) return;
      deletion = runDetachedAsSystem("test", () => deleteAccountWith(pool, sessionId));
      await waitForBackendBlockedBy(adminPool, await backendPid(client));
      // What a seed may ask for, which the waiting deletion must not hold.
      await client.query("SELECT 1 FROM users WHERE id = $1 FOR KEY SHARE NOWAIT", [owner.userId]);
      userRowFree = true;
    });

    // The activation after the seed races the deletion and may be refused.
    await Promise.allSettled([provisionTenant(seeding, spaceId, { spaceProfile: { name: "Home", locale: "en" } })]);
    await deletion;

    expect(userRowFree).toBe(true);
    expect(await tenantStatus(adminPool, spaceId)).toBe("deleting");
    expect(await tenantStatus(adminPool, owner.tenantId)).toBe("deleting");
  });

  it("waits for the seed of a share and deletes its space", async () => {
    await removeEditor();
    const other = await owner.world.newProject({ name: "Shed" });
    const share = await startShare(pool, owner, other);
    const sessionId = await reauthenticatedSession();
    let deletion: Promise<void> | undefined;
    const seeding = beforeStatementsAfter(
      pool,
      "pg_advisory_xact_lock($1, hashtext($2))",
      async (statement, client) => {
        // The first statement after the seed's lock is the one that takes the space's row.
        if (deletion !== undefined || statement.includes("FOR SHARE")) return;
        deletion = runDetachedAsSystem("test", () => deleteAccountWith(pool, sessionId));
        await waitForBackendBlockedBy(adminPool, await backendPid(client));
      },
    );

    await runTransfer(seeding, share.id);
    await deletion;

    expect(deletion).toBeDefined();
    expect(await tenantStatus(adminPool, share.spaceTenantId)).toBe("deleting");
    expect(await tenantStatus(adminPool, owner.tenantId)).toBe("deleting");
  });

  it.each(["share", "return"] as const)("waits for a %s that is moving the project", async (direction) => {
    await removeEditor();
    const other = await owner.world.newProject({ name: "Shed" });
    const transfer =
      direction === "share"
        ? await prepareShare(adminPool, pool, owner, other)
        : await endShare(pool, owner, projectId);
    const sessionId = await reauthenticatedSession();
    let deletion: Promise<void> | undefined;
    const moving = beforeStatementsAfter(pool, MOVE_MARK, async (statement, client) => {
      if (deletion !== undefined || statement !== "COMMIT") return;
      deletion = runDetachedAsSystem("test", () => deleteAccountWith(pool, sessionId));
      await waitForBackendBlockedBy(adminPool, await backendPid(client));
    });

    await runTransfer(moving, transfer.id);
    await deletion;

    expect(deletion).toBeDefined();
    expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBe("deleting");
    expect(await tenantStatus(adminPool, owner.tenantId)).toBe("deleting");
  });

  it("cancels a share that started before the user's row was held", async () => {
    await removeEditor();
    const other = await owner.world.newProject({ name: "Shed" });
    const sessionId = await reauthenticatedSession();
    let started = false;
    const starting = beforeStatementsAfter(pool, "FROM project_transfers", async () => {
      if (started) return;
      started = true;
      await runDetachedAsSystem("test", () => startShare(pool, owner, other));
    });

    await deleteAccountWith(starting, sessionId);

    expect(await transfersOf(adminPool, other)).toMatchObject([{ state: "cancelled", error_code: "space_closed" }]);
  });

  it("waits for a member who is leaving and then deletes the space", async () => {
    const sessionId = await reauthenticatedSession();
    let deletion: Promise<void> | undefined;
    const leaving = beforeStatementsAfter(pool, "UPDATE tenant_memberships SET state", async (statement, client) => {
      if (deletion !== undefined || statement !== "COMMIT") return;
      deletion = runDetachedAsSystem("test", () => deleteAccountWith(pool, sessionId));
      await waitForBackendBlockedBy(adminPool, await backendPid(client));
    });

    await asSystem(() => leaveSpace(leaving, shared.spaceId, shared.editor.userId));
    await deletion;

    expect(deletion).toBeDefined();
    expect(await tenantStatus(adminPool, shared.spaceId)).toBe("deleting");
    expect(await tenantStatus(adminPool, owner.tenantId)).toBe("deleting");
  });

  it("ends beside a write of the user in one of the spaces, after a retry", async () => {
    await removeEditor();
    const inSpace = <T>(work: () => Promise<T>) =>
      runInSpace(shared.spaceId, { userId: owner.userId, role: "owner" }, work);
    const databases = await inSpace(() => createChokePoint(pool).listDatabases());
    const tasks = databases.find((database) => database.ownerModuleId === "tasks")?.id ?? "";
    const sessionId = await reauthenticatedSession();
    let deletion: Promise<void> | undefined;
    const writing = beforeStatementsAfter(pool, "FOR SHARE OF m", async (_statement, client) => {
      if (deletion !== undefined) return;
      // The write holds its membership row; the deletion holds the user's row and waits for it.
      deletion = runDetachedAsSystem("test", () => deleteAccountWith(pool, sessionId));
      await waitForBackendBlockedBy(adminPool, await backendPid(client));
    });

    await inSpace(() =>
      createChokePoint(writing).createItem({ databaseId: tasks, properties: { name: "Meanwhile" } }, owner.userId),
    );
    await deletion;

    expect(deletion).toBeDefined();
    expect(await tenantStatus(adminPool, shared.spaceId)).toBe("deleting");
    expect(await tenantStatus(adminPool, owner.tenantId)).toBe("deleting");
  });
});
