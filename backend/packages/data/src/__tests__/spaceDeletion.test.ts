import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { escapeIdentifier, type Pool, type PoolClient } from "pg";
import { currentTenantScope, runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { patchAppPreferences } from "../appPreferences/appPreferencesStore.js";
import { insertAgentRunEvent } from "../agentRuns/agentRunEventsStore.js";
import { createAgentRun } from "../agentRuns/agentRunsStore.js";
import { hashPassword } from "../auth/passwordHash.js";
import { createSession } from "../auth/sessionsStore.js";
import { createUser } from "../auth/usersStore.js";
import { insertActiveSpaceEventBinding } from "../calendar/calendarBindingStore.js";
import { createDatabase, getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { raiseProblem } from "../semp/sempProblemsStore.js";
import { createItemWithClient, updateItemWithClient } from "../chokePoint/itemWrites.js";
import { getDecryptedCredential, storeCredential } from "../credentials/externalCredentialsStore.js";
import { withTransaction } from "../db/pool.js";
import { runSeed } from "../db/runSeed.js";
import { mutateDocWithClient } from "../docs/docPersistence.js";
import { getOrCreateDoc } from "../docs/docsStore.js";
import { agentGuidanceDriftFindingsStore } from "../guidanceDrift/agentGuidanceDriftFindingsStore.js";
import { runIdempotent } from "../idempotency/idempotentResponsesStore.js";
import { LocalFsBlobStorageWriter } from "../mail/blobStorage.js";
import { startProjectShare } from "../projectTransfer/startProjectShare.js";
import { createPendingApprovalRequest, decideApprovalRequest } from "../mcp/approvalRequestsStore.js";
import { MCP_SERVERS_MODULE_ID } from "../seed/mcpModuleKeys.js";
import { projectAgentGuidanceStore } from "../projectAgentGuidanceStore.js";
import { PROJECTS_MODULE_ID, TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { UnauthorizedError } from "../errors.js";
import { handleNotificationFanoutTask } from "../notifications/notificationFanoutJob.js";
import { NOTIFICATION_KINDS } from "../notifications/notificationKinds.js";
import { patchNotificationPreferences } from "../notifications/notificationPreferencesStore.js";
import { resolveNotificationsBySource, visitNotification } from "../notifications/notificationsStore.js";
import { writeNotification } from "../notifications/notify.js";
import { markAllNotificationsReadAcrossTenants } from "../notifications/userNotifications.js";
import { claimPushDeliveryTargets } from "../push/pushDeliveriesStore.js";
import type { PushSenders } from "../push/pushSenders.js";
import { registerPushSubscription } from "../push/pushSubscriptionActions.js";
import { upsertApnsSubscription } from "../push/pushSubscriptionsStore.js";
import { publishWithChangeLog } from "../sync/syncChangeLog.js";
import { LastAdminError, suspendAccount } from "../tenancy/accountsAdminStore.js";
import {
  deleteAccountAsAdmin,
  deleteOwnAccount,
  ReauthenticationFailedError,
  SpaceOwnershipPendingError,
} from "../tenancy/deleteAccount.js";
import { logger } from "../tenancy/logger.js";
import {
  getActiveSpaceMembership,
  listActiveSpaceMemberships,
  activateMembership,
} from "../tenancy/membershipsStore.js";
import { replaceMemberCalendarFeed } from "../tenancy/spaceCalendarFeedsStore.js";
import {
  acceptSpaceInvitation,
  declineSpaceInvitation,
  inviteToSpace,
  listPendingSpaceInvitations,
} from "../tenancy/spaceInvitations.js";
import { leaveSpace, removeSpaceMember, transferSpaceOwnership } from "../tenancy/spaceMembers.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { handleTenantExportExpirySweepTask } from "../tenancy/tenantExportJob.js";
import {
  listTenantExports,
  markTenantExportReady,
  markTenantExportRunning,
  requestTenantExport,
} from "../tenancy/tenantExportsStore.js";
import { handleTenantPurgeTask, replayTenantDeletions, type TenantPurgeDirs } from "../tenancy/tenantPurgeJob.js";
import { backendPid, waitForBackendBlockedBy } from "../testSupport/lockWaits.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { createHeartbeat } from "../scheduler/schedulerStore.js";
import { projectAgentGuidanceVersionStore } from "../projectAgentGuidanceVersionStore.js";
import { createSeededSpace, endSpace } from "../testSupport/spaceFixtures.js";
import { createProjectTreeWorld } from "../testSupport/projectTreeFixtures.js";
import {
  runTransfer,
  runTransferStrictly,
  startShare,
  STEPS_WITH_WAITING_MOVE,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { endShare, shareWithEditor } from "../testSupport/projectReturnFixtures.js";

const PASSWORD = "s3cret-password";
const IP = "10.1.2.3";
const countSchema = z.object({ n: z.coerce.number() });

/** For work that finishes in the background: as long as the lock helpers wait. */
const BACKGROUND_WAIT = { timeout: 20_000 };

interface Member {
  userId: string;
  tenantId: string;
  email: string;
}

let adminPool: Pool;
let pool: Pool;
let dirs: TenantPurgeDirs;

async function newMember(role: "admin" | "member" = "member", displayName?: string): Promise<Member> {
  const tenantId = await createTestTenant(adminPool, { status: "provisioning" });
  const email = `${randomUUID()}@example.test`;
  const user = await createUser(adminPool, {
    email,
    passwordHash: await hashPassword(PASSWORD),
    tenantId,
    role,
    displayName,
  });
  await provisionTenant(pool, tenantId);
  return { userId: user.id, tenantId, email };
}

const newSpace = async (owner: Member, name = "Shared"): Promise<string> =>
  (await createSeededSpace(pool, { ownerUserId: owner.userId, name, project: true })).spaceId;

function join_(spaceId: string, member: Member, role: "editor" | "viewer" = "editor"): Promise<void> {
  return runAsSystem("test", () =>
    withTransaction(pool, (client) => activateMembership(client, spaceId, member.userId, role)),
  );
}

const asSystem = <T>(fn: () => Promise<T>): Promise<T> => runAsSystem("test", fn);

/** As the route runs it: in a system scope, outside the personal tenant. */
const deleteWithPassword = (member: Member): Promise<void> =>
  asSystem(() =>
    deleteOwnAccount(pool, { userId: member.userId, tenantId: member.tenantId, password: PASSWORD, ip: IP }),
  );

const purge = (): Promise<void> => handleTenantPurgeTask(pool, dirs);

async function scalar(sql: string, params: unknown[]): Promise<number> {
  const { rows } = await adminPool.query<Record<string, unknown>>(sql, params);
  return countSchema.parse(rows[0]).n;
}

async function statusOf(tenantId: string): Promise<string | undefined> {
  const { rows } = await adminPool.query<{ status: string }>("SELECT status FROM tenants WHERE id = $1", [tenantId]);
  return rows[0]?.status;
}

async function membershipOf(spaceId: string, member: Member): Promise<{ role: string; state: string } | undefined> {
  const { rows } = await adminPool.query<{ role: string; state: string }>(
    "SELECT role, state FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2",
    [spaceId, member.userId],
  );
  return rows[0];
}

const userExists = async (member: Member): Promise<boolean> =>
  (await scalar("SELECT count(*) AS n FROM users WHERE id = $1", [member.userId])) === 1;

const tombstoned = async (tenantId: string): Promise<boolean> =>
  (await scalar("SELECT count(*) AS n FROM tenant_deletions WHERE tenant_id = $1", [tenantId])) === 1;

/** The tenant tables (and nothing else) that still hold a row of the tenant. */
async function tablesHolding(tenantId: string): Promise<string[]> {
  const { rows: tables } = await adminPool.query<{ relname: string }>(
    `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
        AND obj_description(c.oid, 'pg_class') = 'alldots:tenancy=tenant'
      ORDER BY 1`,
  );
  const holding: string[] = [];
  for (const { relname } of tables) {
    const n = await scalar(`SELECT count(*) AS n FROM ${escapeIdentifier(relname)} WHERE tenant_id = $1`, [tenantId]);
    if (n > 0) holding.push(relname);
  }
  return holding;
}

const globalRowsOf = async (spaceId: string): Promise<number> =>
  (await scalar("SELECT count(*) AS n FROM tenant_memberships WHERE tenant_id = $1", [spaceId])) +
  (await scalar("SELECT count(*) AS n FROM space_invitations WHERE tenant_id = $1", [spaceId])) +
  (await scalar("SELECT count(*) AS n FROM space_calendar_feeds WHERE tenant_id = $1", [spaceId])) +
  (await scalar("SELECT count(*) AS n FROM space_event_bindings WHERE tenant_id = $1", [spaceId]));

/** A member's Event binding in the space, as the attach operation records it. */
const giveEventBinding = (spaceId: string, member: Member): Promise<string> =>
  runAsSystem("test", () =>
    withTransaction(pool, async (client) => {
      const eventId = randomUUID();
      await insertActiveSpaceEventBinding(client, {
        spaceId,
        eventId,
        userId: member.userId,
        role: "sourceOfTruth",
        calendarItemId: randomUUID(),
        writable: true,
        privateDetails: false,
        merged: false,
      });
      return eventId;
    }),
  );

/** The member's calendar feed link of the space, as the link route makes it. */
const giveFeedLink = (spaceId: string, member: Member): Promise<Date> =>
  runAsSystem("test", () =>
    withTransaction(pool, (client) =>
      replaceMemberCalendarFeed(client, spaceId, member.userId, `hash-${randomUUID()}`),
    ),
  );

/** An item written in the space through the choke point, in a database made for it. */
async function createSpaceItem(spaceId: string): Promise<void> {
  await runInTenant(spaceId, () =>
    withTransaction(pool, async (client) => {
      const database = await createDatabase(client, { name: "Notes" });
      await createItemWithClient(client, { databaseId: database.id, properties: {} });
    }),
  );
}

/** Records an invitation as the owner's route does and waits for the notification an address with an account gets. */
async function invite(spaceId: string, owner: Member, email: string): Promise<string> {
  await asSystem(() =>
    inviteToSpace(pool, {
      spaceId,
      inviterUserId: owner.userId,
      email,
      role: "editor",
      appBaseUrl: "https://alldots.example.test",
      mailer: null,
    }),
  );
  const { rows } = await adminPool.query<{ id: string }>(
    `SELECT id FROM space_invitations
      WHERE tenant_id = $1 AND email = $2 AND accepted_at IS NULL AND declined_at IS NULL AND revoked_at IS NULL`,
    [spaceId, email],
  );
  const invitationId = rows[0]?.id;
  if (invitationId === undefined) throw new Error("the invitation was not recorded");
  if ((await scalar("SELECT count(*) AS n FROM users WHERE email = $1", [email])) > 0) {
    await expect
      .poll(
        () => scalar("SELECT count(*) AS n FROM notifications WHERE source_id = $1", [invitationId]),
        BACKGROUND_WAIT,
      )
      .toBe(1);
  }
  return invitationId;
}

const accept = async (invitationId: string, member: Member): Promise<void> => {
  await asSystem(() => acceptSpaceInvitation(pool, invitationId, member.userId));
};

const isAccepted = async (invitationId: string): Promise<boolean> =>
  (await scalar("SELECT count(*) AS n FROM space_invitations WHERE id = $1 AND accepted_at IS NOT NULL", [
    invitationId,
  ])) === 1;

/** The ids of the spaces the user owns, in any status. */
async function ownedSpaceIds(owner: Member): Promise<string[]> {
  const { rows } = await adminPool.query<{ id: string }>(
    `SELECT t.id FROM tenant_memberships m JOIN tenants t ON t.id = m.tenant_id
      WHERE m.user_id = $1 AND t.kind = 'space' AND m.role = 'owner' AND m.state = 'active'`,
    [owner.userId],
  );
  return rows.map((row) => row.id);
}

/** Runs `during` with the pid of a backend whose open transaction holds the lock that `sql` takes. */
async function whileHolding(
  sql: string,
  params: readonly unknown[],
  during: (holderPid: number) => Promise<void>,
): Promise<void> {
  const holder = await adminPool.connect();
  try {
    await holder.query("BEGIN");
    await holder.query(sql, [...params]);
    await during(await backendPid(holder));
  } finally {
    await holder.query("ROLLBACK");
    holder.release();
  }
}

const HOLD_SPACE = "SELECT 1 FROM tenants WHERE id = $1 FOR NO KEY UPDATE";

/** The steps of `createSeededSpace` a test stops it in, by the table whose writes it then waits for. */
const CREATION_STEPS = {
  profile: "LOCK TABLE space_profiles IN EXCLUSIVE MODE",
  seed: "LOCK TABLE databases IN EXCLUSIVE MODE",
};

/** Runs `createSeededSpace`, stops it in `step` while `during` runs, and returns how the creation ended. */
async function whileCreating(
  owner: Member,
  step: keyof typeof CREATION_STEPS,
  during: (creationPid: number) => Promise<void>,
): Promise<PromiseSettledResult<string>> {
  let creation: Promise<PromiseSettledResult<string>[]> | undefined;
  try {
    await whileHolding(CREATION_STEPS[step], [], async (holderPid) => {
      creation = Promise.allSettled([newSpace(owner, "Family")]);
      await during(await waitForBackendBlockedBy(adminPool, holderPid));
    });
  } finally {
    await creation;
  }
  const [result] = (await creation) ?? [];
  if (result === undefined) throw new Error("the creation did not start");
  return result;
}

/** A space whose `createSeededSpace` failed in `step`: the statement that waits there is cancelled. */
async function unfinishedSpace(owner: Member, step: keyof typeof CREATION_STEPS): Promise<string> {
  const result = await whileCreating(owner, step, async (creationPid) => {
    await adminPool.query("SELECT pg_cancel_backend($1)", [creationPid]);
    // The holder keeps the lock until the cancelled statement is gone, so it cannot succeed instead.
    await expect
      .poll(
        () =>
          scalar("SELECT count(*) AS n FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'", [
            creationPid,
          ]),
        BACKGROUND_WAIT,
      )
      .toBe(0);
  });
  expect(result.status).toBe("rejected");
  const [spaceId, ...others] = await ownedSpaceIds(owner);
  if (spaceId === undefined || others.length > 0) throw new Error("expected one space left behind");
  expect(await statusOf(spaceId)).toBe("provisioning");
  return spaceId;
}

/** The public tables with a row that contains the text, whoever owns the row, or only the space's tenant tables. */
async function tablesContaining(text: string, spaceId?: string): Promise<string[]> {
  const { rows: tables } = await adminPool.query<{ relname: string }>(
    `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
        AND ($1::uuid IS NULL OR EXISTS (
          SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped))
      ORDER BY 1`,
    [spaceId ?? null],
  );
  const containing: string[] = [];
  for (const { relname } of tables) {
    const inSpace = spaceId === undefined ? "" : " AND tenant_id = $2";
    const n = await scalar(
      `SELECT count(*) AS n FROM ${escapeIdentifier(relname)} t WHERE strpos(t::text, $1) > 0${inSpace}`,
      spaceId === undefined ? [text] : [text, spaceId],
    );
    if (n > 0) containing.push(relname);
  }
  return containing;
}

const spaceItemCount = (spaceId: string): Promise<number> =>
  runInTenant(spaceId, async () => {
    const { rows } = await pool.query<{ n: string }>("SELECT count(*) AS n FROM items");
    return countSchema.parse(rows[0]).n;
  });

describe("deleting spaces and the accounts of their members", () => {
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
    const root = join(tmpdir(), `alldots-test-space-purge-${randomUUID()}`);
    dirs = { files: join(root, "files"), mailAttachments: join(root, "mail") };
  });

  describe("a space being ended", () => {
    it("hides the space from its members at once and the purge leaves nothing of it", async () => {
      const owner = await newMember();
      const editor = await newMember();
      const spaceId = await newSpace(owner, "Family");
      await join_(spaceId, editor);
      await runAsSystem("test", () =>
        inviteToSpace(pool, {
          spaceId,
          inviterUserId: owner.userId,
          email: `${randomUUID()}@example.test`,
          role: "viewer",
          appBaseUrl: "https://alldots.example.test",
          mailer: null,
        }),
      );
      await createSpaceItem(spaceId);
      await giveFeedLink(spaceId, owner);
      await giveFeedLink(spaceId, editor);
      await giveEventBinding(spaceId, editor);

      await endSpace(pool, spaceId);

      for (const member of [owner, editor]) {
        expect(await asSystem(() => getActiveSpaceMembership(pool, spaceId, member.userId))).toBeNull();
        expect(await asSystem(() => listActiveSpaceMemberships(pool, member.userId))).toEqual([]);
      }

      await purge();

      expect(await tablesHolding(spaceId)).toEqual([]);
      expect(await globalRowsOf(spaceId)).toBe(0);
      expect(await statusOf(spaceId)).toBeUndefined();
      expect(await tombstoned(spaceId)).toBe(true);
      for (const member of [owner, editor]) {
        expect(await userExists(member)).toBe(true);
        expect(await statusOf(member.tenantId)).toBe("active");
      }
    });
  });

  describe("account deletion of an owner", () => {
    it("is refused while a space has another active member, by the account and by an admin, and changes nothing", async () => {
      const owner = await newMember();
      const admin = await newMember("admin");
      const other = await newMember();
      const aloneId = await newSpace(owner, "Alone");
      const sharedId = await newSpace(owner, "Shared");
      await join_(sharedId, other);

      const refusal = { status: 409, code: "space_ownership_pending", details: { spaceIds: [sharedId] } };
      await expect(deleteWithPassword(owner)).rejects.toMatchObject(refusal);
      await expect(
        asSystem(() => deleteAccountAsAdmin(pool, { actorUserId: admin.userId, targetUserId: owner.userId })),
      ).rejects.toBeInstanceOf(SpaceOwnershipPendingError);

      expect(await statusOf(owner.tenantId)).toBe("active");
      expect(await statusOf(aloneId)).toBe("active");
      expect(await statusOf(sharedId)).toBe("active");
      expect(await membershipOf(sharedId, other)).toEqual({ role: "editor", state: "active" });
    });

    it("deletes the spaces it owns alone, ignoring members that left, and the purge completes them all", async () => {
      const owner = await newMember();
      const formerMember = await newMember();
      const aloneId = await newSpace(owner, "Alone");
      const withLeaverId = await newSpace(owner, "With a leaver");
      await join_(withLeaverId, formerMember);
      await runAsSystem("test", () =>
        adminPool.query("UPDATE tenant_memberships SET state = 'left' WHERE tenant_id = $1 AND user_id = $2", [
          withLeaverId,
          formerMember.userId,
        ]),
      );
      await createSpaceItem(aloneId);

      await deleteWithPassword(owner);

      expect(await statusOf(owner.tenantId)).toBe("deleting");
      expect(await statusOf(aloneId)).toBe("deleting");
      expect(await statusOf(withLeaverId)).toBe("deleting");

      await purge();

      for (const tenantId of [owner.tenantId, aloneId, withLeaverId]) {
        expect(await statusOf(tenantId)).toBeUndefined();
        expect(await tombstoned(tenantId)).toBe(true);
        expect(await tablesHolding(tenantId)).toEqual([]);
      }
      expect(await globalRowsOf(aloneId)).toBe(0);
      expect(await globalRowsOf(withLeaverId)).toBe(0);
      expect(await userExists(owner)).toBe(false);
      expect(await userExists(formerMember)).toBe(true);
      expect(await scalar("SELECT count(*) AS n FROM tenant_memberships WHERE user_id = $1", [owner.userId])).toBe(0);
    });

    it("deletes nothing while a refusal stands: a wrong password, and the last active admin", async () => {
      const owner = await newMember();
      const adminOwner = await newMember("admin");
      const ownerSpaceId = await newSpace(owner);
      const adminSpaceId = await newSpace(adminOwner);

      await expect(
        asSystem(() =>
          deleteOwnAccount(pool, { userId: owner.userId, tenantId: owner.tenantId, password: "wrong", ip: IP }),
        ),
      ).rejects.toBeInstanceOf(ReauthenticationFailedError);
      await expect(deleteWithPassword(adminOwner)).rejects.toBeInstanceOf(LastAdminError);

      expect(await statusOf(owner.tenantId)).toBe("active");
      expect(await statusOf(ownerSpaceId)).toBe("active");
      expect(await statusOf(adminOwner.tenantId)).toBe("active");
      expect(await statusOf(adminSpaceId)).toBe("active");
    });

    it("is allowed once the other members are gone or the space was handed over", async () => {
      const owner = await newMember();
      const other = await newMember();
      const spaceId = await newSpace(owner);
      await join_(spaceId, other);
      await expect(deleteWithPassword(owner)).rejects.toBeInstanceOf(SpaceOwnershipPendingError);

      await runAsSystem("test", () =>
        transferSpaceOwnership(pool, { spaceId, actorUserId: owner.userId, newOwnerUserId: other.userId }),
      );
      await deleteWithPassword(owner);

      expect(await statusOf(owner.tenantId)).toBe("deleting");
      expect(await statusOf(spaceId)).toBe("active");
      expect(await membershipOf(spaceId, owner)).toEqual({ role: "editor", state: "removed" });
      expect(await membershipOf(spaceId, other)).toEqual({ role: "owner", state: "active" });
    });
  });

  describe("account deletion of an owner whose space is still provisioning", () => {
    const byUser = (owner: Member): Promise<unknown> => deleteWithPassword(owner);
    const byAdmin = async (owner: Member): Promise<unknown> => {
      const admin = await newMember("admin");
      return asSystem(() => deleteAccountAsAdmin(pool, { actorUserId: admin.userId, targetUserId: owner.userId }));
    };

    it.each([
      ["with its profile, by the user", "seed", byUser],
      ["with its profile, by an admin", "seed", byAdmin],
      ["without a profile, by the user", "profile", byUser],
      ["without a profile, by an admin", "profile", byAdmin],
    ] as const)("deletes a space a failed creation left %s", async (_label, step, deleteAccount) => {
      const owner = await newMember();
      const spaceId = await unfinishedSpace(owner, step);
      expect(await scalar("SELECT count(*) AS n FROM space_profiles WHERE tenant_id = $1", [spaceId])).toBe(
        step === "seed" ? 1 : 0,
      );

      await deleteAccount(owner);

      expect(await statusOf(spaceId)).toBe("deleting");
      expect(await statusOf(owner.tenantId)).toBe("deleting");

      await purge();

      expect(await userExists(owner)).toBe(false);
      expect(await scalar("SELECT count(*) AS n FROM tenant_memberships WHERE user_id = $1", [owner.userId])).toBe(0);
      for (const tenantId of [spaceId, owner.tenantId]) {
        expect(await statusOf(tenantId)).toBeUndefined();
        expect(await tombstoned(tenantId)).toBe(true);
      }
    });

    it.each([
      // The seed's transaction holds the space's row, so the deletion of the space waits for it.
      ["seeds the space", "seed", true],
      ["is about to write the profile", "profile", false],
    ] as const)("fails a creation that %s when the account is deleted", async (_label, step, deletionWaits) => {
      const owner = await newMember();
      let deletion: Promise<void> | undefined;

      let creation: PromiseSettledResult<string>;
      try {
        creation = await whileCreating(owner, step, async (creationPid) => {
          deletion = deleteWithPassword(owner);
          if (deletionWaits) await waitForBackendBlockedBy(adminPool, creationPid);
          else await deletion;
        });
      } finally {
        await Promise.allSettled([deletion]);
      }
      await deletion;

      expect(creation.status).toBe("rejected");
      const [spaceId, ...others] = await ownedSpaceIds(owner);
      expect(others).toEqual([]);
      if (spaceId === undefined) throw new Error("expected the row of the space");
      expect(await statusOf(spaceId)).toBe("deleting");
      expect(await statusOf(owner.tenantId)).toBe("deleting");

      const seeded = await runSeed(pool);

      expect(seeded.map((result) => result.tenantId)).not.toContain(spaceId);
      expect(await statusOf(spaceId)).toBe("deleting");
      await purge();
      expect(await statusOf(spaceId)).toBeUndefined();
      expect(await userExists(owner)).toBe(false);
    });
  });

  describe("a membership that begins while the account ends", () => {
    /** The invitation of `member` to `spaceId`, where they have no row, or left or were removed before. */
    async function inviteWithHistory(
      spaceId: string,
      owner: Member,
      member: Member,
      history: "none" | "left" | "removed",
    ): Promise<string> {
      if (history !== "none") await join_(spaceId, member);
      if (history === "left") await asSystem(() => leaveSpace(pool, spaceId, member.userId));
      if (history === "removed") {
        await asSystem(() =>
          removeSpaceMember(pool, { spaceId, actorUserId: owner.userId, memberUserId: member.userId }),
        );
      }
      return invite(spaceId, owner, member.email);
    }

    /**
     * The deletion of the account of `member`, an active member of `heldSpaceId`, stops at that space's row with the
     * user row locked. `overlapping` starts then and has to wait for the deletion; its outcome is returned.
     */
    async function duringDeletion<T>(
      member: Member,
      heldSpaceId: string,
      overlapping: () => Promise<T>,
    ): Promise<PromiseSettledResult<T>> {
      let deletion: Promise<void> | undefined;
      let overlapped: Promise<PromiseSettledResult<T>[]> | undefined;
      try {
        await whileHolding(HOLD_SPACE, [heldSpaceId], async (holderPid) => {
          deletion = deleteWithPassword(member);
          const deletionPid = await waitForBackendBlockedBy(adminPool, holderPid);
          overlapped = Promise.allSettled([overlapping()]);
          await waitForBackendBlockedBy(adminPool, deletionPid);
        });
      } finally {
        await Promise.allSettled([deletion, overlapped]);
      }
      await deletion;
      const [result] = (await overlapped) ?? [];
      if (result === undefined) throw new Error("the overlapping action did not start");
      return result;
    }

    /** The accept stops at the invitation row, its other locks taken; the deletion starts then and waits for it. */
    async function deleteDuringAccept(invitationId: string, member: Member): Promise<void> {
      let accepting: Promise<void> | undefined;
      let deletion: Promise<void> | undefined;
      try {
        await whileHolding(
          "SELECT 1 FROM space_invitations WHERE id = $1 FOR UPDATE",
          [invitationId],
          async (holderPid) => {
            accepting = accept(invitationId, member);
            const acceptPid = await waitForBackendBlockedBy(adminPool, holderPid);
            deletion = deleteWithPassword(member);
            await waitForBackendBlockedBy(adminPool, acceptPid);
          },
        );
      } finally {
        await Promise.allSettled([accepting, deletion]);
      }
      await accepting;
      await deletion;
    }

    it.each(["none", "left", "removed"] as const)(
      "refuses an accept that waited for the deletion (earlier membership: %s)",
      async (history) => {
        const owner = await newMember();
        const member = await newMember();
        const joinedId = await newSpace(owner, "Joined");
        const invitedId = await newSpace(owner, "Invited");
        await join_(joinedId, member);
        const invitationId = await inviteWithHistory(invitedId, owner, member, history);

        const result = await duringDeletion(member, joinedId, () => accept(invitationId, member));

        expect(result).toMatchObject({ status: "rejected", reason: { status: 401 } });
        expect(await statusOf(member.tenantId)).toBe("deleting");
        expect((await membershipOf(invitedId, member))?.state).toBe(history === "none" ? undefined : history);
        expect(await isAccepted(invitationId)).toBe(false);
        await purge();
        expect(await userExists(member)).toBe(false);
      },
    );

    it("ends the membership of an accept that took its locks first", async () => {
      const owner = await newMember();
      const member = await newMember();
      const spaceId = await newSpace(owner);
      const invitationId = await invite(spaceId, owner, member.email);

      await deleteDuringAccept(invitationId, member);

      expect(await isAccepted(invitationId)).toBe(true);
      expect(await membershipOf(spaceId, member)).toEqual({ role: "editor", state: "removed" });
      await purge();
      expect(await userExists(member)).toBe(false);
    });

    it.each(["the accept", "the deletion"])(
      "finishes both for a user who already is an active member when %s locks first",
      async (first) => {
        const owner = await newMember();
        const member = await newMember();
        // The deletion locks the spaces by id. It stops at the first one, so an accept that held the second one while
        // it waits for the deletion would deadlock with it.
        const [heldId, spaceId] = [await newSpace(owner, "One"), await newSpace(owner, "Two")].sort();
        if (heldId === undefined || spaceId === undefined) throw new Error("expected two spaces");
        const invitationId = await invite(spaceId, owner, member.email);
        await join_(heldId, member);
        await join_(spaceId, member);

        if (first === "the accept") {
          await deleteDuringAccept(invitationId, member);
        } else {
          const result = await duringDeletion(member, heldId, () => accept(invitationId, member));
          expect(result).toMatchObject({ status: "rejected", reason: { status: 401 } });
        }

        expect(await isAccepted(invitationId)).toBe(first === "the accept");
        expect(await membershipOf(spaceId, member)).toEqual({ role: "editor", state: "removed" });
        expect(await statusOf(member.tenantId)).toBe("deleting");
      },
    );

    it.each(["suspended", "deleting"])("refuses an accept of a %s account", async (status) => {
      const owner = await newMember();
      const member = await newMember();
      const admin = await newMember("admin");
      const spaceId = await newSpace(owner);
      const invitationId = await invite(spaceId, owner, member.email);
      if (status === "deleting") await deleteWithPassword(member);
      else {
        await asSystem(() =>
          withTransaction(pool, (client) =>
            suspendAccount(client, { actorUserId: admin.userId, targetUserId: member.userId }),
          ),
        );
      }
      expect(await statusOf(member.tenantId)).toBe(status);

      await expect(accept(invitationId, member)).rejects.toBeInstanceOf(UnauthorizedError);

      expect(await isAccepted(invitationId)).toBe(false);
      expect(await membershipOf(spaceId, member)).toBeUndefined();
    });
  });

  describe("invitations to the address of a purged account", () => {
    it.each([
      ["accepted", accept],
      [
        "declined",
        (invitationId: string, member: Member) =>
          asSystem(() => declineSpaceInvitation(pool, invitationId, member.userId)),
      ],
      ["never answered", async () => {}],
    ] as const)("leaves the address nowhere after an invitation it %s", async (_label, answer) => {
      const owner = await newMember();
      const member = await newMember();
      const spaceId = await newSpace(owner);
      await answer(await invite(spaceId, owner, member.email), member);
      expect(await tablesContaining(member.email)).toContain("space_invitations");

      await deleteWithPassword(member);
      await purge();

      expect(await userExists(member)).toBe(false);
      expect(await tombstoned(member.tenantId)).toBe(true);
      expect(await tablesContaining(member.email)).toEqual([]);
      expect(await asSystem(() => listPendingSpaceInvitations(pool, spaceId, owner.userId))).toEqual([]);
    });

    it("keeps the invitations of other addresses, with those the user sent named after the space's owner", async () => {
      const owner = await newMember();
      const member = await newMember();
      const spaceId = await newSpace(owner);
      const handOver = (from: Member, to: Member): Promise<void> =>
        asSystem(() => transferSpaceOwnership(pool, { spaceId, actorUserId: from.userId, newOwnerUserId: to.userId }));
      const invitationRow = async (id: string): Promise<Record<string, unknown> | undefined> =>
        (await adminPool.query<Record<string, unknown>>("SELECT * FROM space_invitations WHERE id = $1", [id])).rows[0];
      await accept(await invite(spaceId, owner, member.email), member);
      const byOwner = await invite(spaceId, owner, `${randomUUID()}@example.test`);
      await handOver(owner, member);
      const byMember = await invite(spaceId, member, `${randomUUID()}@example.test`);
      await handOver(member, owner);
      const ownerRow = await invitationRow(byOwner);
      const memberRow = await invitationRow(byMember);
      expect(memberRow).toMatchObject({ invited_by: member.userId });

      await deleteWithPassword(member);
      await purge();

      expect(await userExists(member)).toBe(false);
      expect(await invitationRow(byOwner)).toEqual(ownerRow);
      expect(await invitationRow(byMember)).toEqual({ ...memberRow, invited_by: owner.userId });
    });
  });

  describe("account deletion of a member", () => {
    it("ends the memberships, keeps what the member wrote and lets the purge complete", async () => {
      const owner = await newMember();
      const member = await newMember();
      const spaceId = await newSpace(owner, "Family");
      const otherSpaceId = await newSpace(owner, "Other");
      await join_(spaceId, member);
      await join_(otherSpaceId, member, "viewer");
      await createSpaceItem(spaceId);
      const itemsBefore = await spaceItemCount(spaceId);
      await giveFeedLink(spaceId, member);
      await giveFeedLink(otherSpaceId, member);
      await giveFeedLink(spaceId, owner);
      const boundEventId = await giveEventBinding(spaceId, member);

      // What the member left behind in the space.
      await runInTenant(spaceId, async () => {
        const session = await createSession(adminPool, {
          userId: member.userId,
          tokenHash: `hash-${randomUUID()}`,
          platform: "web",
          expiresAt: new Date(Date.now() + 86_400_000),
        });
        const subscription = await registerPushSubscription(adminPool, {
          userId: member.userId,
          sessionId: session.id,
          channel: "web_push",
          platform: "web",
          endpoint: `https://push.example/${randomUUID()}`,
          p256dh: "key",
          authSecret: "secret",
        });
        await withTransaction(pool, async (client) => {
          const run = await createAgentRun(client, { triggeredBy: "user", task: "Summarise", userId: member.userId });
          const notificationId = await writeNotification(client, {
            userId: member.userId,
            kind: NOTIFICATION_KINDS[0],
            linkHref: null,
            sourceTable: "agent_runs",
            sourceId: run.id,
            transitionInstance: randomUUID(),
          });
          await claimPushDeliveryTargets(client, notificationId, [subscription.id]);
          // A decision by the member: no writer sets `decided_by` outside the approval flow, which needs a tool call.
          await client.query(
            `INSERT INTO approval_requests (agent_run_id, tool_name, risk_class, payload, resource_snapshot, status, decided_by)
             VALUES ($1, 'tool', 'read', '{}', '{}', 'approved', $2)`,
            [run.id, member.userId],
          );
          // A failed transcription the member started leaves them a problem with its notification.
          await raiseProblem(client, {
            userId: member.userId,
            category: "transcription",
            kind: "transcriptionFailed",
            severity: "warning",
            sourceTable: "agent_runs",
            sourceId: run.id,
            dedupeKey: `transcription:${run.id}`,
            occurrenceKey: run.id,
          });
          await patchNotificationPreferences(client, member.userId, { reminders: false });
          await patchAppPreferences(client, member.userId, { colorScheme: "dark" });
        });
      });
      await runAsSystem("test", () =>
        inviteToSpace(pool, {
          spaceId,
          inviterUserId: owner.userId,
          email: `${randomUUID()}@example.test`,
          role: "viewer",
          appBaseUrl: "https://alldots.example.test",
          mailer: null,
        }),
      );
      await runAsSystem("test", () =>
        transferSpaceOwnership(pool, { spaceId, actorUserId: owner.userId, newOwnerUserId: member.userId }),
      );
      await runAsSystem("test", () =>
        transferSpaceOwnership(pool, { spaceId, actorUserId: member.userId, newOwnerUserId: owner.userId }),
      );

      await deleteWithPassword(member);

      expect(await statusOf(member.tenantId)).toBe("deleting");
      expect(await membershipOf(spaceId, member)).toEqual({ role: "editor", state: "removed" });
      expect(await membershipOf(otherSpaceId, member)).toEqual({ role: "viewer", state: "removed" });
      const problemsOfMember = "SELECT count(*) AS n FROM semp_problems WHERE tenant_id = $1 AND user_id = $2";
      expect(await scalar(problemsOfMember, [spaceId, member.userId])).toBe(1);
      expect(await statusOf(spaceId)).toBe("active");
      expect(await scalar("SELECT count(*) AS n FROM space_calendar_feeds WHERE user_id = $1", [member.userId])).toBe(
        0,
      );

      await purge();

      expect(await statusOf(member.tenantId)).toBeUndefined();
      expect(await tombstoned(member.tenantId)).toBe(true);
      expect(await userExists(member)).toBe(false);
      expect(await scalar("SELECT count(*) AS n FROM tenant_memberships WHERE user_id = $1", [member.userId])).toBe(0);
      expect(await scalar(problemsOfMember, [spaceId, member.userId])).toBe(0);
      expect(await statusOf(spaceId)).toBe("active");
      expect(await spaceItemCount(spaceId)).toBe(itemsBefore);
      expect(await membershipOf(spaceId, owner)).toEqual({ role: "owner", state: "active" });
      expect(await scalar("SELECT count(*) AS n FROM space_calendar_feeds WHERE tenant_id = $1", [spaceId])).toBe(1);
      expect(
        await scalar(
          "SELECT count(*) AS n FROM space_event_bindings WHERE tenant_id = $1 AND event_id = $2 AND user_id IS NULL AND state = 'ended' AND ended_at IS NOT NULL",
          [spaceId, boundEventId],
        ),
      ).toBe(1);
      await runInTenant(spaceId, async () => {
        for (const table of ["notifications", "push_deliveries", "notification_preferences", "app_preferences"]) {
          const { rows } = await pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${escapeIdentifier(table)}`);
          expect([table, countSchema.parse(rows[0]).n]).toEqual([table, 0]);
        }
        const { rows } = await pool.query<{ actor_user_id: string }>("SELECT actor_user_id FROM agent_runs");
        expect(rows.map((row) => row.actor_user_id)).toEqual([owner.userId]);
        const approvals = await pool.query<{ status: string; decided_by: string | null }>(
          "SELECT status, decided_by FROM approval_requests",
        );
        expect(approvals.rows).toEqual([{ status: "approved", decided_by: null }]);
      });
    });

    it("clears the attribution and assignments of the purged member and keeps the content", async () => {
      const owner = await newMember();
      const member = await newMember();
      const spaceId = await newSpace(owner, "Family");
      await join_(spaceId, member);
      const asMember = <T>(fn: () => Promise<T>): Promise<T> =>
        runInSpace(spaceId, { userId: member.userId, role: "editor" }, fn);
      const asOwner = <T>(fn: () => Promise<T>): Promise<T> =>
        runInSpace(spaceId, { userId: owner.userId, role: "owner" }, fn);
      const tasks = await runInTenant(spaceId, () =>
        withTransaction(pool, (client) => getDatabaseByModuleId(client, TASKS_MODULE_ID)),
      );
      const databaseId = tasks!.id;
      const create = (assignees: string[]) =>
        withTransaction(pool, (client) =>
          createItemWithClient(client, { databaseId, properties: { name: "Task", assignees } }),
        );
      const memberTask = await asMember(() => create([member.userId, owner.userId]));
      const ownerTask = await asOwner(() => create([member.userId]));
      const untouched = await asOwner(() => create([owner.userId]));
      await asMember(() =>
        withTransaction(pool, async (client) => {
          await updateItemWithClient(client, { databaseId, itemId: ownerTask.id, propertiesPatch: { name: "Edited" } });
          const doc = await getOrCreateDoc(client, memberTask.id, "page");
          await mutateDocWithClient(client, doc.id, "user", (ydoc) => ydoc.getText("probe").insert(0, "text"));
        }),
      );
      const itemsBefore = await spaceItemCount(spaceId);
      const rowOf = async (itemId: string) =>
        (
          await adminPool.query<{ created_by: string | null; last_edited_by: string | null; assignees: unknown }>(
            "SELECT created_by, last_edited_by, properties -> 'assignees' AS assignees FROM items WHERE id = $1",
            [itemId],
          )
        ).rows[0];
      expect(await rowOf(memberTask.id)).toMatchObject({ created_by: member.userId, last_edited_by: member.userId });
      expect(await rowOf(ownerTask.id)).toMatchObject({ created_by: owner.userId, last_edited_by: member.userId });

      await deleteWithPassword(member);
      await purge();

      expect(await userExists(member)).toBe(false);
      expect(await spaceItemCount(spaceId)).toBe(itemsBefore);
      expect(await rowOf(memberTask.id)).toEqual({ created_by: null, last_edited_by: null, assignees: [owner.userId] });
      expect(await rowOf(ownerTask.id)).toEqual({ created_by: owner.userId, last_edited_by: null, assignees: [] });
      expect(await rowOf(untouched.id)).toEqual({
        created_by: owner.userId,
        last_edited_by: owner.userId,
        assignees: [owner.userId],
      });
      const { rows: docs } = await adminPool.query<{ last_edited_by: string; last_edited_by_user: string | null }>(
        "SELECT last_edited_by, last_edited_by_user FROM docs WHERE item_id = $1",
        [memberTask.id],
      );
      expect(docs).toEqual([{ last_edited_by: "user", last_edited_by_user: null }]);
    });

    it("names a purged former owner in no row of the space but what records the work of its agents", async () => {
      const formerOwner = await newMember();
      const owner = await newMember();
      const spaceId = await newSpace(formerOwner, "Family");
      await join_(spaceId, owner);
      const inSpace = <T>(fn: (client: PoolClient) => Promise<T>): Promise<T> =>
        runInTenant(spaceId, () => withTransaction(pool, fn));
      const storageKey = `${spaceId}/exports/ready.zip`;
      const exportIds = await inSpace(async (client) => {
        const ready = await requestTenantExport(client, formerOwner.userId);
        await markTenantExportRunning(client, ready.export.id);
        await markTenantExportReady(client, ready.export.id, { storageKey, byteSize: 1 });
        const pending = await requestTenantExport(client, formerOwner.userId);
        return { ready: ready.export.id, pending: pending.export.id };
      });
      await inSpace(async (client) => {
        for (const member of [formerOwner, owner]) {
          await runIdempotent(
            client,
            {
              tenantScope: currentTenantScope(),
              userId: member.userId,
              key: "key",
              route: "POST /x",
              requestHash: "h",
            },
            () => Promise.resolve({ status: 201, body: {} }),
          );
          await publishWithChangeLog(client, "probe", "{}", { recipientUserId: member.userId });
          const servers = await getDatabaseByModuleId(client, MCP_SERVERS_MODULE_ID);
          const server = await createItemWithClient(client, { databaseId: servers!.id, properties: { name: "Tools" } });
          await storeCredential(client, { itemId: server.id, credentialType: "api_key", plaintext: "secret" });
          await getDecryptedCredential(client, {
            itemId: server.id,
            actorType: "user",
            actorId: member.userId,
            purpose: "test_connection",
          });
        }
        const run = await createAgentRun(client, {
          triggeredBy: "user",
          task: "Summarise",
          userId: formerOwner.userId,
        });
        const request = await createPendingApprovalRequest(client, {
          agentRunId: run.id,
          toolName: "tool",
          riskClass: "unclassified",
          payload: {
            operationName: "item.delete",
            canonicalInput: {},
            actor: { runId: run.id, agentProjectItemId: randomUUID(), userId: formerOwner.userId },
            resourceSnapshot: { kind: "test", resourceId: "test", sha256: null },
          },
          resourceSnapshot: { kind: "test", resourceId: "test", sha256: null },
        });
        await decideApprovalRequest(client, request.id, "rejected", formerOwner.userId);
        await insertAgentRunEvent(client, run.id, "tool_result", { output: { createdBy: formerOwner.userId } });
      });
      await asSystem(() =>
        transferSpaceOwnership(pool, { spaceId, actorUserId: formerOwner.userId, newOwnerUserId: owner.userId }),
      );
      expect(await tablesContaining(formerOwner.userId, spaceId)).toEqual(
        expect.arrayContaining(["credential_access_log", "idempotent_responses", "sync_changes", "tenant_exports"]),
      );

      await deleteWithPassword(formerOwner);
      await purge();

      expect(await userExists(formerOwner)).toBe(false);
      // Kept: the actor in the payload of a decided approval request, and an item a tool returned to a run as it was then.
      expect(await tablesContaining(formerOwner.userId, spaceId)).toEqual(["agent_run_events", "approval_requests"]);
      // Both rows stay for the sweep, which finds the files by them, and nobody is shown them.
      const { rows: exports } = await adminPool.query<Record<string, unknown>>(
        `SELECT id, status, requested_by, storage_key, expires_at <= now() AS expired
           FROM tenant_exports WHERE tenant_id = $1 ORDER BY status`,
        [spaceId],
      );
      expect(exports).toEqual([
        { id: exportIds.pending, status: "failed", requested_by: owner.userId, storage_key: null, expired: true },
        { id: exportIds.ready, status: "ready", requested_by: owner.userId, storage_key: storageKey, expired: true },
      ]);
      expect(await inSpace((client) => listTenantExports(client, owner.userId))).toEqual([]);
      const countOf = (table: string, column: string): Promise<number> =>
        scalar(
          `SELECT count(*) AS n FROM ${escapeIdentifier(table)}
            WHERE tenant_id = $1 AND ${escapeIdentifier(column)}::text = $2`,
          [spaceId, owner.userId],
        );
      expect(await countOf("idempotent_responses", "user_id")).toBe(1);
      expect(await countOf("sync_changes", "user_id")).toBe(1);
      expect(await countOf("credential_access_log", "actor_id")).toBe(1);
      expect(
        await scalar("SELECT count(*) AS n FROM credential_access_log WHERE tenant_id = $1 AND actor_id IS NULL", [
          spaceId,
        ]),
      ).toBe(1);
    });

    it("keeps a project's instructions and settled finding and names neither purged person in them", async () => {
      const formerOwner = await newMember();
      const editor = await newMember();
      const owner = await newMember();
      const spaceId = await newSpace(formerOwner, "Family");
      await join_(spaceId, editor);
      await join_(spaceId, owner);
      const inSpace = <T>(fn: (client: PoolClient) => Promise<T>, actorUserId = formerOwner.userId): Promise<T> =>
        runInTenant(spaceId, () => withTransaction(pool, fn), actorUserId);
      const newProjectWithInstructions = async (): Promise<string> =>
        inSpace(async (client) => {
          const projects = await getDatabaseByModuleId(client, PROJECTS_MODULE_ID);
          const project = await createItemWithClient(client, {
            databaseId: projects!.id,
            properties: { name: "Garden" },
          });
          await projectAgentGuidanceStore.upsert(client, {
            projectItemId: project.id,
            ownerUserId: formerOwner.userId,
            markdown: "Water it",
          });
          await createHeartbeat(client, {
            projectItemId: project.id,
            name: "Water",
            rule: { kind: "dailyTime", at: "08:00" },
            actionId: "core.agentRun",
            actionConfig: { task: "Water it" },
            origin: "user",
          });
          return project.id;
        });
      const projectId = await newProjectWithInstructions();
      const at = new Date();
      await inSpace(async (client) => {
        const { finding } = await agentGuidanceDriftFindingsStore.upsertActive(client, {
          projectItemId: projectId,
          fingerprint: "probe",
          payload: {
            kind: "behavior",
            subject: { mcpTool: "search", databaseId: null },
            claim: "The agent keeps calling search",
            evidence: { runIds: ["one", "two", "three"], count: 3 },
            suggestedAllowedLine: "Searching is allowed",
            suggestedNotAllowedLine: "Do not search",
            severity: "warning",
          },
          seenAt: at,
        });
        await agentGuidanceDriftFindingsStore.decide(client, finding.id, {
          status: "dismissed",
          choice: "dismiss",
          userId: editor.userId,
          at,
        });
      });
      const emptiedProjectId = await newProjectWithInstructions();
      await inSpace(async (client) => {
        await projectAgentGuidanceStore.delete(client, emptiedProjectId);
        await projectAgentGuidanceVersionStore.recordClearing(client, emptiedProjectId, editor.userId);
      }, editor.userId);
      await asSystem(() =>
        transferSpaceOwnership(pool, { spaceId, actorUserId: formerOwner.userId, newOwnerUserId: owner.userId }),
      );
      // The transfer renamed the first instructions; these name the former owner until the purge.
      const laterProjectId = await newProjectWithInstructions();
      expect(await tablesContaining(formerOwner.userId, spaceId)).toContain("project_agent_guidance");
      expect(await tablesContaining(editor.userId, spaceId)).toContain("agent_guidance_drift_findings");

      await deleteWithPassword(formerOwner);
      await deleteWithPassword(editor);
      await purge();

      expect(await tablesContaining(formerOwner.userId, spaceId)).toEqual([]);
      expect(await tablesContaining(editor.userId, spaceId)).toEqual([]);
      const { rows: instructions } = await adminPool.query<Record<string, unknown>>(
        `SELECT project_item_id, owner_user_id, markdown FROM project_agent_guidance WHERE tenant_id = $1`,
        [spaceId],
      );
      expect(instructions).toHaveLength(2);
      expect(instructions).toEqual(
        expect.arrayContaining(
          [projectId, laterProjectId].map((id) => ({
            project_item_id: id,
            owner_user_id: owner.userId,
            markdown: "Water it",
          })),
        ),
      );
      const { rows: findings } = await adminPool.query<Record<string, unknown>>(
        `SELECT project_item_id, status, resolution_choice, resolved_by FROM agent_guidance_drift_findings
          WHERE tenant_id = $1`,
        [spaceId],
      );
      expect(findings).toEqual([
        { project_item_id: projectId, status: "dismissed", resolution_choice: "dismiss", resolved_by: null },
      ]);
    });

    it("leaves the file of a dead worker's export to the sweep when its former owner is purged first", async () => {
      const formerOwner = await newMember();
      const owner = await newMember();
      const spaceId = await newSpace(formerOwner, "Family");
      await join_(spaceId, owner);
      const inSpace = <T>(fn: (client: PoolClient) => Promise<T>): Promise<T> =>
        runInTenant(spaceId, () => withTransaction(pool, fn));
      const exportId = await inSpace(async (client) => {
        const { export: running } = await requestTenantExport(client, formerOwner.userId);
        await markTenantExportRunning(client, running.id);
        return running.id;
      });
      const partial = join(dirs.files, spaceId, "exports", `${exportId}.zip`);
      mkdirSync(dirname(partial), { recursive: true });
      writeFileSync(partial, "partial");
      const exportCount = (): Promise<number> =>
        scalar("SELECT count(*) AS n FROM tenant_exports WHERE tenant_id = $1", [spaceId]);

      await asSystem(() =>
        transferSpaceOwnership(pool, { spaceId, actorUserId: formerOwner.userId, newOwnerUserId: owner.userId }),
      );
      await deleteWithPassword(formerOwner);
      await purge();

      expect(await userExists(formerOwner)).toBe(false);
      expect(existsSync(partial)).toBe(true);
      expect(await exportCount()).toBe(1);
      expect(await inSpace((client) => listTenantExports(client, owner.userId))).toEqual([]);

      await handleTenantExportExpirySweepTask(pool, new LocalFsBlobStorageWriter(dirs.files));

      expect(existsSync(partial)).toBe(false);
      expect(await exportCount()).toBe(0);
    });

    it("purges the space being deleted before the personal tenant of its member", async () => {
      const owner = await newMember();
      const member = await newMember();
      const spaceId = await newSpace(owner, "Family");
      await join_(spaceId, member);
      await endSpace(pool, spaceId);

      await deleteWithPassword(member);
      expect(await membershipOf(spaceId, member)).toEqual({ role: "editor", state: "active" });
      await purge();

      expect(await statusOf(spaceId)).toBeUndefined();
      expect(await statusOf(member.tenantId)).toBeUndefined();
      expect(await userExists(member)).toBe(false);
      expect(await userExists(owner)).toBe(true);
    });
  });

  describe("the assignments a purged member made", () => {
    const FRIDAY_NOON = new Date("2026-10-16T12:00:00+02:00");

    async function tasksDatabaseId(spaceId: string): Promise<string> {
      const tasks = await runInTenant(spaceId, () =>
        withTransaction(pool, (client) => getDatabaseByModuleId(client, TASKS_MODULE_ID)),
      );
      if (!tasks) throw new Error("the space has no Tasks database");
      return tasks.id;
    }

    /** A task `assigner` creates for `assignees`, as a member's request does; the hook writes the notifications. */
    async function assign(spaceId: string, assigner: Member, assignees: readonly Member[]): Promise<string> {
      const databaseId = await tasksDatabaseId(spaceId);
      const role = (await membershipOf(spaceId, assigner))?.role === "owner" ? "owner" : "editor";
      const task = await runInSpace(spaceId, { userId: assigner.userId, role }, () =>
        withTransaction(pool, (client) =>
          createItemWithClient(client, {
            databaseId,
            properties: { name: "Task", assignees: assignees.map(({ userId }) => userId) },
          }),
        ),
      );
      return task.id;
    }

    async function notificationIdsOf(taskId: string, recipient?: Member): Promise<string[]> {
      const { rows } = await adminPool.query<{ id: string }>(
        "SELECT id FROM notifications WHERE source_id = $1 AND ($2::uuid IS NULL OR user_id = $2) ORDER BY id",
        [taskId, recipient?.userId ?? null],
      );
      return rows.map(({ id }) => id);
    }

    async function theNotificationOf(taskId: string, recipient: Member): Promise<string> {
      const [id, ...others] = await notificationIdsOf(taskId, recipient);
      if (id === undefined || others.length > 0) throw new Error("expected one notification");
      return id;
    }

    async function deliveriesOf(notificationId: string): Promise<number> {
      return scalar("SELECT count(*) AS n FROM push_deliveries WHERE notification_id = $1", [notificationId]);
    }

    const giveDevice = (member: Member): Promise<{ id: string }> =>
      runInTenant(member.tenantId, () =>
        upsertApnsSubscription(pool, {
          userId: member.userId,
          sessionId: null,
          platform: "ios",
          deviceToken: randomUUID(),
          apnsEnvironment: "sandbox",
        }),
      );

    /** Runs the push job of the notification and returns the ids of the notifications it sent. */
    async function pushJob(spaceId: string, notificationId: string): Promise<string[]> {
      const sent: string[] = [];
      const send: PushSenders["sendApns"] = (_target, payload) => {
        sent.push(payload.notificationId);
        return Promise.resolve({ outcome: "delivered" });
      };
      await runInTenant(spaceId, () =>
        handleNotificationFanoutTask(
          pool,
          { notificationId },
          { sendApns: send, sendWebPush: () => Promise.reject(new Error("no web device")), now: () => FRIDAY_NOON },
        ),
      );
      return sent;
    }

    it("leave the name, the address and the id in no notification, and the tasks keep their other assignees", async () => {
      const displayName = `Name ${randomUUID()}`;
      const owner = await newMember();
      const other = await newMember();
      const named = await newMember("member", displayName);
      const unnamed = await newMember();
      const spaceId = await newSpace(owner, "Family");
      for (const member of [other, named, unnamed]) await join_(spaceId, member);
      const taskIds: string[] = [];
      for (const assigner of [named, unnamed]) {
        const unread = await assign(spaceId, assigner, [assigner, owner, other]);
        const read = await assign(spaceId, assigner, [assigner, owner, other]);
        const resolved = await assign(spaceId, assigner, [assigner, owner, other]);
        taskIds.push(unread, read, resolved);
        await runInTenant(spaceId, () =>
          withTransaction(pool, async (client) => {
            for (const recipient of [owner, other]) {
              await visitNotification(client, recipient.userId, await theNotificationOf(read, recipient));
            }
            await resolveNotificationsBySource(client, { sourceTable: "items", sourceId: resolved });
          }),
        );
      }
      const statesSql = `SELECT count(DISTINCT (read_at IS NULL, resolved_at IS NULL)) AS n FROM notifications
         WHERE tenant_id = $1 AND kind = 'task_assigned'`;
      expect(await scalar(statesSql, [spaceId])).toBe(3);
      for (const text of [displayName, unnamed.email, named.userId, unnamed.userId]) {
        expect(await tablesContaining(text, spaceId)).toContain("notifications");
      }

      await deleteWithPassword(named);
      await deleteWithPassword(unnamed);
      await purge();

      for (const member of [named, unnamed]) {
        expect(await userExists(member)).toBe(false);
        expect(await tablesContaining(member.email, spaceId)).toEqual([]);
        expect(await tablesContaining(member.userId, spaceId)).toEqual([]);
      }
      expect(await tablesContaining(displayName, spaceId)).toEqual([]);
      const { rows: tasks } = await adminPool.query<{ assignees: unknown }>(
        "SELECT properties -> 'assignees' AS assignees FROM items WHERE id = ANY($1::uuid[])",
        [taskIds],
      );
      expect(tasks).toEqual(taskIds.map(() => ({ assignees: [owner.userId, other.userId] })));
    });

    it("go with their push deliveries, and what another member or another kind wrote stays with its own", async () => {
      const owner = await newMember();
      const other = await newMember();
      const member = await newMember();
      const spaceId = await newSpace(owner, "Family");
      for (const joining of [other, member]) await join_(spaceId, joining);
      const device = await giveDevice(other);
      const erased = await theNotificationOf(await assign(spaceId, member, [other]), other);
      const unsent = await theNotificationOf(await assign(spaceId, member, [other]), other);
      const byOwner = await theNotificationOf(await assign(spaceId, owner, [other]), other);
      const otherKind = await runInTenant(spaceId, () =>
        withTransaction(pool, async (client) => {
          const id = await writeNotification(client, {
            userId: other.userId,
            kind: "agent_run_error",
            linkHref: null,
            sourceTable: "agent_runs",
            sourceId: randomUUID(),
            transitionInstance: "1",
            payload: { assignerUserId: member.userId },
          });
          for (const notificationId of [erased, byOwner, id]) {
            await claimPushDeliveryTargets(client, notificationId, [device.id]);
          }
          return id;
        }),
      );
      const info = vi.spyOn(logger, "info");

      await deleteWithPassword(member);
      try {
        await purge();
        const steps = info.mock.calls.filter(([, message]) => message === "tenant_purge_step");
        expect(steps).toContainEqual([
          expect.objectContaining({
            step: "spaceMember",
            counts: expect.objectContaining({
              assignedNotifications: 2,
              assignedPushDeliveries: 1,
              notifications: 0,
              pushDeliveries: 0,
            }),
          }),
          "tenant_purge_step",
        ]);
      } finally {
        info.mockRestore();
      }

      expect(await userExists(member)).toBe(false);
      const { rows } = await adminPool.query<{ id: string }>("SELECT id FROM notifications WHERE tenant_id = $1", [
        spaceId,
      ]);
      expect(rows.map(({ id }) => id).sort()).toEqual([byOwner, otherKind].sort());
      expect(await deliveriesOf(erased)).toBe(0);
      expect(await deliveriesOf(byOwner)).toBe(1);
      expect(await deliveriesOf(otherKind)).toBe(1);
      expect(await pushJob(spaceId, unsent)).toEqual([]);
      expect(await deliveriesOf(unsent)).toBe(0);
      expect(await pushJob(spaceId, byOwner)).toEqual([byOwner]);
    });

    it("get no delivery from a push job that overlaps the purge, and its retry sends nothing", async () => {
      const owner = await newMember();
      const member = await newMember();
      const spaceId = await newSpace(owner, "Family");
      await join_(spaceId, member);
      const device = await giveDevice(owner);
      const notificationId = await theNotificationOf(await assign(spaceId, member, [owner]), owner);
      await runInTenant(spaceId, () => claimPushDeliveryTargets(pool, notificationId, [device.id]));
      await giveDevice(owner);
      await deleteWithPassword(member);

      let purging: Promise<void> | undefined;
      let pushing: Promise<PromiseSettledResult<string[]>[]> | undefined;
      try {
        // The purge stops at the delivery, its lock on the notification taken; the job then claims the second device.
        await whileHolding(
          "SELECT 1 FROM push_deliveries WHERE notification_id = $1 FOR UPDATE",
          [notificationId],
          async (holderPid) => {
            purging = purge();
            const purgePid = await waitForBackendBlockedBy(adminPool, holderPid);
            pushing = Promise.allSettled([pushJob(spaceId, notificationId)]);
            await waitForBackendBlockedBy(adminPool, purgePid);
          },
        );
      } finally {
        await Promise.allSettled([purging, pushing]);
      }
      await purging;

      expect(await userExists(member)).toBe(false);
      // The foreign key refuses the claim once the notification is gone.
      expect(await pushing).toMatchObject([{ status: "rejected", reason: { code: "23503" } }]);
      expect(await deliveriesOf(notificationId)).toBe(0);
      expect(await pushJob(spaceId, notificationId)).toEqual([]);
    });

    it("are deleted without a deadlock while their recipient marks all notifications as read", async () => {
      const owner = await newMember();
      const member = await newMember();
      const spaceId = await newSpace(owner, "Family");
      await join_(spaceId, member);
      const notificationIds: string[] = [];
      for (let made = 0; made < 12; made += 1) {
        notificationIds.push(await theNotificationOf(await assign(spaceId, member, [owner]), owner));
      }
      const [lowest, ...others] = notificationIds.sort();
      await deleteWithPassword(member);

      let marking: Promise<PromiseSettledResult<unknown>[]> | undefined;
      let purging: Promise<void> | undefined;
      try {
        await whileHolding("SELECT 1 FROM notifications WHERE id = $1 FOR UPDATE", [lowest], async (holderPid) => {
          marking = Promise.allSettled([markAllNotificationsReadAcrossTenants(pool, owner.userId)]);
          const markingPid = await waitForBackendBlockedBy(adminPool, holderPid);
          // It waits for the lowest id and holds no higher one that the purge could wait for.
          const { rows: free } = await adminPool.query<{ id: string }>(
            "SELECT id FROM notifications WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE SKIP LOCKED",
            [others],
          );
          expect(free.map(({ id }) => id)).toEqual(others);
          purging = purge();
          await waitForBackendBlockedBy(adminPool, markingPid);
        });
      } finally {
        await Promise.allSettled([marking, purging]);
      }
      await purging;

      expect(await marking).toMatchObject([{ status: "fulfilled" }]);
      expect(await userExists(member)).toBe(false);
      expect(
        await scalar("SELECT count(*) AS n FROM notifications WHERE id = ANY($1::uuid[])", [notificationIds]),
      ).toBe(0);
    });
  });

  describe("the notifications that name a purged account", () => {
    interface Notice {
      id: string;
      kind: string;
      transition_instance: string;
      payload: unknown;
    }

    const noticesOf = async (member: Member): Promise<Notice[]> =>
      (
        await adminPool.query<Notice>(
          "SELECT id, kind, transition_instance, payload FROM notifications WHERE user_id = $1 ORDER BY id",
          [member.userId],
        )
      ).rows;

    const invitationNoticeOf = (member: Member, inviter: Member): Promise<Notice[]> =>
      noticesOf(member).then((notices) =>
        notices.filter(
          (notice) => z.object({ inviterUserId: z.literal(inviter.userId) }).safeParse(notice.payload).success,
        ),
      );

    /** A notification of the module's sources in the member's personal tenant, as its writer leaves it. */
    const giveNotice = (
      member: Member,
      kind: "agent_run_error" | "space_invitation" | "project_invitation_accepted",
      transitionInstance: string,
      payload: Record<string, unknown> = {},
    ): Promise<string> =>
      runInTenant(member.tenantId, () =>
        withTransaction(pool, (client) =>
          writeNotification(client, {
            userId: member.userId,
            kind,
            linkHref: null,
            sourceTable: "agent_runs",
            sourceId: randomUUID(),
            transitionInstance,
            payload,
          }),
        ),
      );

    /** A push delivery of the notification to a device of the member. */
    const deliver = (member: Member, notificationId: string): Promise<void> =>
      runInTenant(member.tenantId, async () => {
        const device = await upsertApnsSubscription(pool, {
          userId: member.userId,
          sessionId: null,
          platform: "ios",
          deviceToken: randomUUID(),
          apnsEnvironment: "sandbox",
        });
        await withTransaction(pool, async (client) => {
          await claimPushDeliveryTargets(client, notificationId, [device.id]);
        });
      });

    const deliveriesOf = (notificationId: string): Promise<number> =>
      scalar("SELECT count(*) AS n FROM push_deliveries WHERE notification_id = $1", [notificationId]);

    const acceptanceBy = async (owner: Member, member: Member): Promise<Notice> => {
      const found = (await noticesOf(owner)).find(
        (notice) =>
          notice.kind === "project_invitation_accepted" && notice.transition_instance === `accepted:${member.userId}`,
      );
      if (!found) throw new Error("the acceptance was not told");
      return found;
    };

    it.each([
      ["with a display name, while the project is shared", "Gita", false],
      ["without a display name, while the project is shared", undefined, false],
      ["with a display name, after the sharing ended", "Gita", true],
      ["without a display name, after the sharing ended", undefined, true],
    ] as const)("deletes the acceptance of a member %s", async (_label, displayName, ended) => {
      const owner = await newMember();
      const member = await newMember("member", displayName);
      const namesake = await newMember("member", displayName);
      const spaceId = await newSpace(owner);
      await accept(await invite(spaceId, owner, member.email), member);
      await accept(await invite(spaceId, owner, namesake.email), namesake);
      const named = await acceptanceBy(owner, member);
      const kept = await acceptanceBy(owner, namesake);
      // Another kind that carries the same keys.
      const otherKind = await giveNotice(owner, "agent_run_error", `accepted:${member.userId}`, {
        inviterUserId: member.userId,
      });
      for (const id of [named.id, kept.id, otherKind]) await deliver(owner, id);
      if (ended) {
        await endSpace(pool, spaceId);
        await purge();
        expect(await statusOf(spaceId)).toBeUndefined();
      }

      await deleteWithPassword(member);
      await purge();

      expect(await userExists(member)).toBe(false);
      const left = (await noticesOf(owner)).map((notice) => notice.id);
      expect(left).not.toContain(named.id);
      expect(left).toEqual(expect.arrayContaining([kept.id, otherKind]));
      expect(await deliveriesOf(named.id)).toBe(0);
      expect(await deliveriesOf(kept.id)).toBe(1);
      expect(await deliveriesOf(otherKind)).toBe(1);
    });

    it("deletes an owner's invitations, open and answered, sent by a share and later, and keeps all others", async () => {
      const owner = await newMember("member", "Olga");
      const namesake = await newMember("member", "Olga");
      const shared = await newMember();
      const open = await newMember();
      const declined = await newMember();
      const left = await newMember();

      const world = await createProjectTreeWorld(pool, owner.tenantId);
      const root = await world.newProject({ name: "Garden" });
      const transfer = await asSystem(() =>
        startProjectShare(pool, {
          userId: owner.userId,
          projectId: root,
          invitations: [{ email: shared.email, role: "editor" }],
        }),
      );
      await runTransferStrictly(pool, transfer.id);
      const [spaceId] = await ownedSpaceIds(owner);
      if (spaceId === undefined) throw new Error("the share made no space");
      await invite(spaceId, owner, open.email);
      await asSystem(async () =>
        declineSpaceInvitation(pool, await invite(spaceId, owner, declined.email), declined.userId),
      );
      await accept(await invite(spaceId, owner, left.email), left);
      await asSystem(() => leaveSpace(pool, spaceId, left.userId));
      await invite(await newSpace(namesake), namesake, open.email);

      const invitees = [shared, open, declined, left];
      const named: string[] = [];
      for (const invitee of invitees) {
        const notices = await invitationNoticeOf(invitee, owner);
        expect(notices).toHaveLength(1);
        named.push(...notices.map((notice) => notice.id));
      }
      const [fromShare, unanswered] = named;
      if (fromShare === undefined || unanswered === undefined) throw new Error("notices are missing");
      await deliver(shared, fromShare);
      await runInTenant(open.tenantId, () =>
        withTransaction(pool, (client) => visitNotification(client, open.userId, unanswered)),
      );
      const kept = [
        ...(await invitationNoticeOf(open, namesake)).map((notice) => notice.id),
        await giveNotice(open, "space_invitation", "without the id"),
        await giveNotice(open, "agent_run_error", "another kind", { inviterUserId: owner.userId }),
        await giveNotice(open, "project_invitation_accepted", `accepted:${namesake.userId}`),
      ];
      expect(kept).toHaveLength(4);

      await deleteWithPassword(owner);
      await purge();

      expect(await userExists(owner)).toBe(false);
      expect(await scalar("SELECT count(*) AS n FROM notifications WHERE id = ANY($1::uuid[])", [named])).toBe(0);
      expect(await deliveriesOf(fromShare)).toBe(0);
      const remaining = (await noticesOf(open)).map((notice) => notice.id);
      expect(remaining.sort()).toEqual([...kept].sort());
    });

    it("deletes in the other tenants when one fails, keeps the user and finishes on the next run", async () => {
      const first = await newMember();
      const second = await newMember();
      const member = await newMember();
      // The tenants are visited by id, so the failing one comes before the other.
      const [failing, working] = [first, second].sort((a, b) => a.tenantId.localeCompare(b.tenantId));
      if (!failing || !working) throw new Error("two owners were made");
      for (const owner of [failing, working]) {
        await accept(await invite(await newSpace(owner), owner, member.email), member);
      }
      await deleteWithPassword(member);
      const failure = vi.spyOn(logger, "error");
      await adminPool.query(
        `CREATE FUNCTION refuse_notice_delete() RETURNS trigger LANGUAGE plpgsql AS
           $$ BEGIN RAISE EXCEPTION 'refused'; END $$`,
      );
      try {
        // A trigger's condition takes no parameter, so Postgres quotes the id into the statement.
        const { rows } = await adminPool.query<{ statement: string }>(
          `SELECT format(
             'CREATE TRIGGER refuse_notice_delete BEFORE DELETE ON notifications FOR EACH ROW
                WHEN (OLD.tenant_id = %L) EXECUTE FUNCTION refuse_notice_delete()',
             $1::uuid) AS statement`,
          [failing.tenantId],
        );
        await adminPool.query(z.string().parse(rows[0]?.statement));
        await expect(purge()).rejects.toThrow("tenantPurge");
        expect(failure).toHaveBeenCalledWith(
          expect.objectContaining({ tenantId: failing.tenantId }),
          "Failed to delete notifications that name a purged user",
        );
      } finally {
        failure.mockRestore();
        await adminPool.query("DROP FUNCTION refuse_notice_delete() CASCADE");
      }

      await acceptanceBy(failing, member);
      await expect(acceptanceBy(working, member)).rejects.toThrow("the acceptance was not told");
      expect(await userExists(member)).toBe(true);
      expect(await statusOf(member.tenantId)).toBe("deleting");

      await purge();

      await expect(acceptanceBy(failing, member)).rejects.toThrow("the acceptance was not told");
      expect(await userExists(member)).toBe(false);
      expect(await tombstoned(member.tenantId)).toBe(true);
    });
  });

  describe("replaying deletions", () => {
    const deployFile = (path: string): string =>
      readFileSync(new URL(`../../../../../deploy/docker/${path}`, import.meta.url), "utf8");

    /** The ledger as the backup of the Docker host writes it. */
    async function ledgerOfBackup(): Promise<string[]> {
      const query = /--command=(['"])(SELECT[\s\S]*?)\1/.exec(deployFile("host/alldots-backup"))?.[2];
      if (!query?.includes("tenant_deletions")) throw new Error("the backup script has no ledger query");
      // The backup runs it as the cluster's superuser, which row-level security does not reach.
      const { rows } = await adminPool.query<{ tenant_id: string }>(query);
      return rows.map((row) => row.tenant_id);
    }

    /** Every tombstone, as a ledger written by the script without the exception names them. */
    async function everyTombstone(): Promise<string[]> {
      const { rows } = await adminPool.query<{ tenant_id: string }>(
        "SELECT tenant_id FROM tenant_deletions ORDER BY completed_at, tenant_id",
      );
      return rows.map((row) => row.tenant_id);
    }

    async function newProjectOwner(): Promise<Member & ShareOwner> {
      const member = await newMember();
      return { ...member, world: await createProjectTreeWorld(pool, member.tenantId) };
    }

    /** A project that was shared and has an editor; `owner` owns its space. */
    async function sharedProject() {
      const owner = await newProjectOwner();
      const editor = await newProjectOwner();
      const projectId = await owner.world.newProject({ name: "Garden" });
      const { spaceId } = await shareWithEditor(adminPool, pool, owner, projectId, editor);
      return { owner, editor, projectId, spaceId };
    }

    /** The sharing ends: the project goes home to `owner` and its space is purged. */
    async function endSharing(owner: ShareOwner, projectId: string): Promise<void> {
      const transfer = await endShare(pool, owner, projectId);
      await runTransferStrictly(pool, transfer.id);
      await purge();
    }

    const handOver = (spaceId: string, from: Member, to: Member): Promise<void> =>
      asSystem(() => transferSpaceOwnership(pool, { spaceId, actorUserId: from.userId, newOwnerUserId: to.userId }));

    const projectRows = (projectId: string): Promise<number> =>
      scalar("SELECT count(*) AS n FROM items WHERE id = $1", [projectId]);

    it("leaves the space of a project that went back to its owner out of the ledger", async () => {
      const { owner, projectId, spaceId } = await sharedProject();

      await endSharing(owner, projectId);

      expect(await tombstoned(spaceId)).toBe(true);
      expect(await ledgerOfBackup()).toEqual([]);
    });

    it("keeps an account that owned a shared project alone, and its space, in the ledger", async () => {
      const { owner, editor, spaceId } = await sharedProject();
      await asSystem(() => leaveSpace(pool, spaceId, editor.userId));

      await deleteWithPassword(owner);
      await purge();

      expect(await ledgerOfBackup()).toEqual([spaceId, owner.tenantId]);
    });

    it("keeps an account without a space in the ledger", async () => {
      const member = await newMember();

      await deleteWithPassword(member);
      await purge();

      expect(await ledgerOfBackup()).toEqual([member.tenantId]);
    });

    it("keeps a space whose sharing failed before the project moved in the ledger", async () => {
      const owner = await newProjectOwner();
      const projectId = await owner.world.newProject({ name: "Garden" });
      const transfer = await startShare(pool, owner, projectId);
      await owner.world.run(() => owner.world.cp.softDeleteItem(owner.world.projectsDatabaseId, projectId));
      await runTransfer(pool, transfer.id, STEPS_WITH_WAITING_MOVE);

      await purge();

      expect(await ledgerOfBackup()).toEqual([transfer.spaceTenantId]);
    });

    it("names the space again once the account that got its project back is deleted", async () => {
      const { owner, projectId, spaceId } = await sharedProject();
      await endSharing(owner, projectId);

      await deleteWithPassword(owner);
      await purge();

      expect(await ledgerOfBackup()).toEqual([spaceId, owner.tenantId]);
    });

    it("erases a shared project when an older backup replays the id of its space", async () => {
      const { projectId, spaceId } = await sharedProject();
      expect(await projectRows(projectId)).toBe(1);

      await replayTenantDeletions(pool, [spaceId]);
      await purge();

      expect(await projectRows(projectId)).toBe(0);
    });

    it("names the space and the new owner of a handed over project that was returned and deleted", async () => {
      const { owner, editor, projectId, spaceId } = await sharedProject();
      await handOver(spaceId, owner, editor);
      await endSharing(editor, projectId);

      await deleteWithPassword(editor);
      await purge();

      expect(await ledgerOfBackup()).toEqual([spaceId, editor.tenantId]);
    });

    it("names a returned space again when its project lives in a later space another person owns", async () => {
      const { owner, editor, projectId, spaceId } = await sharedProject();
      await endSharing(owner, projectId);
      const later = await shareWithEditor(adminPool, pool, owner, projectId, editor);
      await handOver(later.spaceId, owner, editor);

      await deleteWithPassword(owner);
      await purge();

      expect(await ledgerOfBackup()).toEqual([spaceId, owner.tenantId]);
      expect(await projectRows(projectId)).toBe(1);
    });

    it("leaves out the space of a handed over project whose former owner was deleted before the return", async () => {
      const { owner, editor, projectId, spaceId } = await sharedProject();
      await handOver(spaceId, owner, editor);
      await deleteWithPassword(owner);
      await purge();
      await endSharing(editor, projectId);

      expect(await ledgerOfBackup()).toEqual([owner.tenantId]);
      expect(await everyTombstone()).toEqual([owner.tenantId, spaceId]);

      // The same ledger, written without the exception, replayed where the project is not handed over yet.
      const snapshot = await sharedProject();
      const result = await replayTenantDeletions(pool, [snapshot.owner.tenantId, snapshot.spaceId]);

      expect(result.refused).toEqual([{ tenantId: snapshot.owner.tenantId, reason: "spaceOwned" }]);
      expect(result.marked).toEqual([snapshot.spaceId]);
    });

    it("lets the runbook tell a returned project from a deleted one before the replay", async () => {
      const restoring = deployFile("README.md").split("\n## Restoring\n")[1];
      const statement = /<<'SQL'\n([\s\S]*?)\n *SQL\n/.exec(restoring ?? "")?.[1];
      if (!statement?.includes(":'ledger'")) throw new Error("the runbook has no statement");
      const returned = await sharedProject();
      const deleted = await sharedProject();
      const bare = await createSeededSpace(pool, { ownerUserId: returned.owner.userId, name: "No project" });
      const unknown = randomUUID();
      const ledger = [returned.spaceId, deleted.spaceId, deleted.owner.tenantId, bare, unknown];

      const { rows } = await adminPool.query<{ space: string; owner_tenant: string; owner: string }>(
        statement.replace(":'ledger'", "$1"),
        [ledger.join("\n")],
      );

      expect(rows).toHaveLength(2);
      expect(rows).toEqual(
        expect.arrayContaining([
          { space: returned.spaceId, owner_tenant: returned.owner.tenantId, owner: "not in the ledger" },
          { space: deleted.spaceId, owner_tenant: deleted.owner.tenantId, owner: "in the ledger" },
        ]),
      );

      const takenOut = rows.filter((row) => row.owner === "not in the ledger").map((row) => row.space);
      const result = await replayTenantDeletions(
        pool,
        ledger.filter((id) => !takenOut.includes(id)),
      );
      await purge();

      expect(result).toEqual({
        marked: [deleted.spaceId, deleted.owner.tenantId, bare],
        alreadyDeleting: [],
        absent: [unknown],
        refused: [],
      });
      expect(await projectRows(returned.projectId)).toBe(1);
      expect(await statusOf(returned.spaceId)).toBe("active");
      expect(await projectRows(deleted.projectId)).toBe(0);
      expect(await userExists(deleted.owner)).toBe(false);
    });

    it("marks a space and ends the memberships of a replayed account", async () => {
      const owner = await newMember();
      const member = await newMember();
      const spaceId = await newSpace(owner, "Family");
      await join_(spaceId, member);

      const result = await replayTenantDeletions(pool, [spaceId, member.tenantId]);

      expect(result).toEqual({ marked: [spaceId, member.tenantId], alreadyDeleting: [], absent: [], refused: [] });
      expect(await statusOf(spaceId)).toBe("deleting");
      expect(await membershipOf(spaceId, member)).toEqual({ role: "editor", state: "active" });
      await purge();
      expect(await userExists(member)).toBe(false);
      expect(await userExists(owner)).toBe(true);
    });

    it("refuses a replayed account that still owns an active space until the space is replayed", async () => {
      const owner = await newMember();
      const spaceId = await newSpace(owner, "Family");

      const refused = await replayTenantDeletions(pool, [owner.tenantId]);

      expect(refused).toEqual({
        marked: [],
        alreadyDeleting: [],
        absent: [],
        refused: [{ tenantId: owner.tenantId, reason: "spaceOwned" }],
      });
      expect(await statusOf(owner.tenantId)).toBe("active");
      expect(await statusOf(spaceId)).toBe("active");

      const replayed = await replayTenantDeletions(pool, [spaceId, owner.tenantId]);

      expect(replayed).toEqual({ marked: [spaceId, owner.tenantId], alreadyDeleting: [], absent: [], refused: [] });
    });

    it("marks a provisioning space, and its owner's account only after it", async () => {
      const owner = await newMember();
      const spaceId = await unfinishedSpace(owner, "seed");
      const joinedId = await newSpace(await newMember(), "Joined");
      await join_(joinedId, owner);

      const refused = await replayTenantDeletions(pool, [owner.tenantId]);

      expect(refused.refused).toEqual([{ tenantId: owner.tenantId, reason: "spaceOwned" }]);
      expect(refused.marked).toEqual([]);
      expect(await statusOf(owner.tenantId)).toBe("active");
      expect(await statusOf(spaceId)).toBe("provisioning");
      expect(await membershipOf(joinedId, owner)).toEqual({ role: "editor", state: "active" });

      const replayed = await replayTenantDeletions(pool, [spaceId, owner.tenantId]);

      expect(replayed).toEqual({ marked: [spaceId, owner.tenantId], alreadyDeleting: [], absent: [], refused: [] });
      expect(await membershipOf(joinedId, owner)).toEqual({ role: "editor", state: "removed" });
      await purge();
      expect(await userExists(owner)).toBe(false);
    });

    it("ends the memberships of a replayed member of a space that stays", async () => {
      const owner = await newMember();
      const member = await newMember();
      const spaceId = await newSpace(owner, "Family");
      await join_(spaceId, member);
      await adminPool.query(
        "INSERT INTO member_calendar_addresses (tenant_id, user_id, calendar_item_id, addresses) VALUES ($1, $2, $3, $4)",
        [spaceId, member.userId, randomUUID(), ["member@example.test"]],
      );

      await replayTenantDeletions(pool, [member.tenantId]);
      await purge();

      expect(
        await scalar("SELECT count(*) AS n FROM member_calendar_addresses WHERE user_id = $1", [member.userId]),
      ).toBe(0);
      expect(await membershipOf(spaceId, member)).toBeUndefined();
      expect(await statusOf(spaceId)).toBe("active");
      expect(await userExists(member)).toBe(false);
    });
  });

  it("classifies every key to tenant_memberships", async () => {
    const { rows } = await adminPool.query<{ key: string }>(
      `SELECT con.conrelid::regclass::text || '.' || a.attname AS key
         FROM pg_constraint con
         JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[2]
        WHERE con.contype = 'f' AND con.confrelid = 'public.tenant_memberships'::regclass
        ORDER BY 1`,
    );
    // Deleted with the member: notifications, notification_preferences, app_preferences, member_property_values,
    // semp_problems, task_habits (also when the membership ends), mail_oauth_states, shared_health_records (cascade),
    // space_calendar_feeds (when the membership ends).
    // Deleted by the space's job after the membership ends, and at the latest with its row (cascade):
    // member_calendar_addresses.
    // Detached and kept, ended: space_event_bindings.user_id.
    // Named after the space's owner: agent_runs.actor_user_id, project_agent_guidance.owner_user_id,
    // space_invitations.invited_by. Cleared: approval_requests.decided_by, agent_guidance_drift_findings.resolved_by.
    // Cleared: docs.last_edited_by_user, items.created_by, items.last_edited_by.
    // Named after the space's owner and expired, so the sweep deletes row and file: tenant_exports.requested_by.
    expect(rows.map((row) => row.key)).toEqual([
      "agent_guidance_drift_findings.resolved_by",
      "agent_runs.actor_user_id",
      "app_preferences.user_id",
      "approval_requests.decided_by",
      "docs.last_edited_by_user",
      "items.created_by",
      "items.last_edited_by",
      "mail_oauth_states.user_id",
      "member_calendar_addresses.user_id",
      "member_property_values.user_id",
      "notification_preferences.user_id",
      "notifications.user_id",
      "project_agent_guidance.owner_user_id",
      "semp_problems.user_id",
      "shared_health_records.user_id",
      "space_calendar_feeds.user_id",
      "space_event_bindings.user_id",
      "space_invitations.invited_by",
      "task_habits.user_id",
      "tenant_exports.requested_by",
    ]);
  });

  describe("columns that name a user without a key to tenant_memberships", () => {
    /** The values of the user that `detachUsersFromSpaces` deletes or clears. */
    const NAMES_A_USER = [
      "credential_access_log.actor_id", // Cleared.
      "event_calendar_facts.invited_by", // Cleared.
      "idempotent_responses.user_id", // Deleted.
      "project_agent_guidance.updated_by", // Cleared.
      "project_agent_guidance_versions.cleared_by", // Cleared.
      "project_heartbeats.updated_by", // Cleared.
      "shared_mail_messages.user_id", // Erased with what an erased account added.
      "shared_mail_sources.user_id", // Erased with what an erased account added.
      "sync_changes.user_id", // Deleted.
    ];
    /** A writer kind, a module, a process, an item, a time, a flag, or a name as text, never a user's id. */
    const NAMES_NO_USER = [
      "agent_runs.triggered_by",
      "approval_requests.requested_at",
      "bound_event_push_state.person_fields",
      "calendar_account_sync_state.manual_sync_requested_at",
      "credential_access_log.actor_type",
      "databases.owner_module_id",
      "databases.owner_project_item_id",
      "doc_history_updates.created_by",
      "doc_snapshot_history.created_by",
      "doc_updates.created_by",
      "docs.last_edited_by",
      "mail_account_sync_state.pass_rerun_requested",
      "mail_drafts.created_by",
      "mail_drafts.last_edited_by",
      "project_agent_guidance.proposed_by_name",
      "properties.owner",
      "properties.owner_process",
      "semp_messages.replaced_by_message_id",
      "transcript_action_item_states.owner_person_id",
      "value_links.broken_by",
      "views.created_by",
      "views.creator_project_item_id",
      "views.owner_module_id",
    ];

    /** Found by the words of the column's name, so a user id under another name is not seen. */
    async function unkeyedUserColumns(): Promise<string[]> {
      const { rows } = await adminPool.query<{ name: string }>(
        `SELECT c.relname || '.' || a.attname AS name
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
          WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
            AND obj_description(c.oid, 'pg_class') = 'alldots:tenancy=tenant'
            AND a.attname ~ '(^|_)(user|actor|member|person|owner|creator|author|requester|requested|assignee|recipient|sender|by)(_|$)'
            AND NOT EXISTS (
              SELECT 1 FROM pg_constraint k
               WHERE k.conrelid = c.oid AND k.contype = 'f' AND a.attnum = ANY (k.conkey)
                 AND k.confrelid = 'public.tenant_memberships'::regclass)`,
      );
      return rows.map((row) => row.name).sort();
    }

    // Outside the columns the id of a purged user stays in: the payload of a decided approval request; items (a changed
    // one with its former values), views and page summaries recorded as the result of a request, of a run's step or of
    // another member's stored response; the arguments of an approval request or of a run's step that name the member;
    // the saved filters of a view (`views.config`); the values of a `member` property that was deleted before the
    // purge; and a queued job of the space that names the member, until it has run or is pruned. Text that a member or
    // an agent wrote is content and stays as written.
    it("are each classified", async () => {
      expect(await unkeyedUserColumns()).toEqual([...NAMES_A_USER, ...NAMES_NO_USER].sort());
    });

    it("name a new column until it is classified", async () => {
      await adminPool.query("ALTER TABLE docs ADD COLUMN probe_user_id uuid");
      try {
        const classified = [...NAMES_A_USER, ...NAMES_NO_USER];
        expect((await unkeyedUserColumns()).filter((name) => !classified.includes(name))).toEqual([
          "docs.probe_user_id",
        ]);
      } finally {
        await adminPool.query("ALTER TABLE docs DROP COLUMN probe_user_id");
      }
    });
  });
});
