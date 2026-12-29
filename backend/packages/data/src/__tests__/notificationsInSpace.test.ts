import { generateKeyPairSync, randomUUID } from "node:crypto";
import http2 from "node:http2";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { readJobPayloadsByIdentifier } from "@alldots/queue/testSupport";
import { runAsSystem, runInSpace, runInTenant, type SpaceMemberRole } from "@alldots/shared";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createItemWithClient } from "../chokePoint/itemWrites.js";
import { handleRemindersResyncTask, type RemindersResyncSender } from "../calendar/remindersResync.js";
import { createRemindersFeedRouteHandler } from "../calendar/remindersFeedRouteHandler.js";
import { withTransaction } from "../db/pool.js";
import { createPendingApprovalRequest } from "../mcp/approvalRequestsStore.js";
import { createAgentRun } from "../agentRuns/agentRunsStore.js";
import { computeBadgeForUser, loadBadgeCounts } from "../notifications/badgeCount.js";
import { handleNotificationFanoutTask } from "../notifications/notificationFanoutJob.js";
import { patchNotificationPreferences } from "../notifications/notificationPreferencesStore.js";
import {
  listResolvedNotificationIdsAcrossTenants,
  listUnreadNotificationsAcrossTenants,
  markAllNotificationsReadAcrossTenants,
} from "../notifications/userNotifications.js";
import { resolveNotificationsBySource, visitNotification } from "../notifications/notificationsStore.js";
import { writeNotification } from "../notifications/notify.js";
import { BADGE_REFRESH_DELAY_MS, badgeRefreshJobKey, enqueueBadgeRefresh } from "../push/badgeRefreshEnqueue.js";
import { sendApnsNotification } from "../push/apnsAdapter.js";
import { handlePushBadgeRefreshTask } from "../push/pushBadgeRefreshJob.js";
import { handlePushDismissTask } from "../push/pushDismissJob.js";
import type { PushBadgeSenders, PushDismissSenders, PushSenders } from "../push/pushSenders.js";
import { upsertApnsSubscription, upsertWebPushSubscription } from "../push/pushSubscriptionsStore.js";
import { CALENDARS_MODULE_ID } from "../seed/calendarsKeys.js";
import { EVENTS_MODULE_ID, TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import {
  acceptSpaceInvitation,
  declineSpaceInvitation,
  inviteToSpace,
  revokeSpaceInvitation,
} from "../tenancy/spaceInvitations.js";
import { leaveSpace, transferSpaceOwnership } from "../tenancy/spaceMembers.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { createSeededSpace } from "../testSupport/spaceFixtures.js";

// A notification written in a space belongs to its recipient and lives in the space; the recipient's list, badge and
// push policy span their personal tenant and their spaces. Everything runs on the runtime role pool.

interface Person {
  userId: string;
  email: string;
  tenantId: string;
  webPushEndpoint: string;
  apnsToken: string;
}

interface Space {
  id: string;
  owner: Person;
  editor: Person;
  viewer: Person;
  outsider: Person;
}

const SPACE_NAME = "Shared";
const USER = { writerKind: "user" } as const;

let adminPool: Pool;
let pool: Pool;
let chokePoint: ChokePoint;

async function newPerson(email = `${randomUUID()}@example.test`): Promise<Person> {
  const tenantId = await createTestTenant(adminPool, { status: "provisioning" });
  const user = await createUser(adminPool, {
    email,
    passwordHash: await hashPassword("s3cret-password"),
    tenantId,
    locale: "en",
  });
  await provisionTenant(pool, tenantId);
  const webPushEndpoint = `https://push.example/${randomUUID()}`;
  const apnsToken = randomUUID();
  await runInTenant(tenantId, async () => {
    await upsertWebPushSubscription(pool, {
      userId: user.id,
      sessionId: null,
      endpoint: webPushEndpoint,
      p256dh: "p256dh-key",
      authSecret: "auth-secret",
    });
    await upsertApnsSubscription(pool, {
      userId: user.id,
      sessionId: null,
      platform: "ios",
      deviceToken: apnsToken,
      apnsEnvironment: "sandbox",
    });
  });
  return { userId: user.id, email, tenantId, webPushEndpoint, apnsToken };
}

async function newSpace(): Promise<Space> {
  const [owner, editor, viewer, outsider] = [
    await newPerson(),
    await newPerson(),
    await newPerson(),
    await newPerson(),
  ];
  const { spaceId: id } = await createSeededSpace(pool, { ownerUserId: owner.userId, name: SPACE_NAME, project: true });
  await runAsSystem("test", () =>
    withTransaction(pool, async (client) => {
      await activateMembership(client, id, editor.userId, "editor");
      await activateMembership(client, id, viewer.userId, "viewer");
    }),
  );
  return { id, owner, editor, viewer, outsider };
}

const asMember = <T>(space: Space, person: Person, role: SpaceMemberRole, fn: () => Promise<T>): Promise<T> =>
  runInSpace(space.id, { userId: person.userId, role }, fn);

const inSpace = <T>(space: Space, fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  runInTenant(space.id, () => withTransaction(pool, fn));

const inPersonal = <T>(person: Person, fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  runInTenant(person.tenantId, () => withTransaction(pool, fn));

function notify(
  client: PoolClient,
  userId: string,
  sourceId: string = randomUUID(),
  kind: "task_assigned" | "space_invitation" = "task_assigned",
): Promise<string> {
  return writeNotification(client, {
    userId,
    kind,
    titleParams: { assigner: "Someone", inviter: "Someone", space: SPACE_NAME },
    linkHref: null,
    sourceTable: "items",
    sourceId,
    transitionInstance: "1",
  });
}

function senders() {
  return {
    sendWebPush: vi.fn<PushSenders["sendWebPush"]>().mockResolvedValue({ outcome: "delivered" }),
    sendApns: vi.fn<PushSenders["sendApns"]>().mockResolvedValue({ outcome: "delivered" }),
  };
}

// A Friday noon, outside every night of the default sleep plans.
const fridayNoon = () => new Date("2026-10-16T12:00:00+02:00");
// The default plans put Saturday 02:00 (Europe/Prague) inside a night, and 09:00 after it.
const saturdayNight = () => new Date("2026-10-17T02:00:00+02:00");
const saturdayMorning = () => new Date("2026-10-17T09:00:00+02:00");

const fanOut = (tenantId: string, notificationId: string, sending: PushSenders, now: () => Date): Promise<void> =>
  runInTenant(tenantId, () => handleNotificationFanoutTask(pool, { notificationId }, { ...sending, now }));

async function deliveriesOf(notificationId: string): Promise<number> {
  const { rowCount } = await adminPool.query("SELECT 1 FROM push_deliveries WHERE notification_id = $1", [
    notificationId,
  ]);
  return rowCount ?? 0;
}

async function unreadOf(person: Person): Promise<{ id: string; spaceId: string | null }[]> {
  return (await listUnreadNotificationsAcrossTenants(pool, person.userId)).map(({ id, spaceId }) => ({ id, spaceId }));
}

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  chokePoint = createChokePoint(pool);
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

describe("the list and the read state of a member", () => {
  let space: Space;
  beforeAll(async () => {
    space = await newSpace();
  });

  it("lists a space's notification next to the personal ones with its space, and only for its recipient", async () => {
    const inTheSpace = await inSpace(space, (client) => notify(client, space.editor.userId));
    const personal = await inPersonal(space.editor, (client) => notify(client, space.editor.userId));

    const editorList = await unreadOf(space.editor);
    expect(editorList).toEqual(
      expect.arrayContaining([
        { id: inTheSpace, spaceId: space.id },
        { id: personal, spaceId: null },
      ]),
    );
    for (const other of [space.owner, space.viewer, space.outsider]) {
      expect((await unreadOf(other)).map(({ id }) => id)).not.toContain(inTheSpace);
    }
  });

  it("orders the merged list by creation and lists nothing of a space the member left", async () => {
    const leaving = await newSpace();
    const first = await inSpace(leaving, (client) => notify(client, leaving.editor.userId));
    const second = await inPersonal(leaving.editor, (client) => notify(client, leaving.editor.userId));
    const third = await inSpace(leaving, (client) => notify(client, leaving.editor.userId));
    // Written within one millisecond, the rows would tie; the creation times are spread by raw SQL, which no API does.
    await adminPool.query(
      "UPDATE notifications SET created_at = now() - make_interval(secs => array_position($1::uuid[], id)) WHERE id = ANY($1::uuid[])",
      [[third, second, first]],
    );
    expect((await unreadOf(leaving.editor)).map(({ id }) => id)).toEqual([first, second, third]);

    await runAsSystem("test", () => leaveSpace(pool, leaving.id, leaving.editor.userId));

    const afterLeaving = await unreadOf(leaving.editor);
    expect(afterLeaving.map(({ id }) => id)).not.toContain(first);
    expect(afterLeaving.map(({ id }) => id)).not.toContain(third);
    expect(afterLeaving.map(({ id }) => id)).toContain(second);
  });

  it("lists the resolved ids of both kinds of tenant with their space, in resolution order", async () => {
    const world = await newSpace();
    const sourceInSpace = randomUUID();
    const sourceInPersonal = randomUUID();
    const inTheSpace = await inSpace(world, (client) => notify(client, world.editor.userId, sourceInSpace));
    const personal = await inPersonal(world.editor, (client) => notify(client, world.editor.userId, sourceInPersonal));
    await inPersonal(world.editor, (client) =>
      resolveNotificationsBySource(client, { sourceTable: "items", sourceId: sourceInPersonal }),
    );
    await inSpace(world, (client) =>
      resolveNotificationsBySource(client, { sourceTable: "items", sourceId: sourceInSpace }),
    );

    const resolved = await listResolvedNotificationIdsAcrossTenants(
      pool,
      world.editor.userId,
      "2000-01-01T00:00:00Z",
      500,
    );

    expect(resolved.map(({ id, spaceId }) => ({ id, spaceId }))).toEqual([
      { id: personal, spaceId: null },
      { id: inTheSpace, spaceId: world.id },
    ]);
  });

  it("takes a visited notification out of the unread list, and lets nobody but its recipient visit it", async () => {
    const world = await newSpace();
    const mine = await inSpace(world, (client) => notify(client, world.editor.userId));

    expect(await inSpace(world, (client) => visitNotification(client, world.viewer.userId, mine))).toBeNull();
    expect((await unreadOf(world.editor)).map(({ id }) => id)).toContain(mine);

    const visited = await inSpace(world, (client) => visitNotification(client, world.editor.userId, mine));

    expect(visited?.id).toBe(mine);
    expect((await unreadOf(world.editor)).map(({ id }) => id)).not.toContain(mine);
  });

  it("marks every unread notification of the member read in each tenant, and nobody else's", async () => {
    const world = await newSpace();
    const mine = [
      await inSpace(world, (client) => notify(client, world.editor.userId)),
      await inPersonal(world.editor, (client) => notify(client, world.editor.userId)),
    ];
    const ownersInSpace = await inSpace(world, (client) => notify(client, world.owner.userId));

    const marked = await markAllNotificationsReadAcrossTenants(pool, world.editor.userId);

    expect(marked.map(({ id }) => id).sort()).toEqual([...mine].sort());
    expect(await unreadOf(world.editor)).toEqual([]);
    expect((await unreadOf(world.owner)).map(({ id }) => id)).toContain(ownersInSpace);
  });
});

describe("the badge of a member", () => {
  async function pendingApproval(runIn: <T>(fn: () => Promise<T>) => Promise<T>, userId: string): Promise<void> {
    await runIn(async () => {
      const run = await createAgentRun(pool, { triggeredBy: "user", task: "badge", userId });
      await createPendingApprovalRequest(pool, {
        agentRunId: run.id,
        toolName: "search_web",
        riskClass: "unclassified",
        payload: { mcpToolRegistrationId: randomUUID(), mcpServerItemId: randomUUID(), args: {} },
        resourceSnapshot: { kind: "test", resourceId: "test", sha256: null },
      });
    });
  }

  it("sums the counts of the personal tenant and of every space, for the owner of the requests only", async () => {
    const space = await newSpace();
    await pendingApproval((fn) => runInTenant(space.owner.tenantId, fn), space.owner.userId);
    await pendingApproval((fn) => runInTenant(space.id, fn), space.owner.userId);
    await pendingApproval((fn) => runInTenant(space.id, fn), space.owner.userId);

    expect(await loadBadgeCounts(pool, space.owner.userId)).toEqual({
      pendingApprovals: 3,
      pendingInvites: 0,
      openInboxItems: 0,
    });
    expect(await computeBadgeForUser(pool, space.owner.userId)).toBe(3);
    expect(await computeBadgeForUser(pool, space.editor.userId)).toBe(0);
  });

  it("keeps the refresh of a space and the one of the personal tenant apart", async () => {
    const space = await newSpace();
    await inPersonal(space.owner, (client) => enqueueBadgeRefresh(client, space.owner.userId));
    await inSpace(space, (client) => enqueueBadgeRefresh(client, space.owner.userId));
    await inSpace(space, (client) => enqueueBadgeRefresh(client, space.owner.userId));

    const { rows } = await adminPool.query<{ key: string; run_at: Date }>(
      "SELECT key, run_at FROM graphile_worker.jobs WHERE task_identifier = $1 AND key = ANY($2::text[]) ORDER BY key",
      [
        CORE_TASK_NAMES.PUSH_BADGE_REFRESH,
        [badgeRefreshJobKey(space.owner.userId), badgeRefreshJobKey(space.owner.userId, space.id)],
      ],
    );
    expect(rows.map((row) => row.key).sort()).toEqual(
      [badgeRefreshJobKey(space.owner.userId), badgeRefreshJobKey(space.owner.userId, space.id)].sort(),
    );
    expect(Math.min(...rows.map((row) => row.run_at.getTime()))).toBeGreaterThan(Date.now() - BADGE_REFRESH_DELAY_MS);
  });

  describe("the refresh job", () => {
    function badgeSender() {
      return {
        sendApnsBadgeUpdate: vi
          .fn<PushBadgeSenders["sendApnsBadgeUpdate"]>()
          .mockResolvedValue({ outcome: "delivered" }),
      };
    }

    it.each([
      ["in the personal tenant", "personal"],
      ["in a space", "space"],
    ] as const)(
      "computes the badge over all tenants and sends it to the member's devices, enqueued %s",
      async (_name, where) => {
        const space = await newSpace();
        await pendingApproval((fn) => runInTenant(space.owner.tenantId, fn), space.owner.userId);
        await pendingApproval((fn) => runInTenant(space.id, fn), space.owner.userId);
        const senders = badgeSender();

        await runInTenant(where === "personal" ? space.owner.tenantId : space.id, () =>
          handlePushBadgeRefreshTask(pool, { userId: space.owner.userId }, senders),
        );

        expect(senders.sendApnsBadgeUpdate.mock.calls.map(([target, badge]) => [target.deviceToken, badge])).toEqual([
          [space.owner.apnsToken, 2],
        ]);
      },
    );

    it("sends nothing for a user who is not an active member of the space of the job", async () => {
      const space = await newSpace();
      const senders = badgeSender();

      await runInTenant(space.id, () => handlePushBadgeRefreshTask(pool, { userId: space.outsider.userId }, senders));
      await runAsSystem("test", () => leaveSpace(pool, space.id, space.viewer.userId));
      await runInTenant(space.id, () => handlePushBadgeRefreshTask(pool, { userId: space.viewer.userId }, senders));

      expect(senders.sendApnsBadgeUpdate).not.toHaveBeenCalled();
    });
  });
});

describe("the push of a notification written in a space", () => {
  it("goes to the devices of the recipient only, names the space and sums the badge of all their tenants", async () => {
    const space = await newSpace();
    const id = await inSpace(space, (client) => notify(client, space.editor.userId));
    const sending = senders();

    await fanOut(space.id, id, sending, fridayNoon);

    expect(sending.sendWebPush.mock.calls.map(([target]) => target.endpoint)).toEqual([space.editor.webPushEndpoint]);
    expect(sending.sendApns.mock.calls.map(([target]) => target.deviceToken)).toEqual([space.editor.apnsToken]);
    expect(sending.sendWebPush.mock.calls[0]?.[1]).toMatchObject({
      notificationId: id,
      kind: "task_assigned",
      space: { id: space.id, name: SPACE_NAME },
    });
  });

  it("follows the preferences of the recipient's personal tenant", async () => {
    const space = await newSpace();
    await inPersonal(space.editor, (client) =>
      patchNotificationPreferences(client, space.editor.userId, { reminders: false }),
    );
    const switchedOff = await inSpace(space, (client) => notify(client, space.editor.userId));
    const other = await inSpace(space, (client) => notify(client, space.viewer.userId));
    const sending = senders();

    await fanOut(space.id, switchedOff, sending, fridayNoon);
    await fanOut(space.id, other, sending, fridayNoon);

    expect(sending.sendWebPush.mock.calls.map(([target]) => target.endpoint)).toEqual([space.viewer.webPushEndpoint]);
  });

  it("holds back a push inside the recipient's sleep window and sends it after it", async () => {
    const space = await newSpace();
    const id = await inSpace(space, (client) => notify(client, space.editor.userId));
    const sending = senders();

    await fanOut(space.id, id, sending, saturdayNight);

    expect(sending.sendWebPush).not.toHaveBeenCalled();
    // The job written with the notification and the deferred one both run in the space.
    const envelopes = (await readJobPayloadsByIdentifier(adminPool, CORE_TASK_NAMES.NOTIFICATION_FANOUT)).map(
      (envelope) =>
        z.object({ tenantId: z.string(), payload: z.object({ notificationId: z.string() }) }).parse(envelope),
    );
    expect(envelopes.filter((envelope) => envelope.payload.notificationId === id)).toEqual([
      { tenantId: space.id, payload: { notificationId: id } },
      { tenantId: space.id, payload: { notificationId: id } },
    ]);

    await fanOut(space.id, id, sending, saturdayMorning);
    expect(sending.sendWebPush).toHaveBeenCalledTimes(1);
  });

  it("is not sent to a recipient who left the space", async () => {
    const space = await newSpace();
    const id = await inSpace(space, (client) => notify(client, space.viewer.userId));
    await runAsSystem("test", () => leaveSpace(pool, space.id, space.viewer.userId));
    const sending = senders();

    await fanOut(space.id, id, sending, fridayNoon);

    expect(sending.sendWebPush).not.toHaveBeenCalled();
    expect(sending.sendApns).not.toHaveBeenCalled();
  });
});

describe("the push of a notification that was resolved before the job sends it", () => {
  async function heldInvitation() {
    const [owner, invitee] = [await newPerson(), await newPerson()];
    const { spaceId } = await createSeededSpace(pool, { ownerUserId: owner.userId, name: SPACE_NAME, project: true });
    const invite = (role: "editor" | "viewer") =>
      runAsSystem("test", () =>
        inviteToSpace(pool, {
          spaceId,
          inviterUserId: owner.userId,
          email: invitee.email,
          role,
          appBaseUrl: "https://app.example",
          mailer: null,
        }),
      );
    /** The invitation's notifications, oldest first; the invitation writes them after its commit, not awaited. */
    const notifications = (count: number) =>
      vi.waitFor(
        async () => {
          const { rows } = await adminPool.query<{ id: string; source_id: string; resolved: boolean; body: string }>(
            `SELECT id, source_id, resolved_at IS NOT NULL AS resolved, body FROM notifications
              WHERE user_id = $1 AND kind = 'space_invitation' ORDER BY created_at`,
            [invitee.userId],
          );
          expect(rows).toHaveLength(count);
          return rows;
        },
        { timeout: 10_000 },
      );
    await invite("editor");
    const [notification] = await notifications(1);
    if (!notification) throw new Error("The invitation wrote no notification");
    const sending = senders();
    await fanOut(invitee.tenantId, notification.id, sending, saturdayNight);
    expect(sending.sendApns).not.toHaveBeenCalled();
    expect(sending.sendWebPush).not.toHaveBeenCalled();
    return { owner, invitee, spaceId, invite, notifications, notification, sending };
  }
  type Held = Awaited<ReturnType<typeof heldInvitation>>;

  it.each([
    {
      answer: "revoked",
      resolve: (held: Held) =>
        revokeSpaceInvitation(pool, {
          spaceId: held.spaceId,
          actorUserId: held.owner.userId,
          invitationId: held.notification.source_id,
        }),
    },
    {
      answer: "accepted",
      resolve: (held: Held) => acceptSpaceInvitation(pool, held.notification.source_id, held.invitee.userId),
    },
    {
      answer: "declined",
      resolve: (held: Held) => declineSpaceInvitation(pool, held.notification.source_id, held.invitee.userId),
    },
  ])("sends nothing at the wake time for an invitation $answer during the night", async ({ resolve }) => {
    const held = await heldInvitation();
    await runAsSystem("test", () => resolve(held));
    await vi.waitFor(async () => expect(await held.notifications(1)).toMatchObject([{ resolved: true }]), {
      timeout: 10_000,
    });

    await fanOut(held.invitee.tenantId, held.notification.id, held.sending, saturdayMorning);

    expect(held.sending.sendApns).not.toHaveBeenCalled();
    expect(held.sending.sendWebPush).not.toHaveBeenCalled();
    expect(await deliveriesOf(held.notification.id)).toBe(0);
  });

  it("sends an invitation that is still pending once at the wake time", async () => {
    const held = await heldInvitation();

    await fanOut(held.invitee.tenantId, held.notification.id, held.sending, saturdayMorning);

    expect(held.sending.sendApns).toHaveBeenCalledTimes(1);
    expect(held.sending.sendWebPush).toHaveBeenCalledTimes(1);
  });

  it("sends an invitation renewed with another role during the night once, with the new role", async () => {
    const held = await heldInvitation();
    await held.invite("viewer");
    const [superseded, renewed] = await held.notifications(2);
    if (!superseded || !renewed) throw new Error("The renewal wrote no notification");
    expect([superseded.resolved, renewed.resolved]).toEqual([true, false]);
    expect(renewed.body).not.toBe(superseded.body);

    for (const { id } of [superseded, renewed]) {
      await fanOut(held.invitee.tenantId, id, held.sending, saturdayMorning);
    }

    for (const send of [held.sending.sendApns, held.sending.sendWebPush]) {
      expect(send.mock.calls.map(([, payload]) => payload.body)).toEqual([renewed.body]);
    }
  });

  it("retries no approval push to an owner who has handed the space over, and sends the new owner theirs", async () => {
    const space = await newSpace();
    const { requestId, notificationId } = await inSpace(space, async (client) => {
      const run = await createAgentRun(client, { triggeredBy: "user", task: "approval", userId: space.owner.userId });
      const request = await createPendingApprovalRequest(client, {
        agentRunId: run.id,
        toolName: "search_web",
        riskClass: "unclassified",
        payload: { mcpToolRegistrationId: randomUUID(), mcpServerItemId: randomUUID(), args: {} },
        resourceSnapshot: { kind: "test", resourceId: "test", sha256: null },
      });
      return {
        requestId: request.id,
        notificationId: await writeNotification(client, {
          userId: space.owner.userId,
          kind: "approval_pending",
          titleParams: { toolName: "search_web" },
          linkHref: null,
          sourceTable: "approval_requests",
          sourceId: request.id,
          transitionInstance: request.id,
        }),
      };
    });
    const failing = senders();
    failing.sendApns.mockResolvedValue({ outcome: "transient-failure", error: "status 503" });
    await expect(fanOut(space.id, notificationId, failing, fridayNoon)).rejects.toThrow("transient");

    await runAsSystem("test", () =>
      transferSpaceOwnership(pool, {
        spaceId: space.id,
        actorUserId: space.owner.userId,
        newOwnerUserId: space.editor.userId,
      }),
    );
    const retried = senders();
    await fanOut(space.id, notificationId, retried, fridayNoon);
    expect(retried.sendApns).not.toHaveBeenCalled();
    expect(retried.sendWebPush).not.toHaveBeenCalled();

    const { rows } = await adminPool.query<{ id: string }>(
      "SELECT id FROM notifications WHERE user_id = $1 AND kind = 'approval_pending' AND source_id = $2",
      [space.editor.userId, requestId],
    );
    expect(rows).toHaveLength(1);
    for (const { id } of rows) await fanOut(space.id, id, retried, fridayNoon);
    expect(retried.sendApns.mock.calls.map(([target]) => target.deviceToken)).toEqual([space.editor.apnsToken]);
  });
});

describe("the dismissal of a notification written in a space", () => {
  function dismissSenders() {
    return {
      sendWebPushDismiss: vi.fn<PushDismissSenders["sendWebPushDismiss"]>().mockResolvedValue({ outcome: "delivered" }),
      sendApnsDismiss: vi.fn<PushDismissSenders["sendApnsDismiss"]>().mockResolvedValue({ outcome: "delivered" }),
    };
  }

  it("reaches the devices of its recipient while they are an active member, and nobody else's", async () => {
    const space = await newSpace();
    const notificationIds = [randomUUID()];
    const sending = dismissSenders();

    await runInTenant(space.id, () =>
      handlePushDismissTask(pool, { userId: space.editor.userId, notificationIds }, sending),
    );
    expect(sending.sendWebPushDismiss.mock.calls.map(([target]) => target.endpoint)).toEqual([
      space.editor.webPushEndpoint,
    ]);
    expect(sending.sendApnsDismiss.mock.calls.map(([target]) => target.deviceToken)).toEqual([space.editor.apnsToken]);

    const outsiders = dismissSenders();
    await runInTenant(space.id, () =>
      handlePushDismissTask(pool, { userId: space.outsider.userId, notificationIds }, outsiders),
    );
    await runAsSystem("test", () => leaveSpace(pool, space.id, space.viewer.userId));
    await runInTenant(space.id, () =>
      handlePushDismissTask(pool, { userId: space.viewer.userId, notificationIds }, outsiders),
    );
    expect(outsiders.sendWebPushDismiss).not.toHaveBeenCalled();
    expect(outsiders.sendApnsDismiss).not.toHaveBeenCalled();
  });
});

describe("the reminders of a space", () => {
  const FROM = "2027-11-20T00:00:00Z";
  let space: Space;
  let eventId: string;
  let taskId: string;
  let calendarId: string;

  const feedOf = async (person: Person, role: SpaceMemberRole) => {
    const result = await asMember(space, person, role, () =>
      createRemindersFeedRouteHandler(pool)({
        req: { url: `/api/calendar/reminders?from=${encodeURIComponent(FROM)}` },
      }),
    );
    expect(result.status).toBe(200);
    return z.array(z.object({ itemId: z.string(), kind: z.string() })).parse(JSON.parse(JSON.stringify(result.body)));
  };

  const setOwn = (person: Person, role: SpaceMemberRole, itemId: string, values: Record<string, unknown>) =>
    asMember(space, person, role, () =>
      chokePoint.setPersonalValues({ itemId, values }, person.userId, person.userId, USER),
    );

  beforeAll(async () => {
    space = await newSpace();
    const databaseIdOf = async (moduleId: string): Promise<string> => {
      const database = await inSpace(space, (client) => getDatabaseByModuleId(client, moduleId));
      if (!database) throw new Error(`The space has no ${moduleId} database`);
      return database.id;
    };
    const events = await databaseIdOf(EVENTS_MODULE_ID);
    const tasks = await databaseIdOf(TASKS_MODULE_ID);
    const calendars = await databaseIdOf(CALENDARS_MODULE_ID);
    const owner = { userId: space.owner.userId, role: "owner" as const };
    await runInSpace(space.id, owner, async () => {
      eventId = (
        await chokePoint.createItem({
          databaseId: events,
          properties: { name: "Meeting", date: "2027-11-20", timeFrom: "10:00" },
        })
      ).id;
      taskId = (
        await chokePoint.createItem({
          databaseId: tasks,
          properties: { name: "Call", date: "2027-11-20", timeFrom: "12:00" },
        })
      ).id;
      const [calendar] = (await chokePoint.listItems(calendars, { limit: 10 })).items;
      if (!calendar) throw new Error("The space has no calendar");
      calendarId = calendar.id;
    });
  });

  it("lists each member's reminders from their own alert and alarm values", async () => {
    await setOwn(space.owner, "owner", eventId, { alertMinutes: 30 });
    await setOwn(space.editor, "editor", taskId, { notifications: true });

    expect((await feedOf(space.owner, "owner")).map(({ itemId }) => itemId)).toEqual([eventId]);
    expect((await feedOf(space.editor, "editor")).map(({ itemId }) => itemId)).toEqual([taskId]);
    expect(await feedOf(space.viewer, "viewer")).toEqual([]);
  });

  it("omits the events of the space calendar for a member whose notify value is off, and only for them", async () => {
    await setOwn(space.editor, "editor", eventId, { alertMinutes: 30 });
    expect((await feedOf(space.editor, "editor")).map(({ itemId }) => itemId).sort()).toEqual([eventId, taskId].sort());

    await setOwn(space.editor, "editor", calendarId, { notify: false });

    expect((await feedOf(space.editor, "editor")).map(({ itemId }) => itemId)).toEqual([taskId]);
    expect((await feedOf(space.owner, "owner")).map(({ itemId }) => itemId)).toEqual([eventId]);
  });

  it("wakes the iOS registrations of every active member and of nobody else", async () => {
    const world = await newSpace();
    await runAsSystem("test", () => leaveSpace(pool, world.id, world.viewer.userId));
    const send = vi.fn<RemindersResyncSender>(async () => ({ outcome: "delivered" }));

    await runInTenant(world.id, () => handleRemindersResyncTask(pool, { tenantId: world.id }, send));

    expect(send.mock.calls.map(([target]) => target.deviceToken).sort()).toEqual(
      [world.owner.apnsToken, world.editor.apnsToken].sort(),
    );
  });
});

describe("the assignment of a task", () => {
  let space: Space;
  let tasksDatabaseId: string;

  beforeAll(async () => {
    space = await newSpace();
    const database = await inSpace(space, (client) => getDatabaseByModuleId(client, TASKS_MODULE_ID));
    if (!database) throw new Error("The space has no Tasks database");
    tasksDatabaseId = database.id;
  });

  async function assignedTo(
    userId: string,
    taskId: string,
  ): Promise<{ title: string; body: string | null; link: string | null }[]> {
    const { rows } = await adminPool.query<{ title: string; body: string | null; link_href: string | null }>(
      "SELECT title, body, link_href FROM notifications WHERE tenant_id = $1 AND user_id = $2 AND kind = 'task_assigned' AND source_id = $3 ORDER BY created_at",
      [space.id, userId, taskId],
    );
    return rows.map((row) => ({ title: row.title, body: row.body, link: row.link_href }));
  }

  it("writes one notification naming the task and the assigner to each member who is added, and none for the assigner", async () => {
    const task = await asMember(space, space.owner, "owner", () =>
      chokePoint.createItem({
        databaseId: tasksDatabaseId,
        properties: { name: "Plan", assignees: [space.owner.userId, space.editor.userId] },
      }),
    );

    expect(await assignedTo(space.owner.userId, task.id)).toEqual([]);
    expect(await assignedTo(space.editor.userId, task.id)).toEqual([
      {
        title: `${space.owner.email} assigned you a task`,
        body: '"Plan" in the project Shared',
        link: `?page=task&id=${task.id}`,
      },
    ]);
  });

  it("hands the recipient the assigner's id in the payload and leaves it out of the push", async () => {
    const task = await asMember(space, space.owner, "owner", () =>
      chokePoint.createItem({
        databaseId: tasksDatabaseId,
        properties: { name: "Plan", assignees: [space.editor.userId] },
      }),
    );

    const listed = (await listUnreadNotificationsAcrossTenants(pool, space.editor.userId)).filter(
      ({ sourceId }) => sourceId === task.id,
    );
    expect(listed.map(({ payload }) => payload)).toEqual([{ assignerUserId: space.owner.userId }]);
    const sending = senders();
    for (const { id } of listed) await fanOut(space.id, id, sending, fridayNoon);
    for (const send of [sending.sendApns, sending.sendWebPush]) {
      expect(send).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(send.mock.calls[0]?.[1])).not.toContain(space.owner.userId);
    }
  });

  it("writes none for a write without an acting user", async () => {
    const task = await inSpace(space, (client) =>
      createItemWithClient(client, {
        databaseId: tasksDatabaseId,
        properties: { name: "Plan", assignees: [space.editor.userId] },
      }),
    );

    expect(await assignedTo(space.editor.userId, task.id)).toEqual([]);
  });

  it("writes none for an assignee who is kept, one for each added member, and another when a removed member returns", async () => {
    const task = await asMember(space, space.owner, "owner", () =>
      chokePoint.createItem({
        databaseId: tasksDatabaseId,
        properties: { name: "Plan", assignees: [space.editor.userId] },
      }),
    );
    const patch = (assignees: string[]) =>
      asMember(space, space.owner, "owner", () =>
        chokePoint.updateItem(
          { databaseId: tasksDatabaseId, itemId: task.id, propertiesPatch: { assignees } },
          undefined,
          undefined,
          USER,
        ),
      );

    await patch([space.editor.userId, space.viewer.userId]);
    expect(await assignedTo(space.editor.userId, task.id)).toHaveLength(1);
    expect(await assignedTo(space.viewer.userId, task.id)).toHaveLength(1);

    await patch([space.viewer.userId]);
    await patch([space.viewer.userId, space.editor.userId]);
    expect(await assignedTo(space.editor.userId, task.id)).toHaveLength(2);
    expect(await assignedTo(space.viewer.userId, task.id)).toHaveLength(1);
  });

  it("names a task without a name by the localized label", async () => {
    const task = await asMember(space, space.owner, "owner", () =>
      chokePoint.createItem({ databaseId: tasksDatabaseId, properties: { assignees: [space.editor.userId] } }),
    );

    expect(await assignedTo(space.editor.userId, task.id)).toMatchObject([{ body: '"unnamed" in the project Shared' }]);
  });

  describe("whose name is longer than a push can carry", () => {
    const APNS_PAYLOAD_LIMIT_BYTES = 4096;
    const HTTP_PAYLOAD_TOO_LARGE = 413;
    let apnsPeer: http2.Http2Server;
    const sessions = new Set<http2.ServerHttp2Session>();
    const answered: number[] = [];

    beforeAll(async () => {
      apnsPeer = http2.createServer();
      apnsPeer.on("session", (session) => {
        sessions.add(session);
        session.on("close", () => sessions.delete(session));
      });
      apnsPeer.on("stream", (stream) => {
        let bytes = 0;
        stream.on("data", (chunk: Buffer) => (bytes += chunk.length));
        stream.on("end", () => {
          const status = bytes > APNS_PAYLOAD_LIMIT_BYTES ? HTTP_PAYLOAD_TOO_LARGE : 200;
          answered.push(status);
          stream.respond({ ":status": status });
          stream.end(status === 200 ? undefined : JSON.stringify({ reason: "PayloadTooLarge" }));
        });
      });
      await new Promise<void>((resolve) => apnsPeer.listen(0, "127.0.0.1", resolve));
    });

    afterAll(async () => {
      for (const session of sessions) session.destroy();
      await new Promise<void>((resolve) => apnsPeer.close(() => resolve()));
    });

    it("keeps the name on the task, stores 120 whole characters of it and is pushed at the first attempt", async () => {
      const name = "🎃".repeat(5000);
      const longNamed = await newPerson(`${randomUUID()}@${`${"long".repeat(15)}.`.repeat(3)}test`);
      await runAsSystem("test", () =>
        withTransaction(pool, (client) => activateMembership(client, space.id, longNamed.userId, "editor")),
      );

      const task = await asMember(space, longNamed, "editor", () =>
        chokePoint.createItem({ databaseId: tasksDatabaseId, properties: { name, assignees: [space.editor.userId] } }),
      );

      expect(task.properties.name).toBe(name);
      expect(await assignedTo(space.editor.userId, task.id)).toEqual([
        {
          title: `${longNamed.email.slice(0, 120)} assigned you a task`,
          body: `"${"🎃".repeat(120)}" in the project Shared`,
          link: `?page=task&id=${task.id}`,
        },
      ]);

      const address = apnsPeer.address();
      if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
      const connect = http2.connect.bind(http2);
      vi.spyOn(http2, "connect").mockImplementation(() => connect(`http://127.0.0.1:${address.port}`));
      const { privateKey } = generateKeyPairSync("ec", {
        namedCurve: "prime256v1",
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
        publicKeyEncoding: { type: "spki", format: "pem" },
      });
      const { rows } = await adminPool.query<{ id: string }>(
        "SELECT id FROM notifications WHERE user_id = $1 AND source_id = $2",
        [space.editor.userId, task.id],
      );
      const [notification] = rows;
      if (!notification) throw new Error("The assignment wrote no notification");
      await fanOut(
        space.id,
        notification.id,
        {
          ...senders(),
          sendApns: (target, payload) =>
            sendApnsNotification(target, payload, {
              teamId: "team-1",
              keyId: "key-1",
              privateKey,
              topic: "com.example.app",
            }),
        },
        fridayNoon,
      );
      expect(answered).toEqual([200]);
    });
  });

  it("writes none for an assignee a write refuses", async () => {
    const before = await adminPool.query<{ n: string }>(
      "SELECT count(*) AS n FROM notifications WHERE tenant_id = $1",
      [space.id],
    );

    await expect(
      asMember(space, space.owner, "owner", () =>
        chokePoint.createItem({
          databaseId: tasksDatabaseId,
          properties: { name: "Plan", assignees: [space.outsider.userId] },
        }),
      ),
    ).rejects.toMatchObject({ code: "validation_failed" });

    const after = await adminPool.query<{ n: string }>("SELECT count(*) AS n FROM notifications WHERE tenant_id = $1", [
      space.id,
    ]);
    expect(after.rows).toEqual(before.rows);
  });
});

beforeEach(() => {
  vi.restoreAllMocks();
});
