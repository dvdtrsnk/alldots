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
import { updateUserPasswordHash } from "../auth/usersStore.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { withTransaction } from "../db/pool.js";
import { runIdempotent } from "../idempotency/idempotentResponsesStore.js";
import { confirmProposalWithClient } from "../inbox/proposalConfirm.js";
import { upsertMailThreadLink } from "../projectTransfer/personalSpaceLinksStore.js";
import { deleteOwnAccount } from "../tenancy/deleteAccount.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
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

  const removeEditor = () =>
    asSystem(() =>
      removeSpaceMember(pool, {
        spaceId: shared.spaceId,
        actorUserId: owner.userId,
        memberUserId: shared.editor.userId,
      }),
    );

  it("cancels no transfer of a space it does not delete", async () => {
    await removeEditor();
    const other = await owner.world.newProject({ name: "Shed" });
    const second = await shareWithEditor(adminPool, pool, owner, other, shared.editor);
    await asSystem(() =>
      removeSpaceMember(pool, {
        spaceId: second.spaceId,
        actorUserId: owner.userId,
        memberUserId: shared.editor.userId,
      }),
    );
    await endShare(pool, owner, other);
    const sessionId = await reauthenticatedSession();
    const joining = runningAfterCommit(pool, 1, async () => {
      await runInTenant(second.spaceId, () =>
        withTransaction(pool, (client) => activateMembership(client, second.spaceId, shared.editor.userId, "editor")),
      );
    });

    await expect(deleteAccountWith(joining, sessionId)).rejects.toMatchObject({ code: "space_ownership_pending" });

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

  it("refuses a password changed after the first confirmation", async () => {
    await removeEditor();
    const password = "correct horse battery staple";
    await updateUserPasswordHash(adminPool, owner.userId, await hashPassword(password));
    const changing = runningAfterCommit(pool, 1, async () => {
      await updateUserPasswordHash(adminPool, owner.userId, await hashPassword("another password entirely"));
    });

    await expect(
      asSystem(() =>
        deleteOwnAccount(changing, { userId: owner.userId, tenantId: owner.tenantId, password, ip: "127.0.0.1" }),
      ),
    ).rejects.toMatchObject({ code: "reauthentication_failed" });

    expect(await tenantStatus(adminPool, owner.tenantId)).toBe("active");
  });

  it("is refused while another person is a member", async () => {
    await expect(deleteAccountWith(pool, await reauthenticatedSession())).rejects.toMatchObject({
      code: "space_ownership_pending",
    });
    expect(await tenantStatus(adminPool, shared.spaceId)).toBe("active");
  });

  it("goes through without members, past an open invitation and a confirmation that lapses in between", async () => {
    await removeEditor();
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
