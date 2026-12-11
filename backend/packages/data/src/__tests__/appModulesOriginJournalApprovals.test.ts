import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { PERSON_READER, type DatabaseReader } from "../agentGrants/agentDatabaseAccess.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { withTransaction } from "../db/pool.js";
import { createItemOriginRouteHandler } from "../inbox/inboxRouteHandlers.js";
import { createJournalPeriodReadRouteHandler } from "../journal/journalRouteHandlers.js";
import { getProjectAgentSummary } from "../mcp/projectAgentSummary.js";
import {
  countPendingApprovalRequests,
  getApprovalRequestForOwner,
  listApprovalRequestsPage,
  listApprovalRequestStatesByIds,
  listApprovalRequestStatesByIdsForOwner,
  listPendingApprovalRequests,
} from "../mcp/approvalRequestsStore.js";
import { decideAndEnqueueApprovalRequest } from "../mcp/approvalDecisionAction.js";
import { listApprovalRequestsQueue, listApprovalRequestsQueuePage } from "../mcp/approvalRequestsQueue.js";
import { computeBadgeForUser, loadBadgeCounts } from "../notifications/badgeCount.js";
import { handleNotificationFanoutTask } from "../notifications/notificationFanoutJob.js";
import { getNotificationById, listUnreadNotificationsForUser } from "../notifications/notificationsStore.js";
import { upsertWebPushSubscription } from "../push/pushSubscriptionsStore.js";
import { listSempThreads } from "../semp/sempThreadsListStore.js";
import type { PushSenders } from "../push/pushSenders.js";
import { JOURNAL_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import {
  seedAppModuleLeakChannels,
  type AppModuleLeakChannels,
  type ApprovalRequestKey,
} from "../testSupport/appModuleLeakChannels.js";
import {
  seedAppModuleLeakData,
  seedAppModuleLeakWorld,
  type AppModuleLeakData,
  type AppModuleLeakWorld,
} from "../testSupport/appModuleLeakFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase, setAppModulesForTest } from "../testSupport/testDb.js";

// Three channels tell of an app module's data without reading its databases: the origin of an item a card created, the
// Inbox entries of a Journal day, and the approval requests of an agent's run. While the app module is off each answers
// as if the data did not exist, and answers as before once it is on again. The data is written through the production
// stores in a tenant of its own, on the runtime role; the switches go through `PATCH /api/app-modules`.

const SEEDING_TEST_TIMEOUT_MS = 300_000;
const FAN_OUT_AT = new Date("2026-10-16T14:00:00+02:00");
const MISSING_ORIGIN_MESSAGE = "Item origin not found";
const HIDDEN_APPROVALS: readonly ApprovalRequestKey[] = [
  "item",
  "satellite",
  "relation",
  "database",
  "property",
  "view",
  "thread",
];

let adminPool: Pool;
let dataPool: Pool;
let world: AppModuleLeakWorld;
let recipes: AppModuleLeakData;
let channels: AppModuleLeakChannels;
let chokePoint: ChokePoint;
let journalDatabaseId: string;

const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(world.tenantId, fn);
const inTransaction = <T>(fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  inTenant(() => withTransaction(dataPool, fn));

class RolledBack<T> extends Error {
  constructor(readonly value: T) {
    super("The transaction is only observed");
  }
}

/** What `fn` answers in a transaction that is rolled back, so that a write it makes is not kept. */
async function observed<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  try {
    await inTransaction(async (client) => {
      throw new RolledBack(await fn(client));
    });
  } catch (error) {
    if (error instanceof RolledBack) return error.value as T;
    throw error;
  }
  throw new Error("The transaction ended without the rollback");
}
const setRecipes = (enabled: boolean): Promise<void> =>
  setAppModulesForTest(dataPool, world.tenantId, { recipes: enabled });

beforeAll(async () => {
  adminPool = getTestPool();
  dataPool = await createRuntimeRolePool(adminPool, "alldots_data");
  await resetDatabase(adminPool);
  world = await seedAppModuleLeakWorld(adminPool, dataPool);
  recipes = await seedAppModuleLeakData(world, "recipes");
  channels = await seedAppModuleLeakChannels(world, recipes);
  chokePoint = createChokePoint(dataPool);
  journalDatabaseId = (await inTransaction((client) => getDatabaseByModuleId(client, JOURNAL_MODULE_ID)))?.id ?? "";
  expect(journalDatabaseId).not.toBe("");
}, SEEDING_TEST_TIMEOUT_MS);

afterEach(async () => {
  await setRecipes(true);
});

afterAll(async () => {
  await dataPool?.end();
  await adminPool?.end();
});

const sorted = (ids: readonly string[]): string[] => [...ids].sort();
const approvalIds = (...keys: ApprovalRequestKey[]): string[] => sorted(keys.map((key) => channels.approvals[key].id));
const allApprovalIds = (): string[] => approvalIds("open", ...HIDDEN_APPROVALS);

describe("the origin of an item", () => {
  interface Answer {
    status: number;
    body: unknown;
  }

  const originOf = async (
    id: string,
  ): Promise<Answer | { error: { status: unknown; code: unknown; message: string } }> => {
    try {
      const answer = await inTenant(() => createItemOriginRouteHandler(dataPool)({ params: { id }, body: null }));
      return { status: answer.status, body: "body" in answer ? answer.body : null };
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return {
        error: {
          status: "status" in error ? error.status : undefined,
          code: "code" in error ? error.code : undefined,
          message: error.message,
        },
      };
    }
  };

  const siblingsOf = (answer: Awaited<ReturnType<typeof originOf>>): string[] => {
    if (!("body" in answer)) throw new Error(`Expected an origin, got ${JSON.stringify(answer)}`);
    return z
      .object({ siblings: z.array(z.object({ itemId: z.string() })) })
      .parse(answer.body)
      .siblings.map((sibling) => sibling.itemId)
      .sort();
  };

  const NOT_FOUND = { error: { status: 404, code: "not_found", message: MISSING_ORIGIN_MESSAGE } };

  it("answers for the item and for the Files item of the app module, and lists them as the siblings of a Person", async () => {
    const item = await originOf(recipes.item.id);
    const filesItem = await originOf(recipes.filesItem.id);
    const holder = await originOf(channels.origin.visibleItemId);

    expect(item).toMatchObject({ status: 200, body: { proposalId: channels.origin.proposalId } });
    expect(item).toMatchObject({ body: { sourceText: channels.origin.sourceText } });
    expect(filesItem).toMatchObject({ status: 200, body: { proposalId: channels.origin.proposalId } });
    expect(siblingsOf(holder)).toEqual(sorted([recipes.item.id, recipes.filesItem.id]));
  });

  it("answers as for a missing item for an item of a closed database, and for a Files item that only it links to", async () => {
    await setRecipes(false);

    expect(await originOf(recipes.item.id)).toEqual(NOT_FOUND);
    expect(await originOf(recipes.filesItem.id)).toEqual(NOT_FOUND);
    expect(await originOf(recipes.item.id.toUpperCase())).toEqual(NOT_FOUND);
  });

  it("names no closed sibling in the origin of an item that stays visible, and the sibling labels with it", async () => {
    await setRecipes(false);

    const holder = await originOf(channels.origin.visibleItemId);

    expect(holder).toMatchObject({ status: 200, body: { proposalId: channels.origin.proposalId } });
    expect(siblingsOf(holder)).toEqual([]);
    const text = JSON.stringify(holder);
    for (const secret of [recipes.item.id, recipes.title, recipes.filesItem.id, recipes.filesTitle]) {
      expect(text).not.toContain(secret);
    }
  });

  it("answers as before once the app module is on again", async () => {
    const ids = [recipes.item.id, recipes.filesItem.id, channels.origin.visibleItemId];
    const before = await Promise.all(ids.map(originOf));
    await setRecipes(false);
    await Promise.all(ids.map(originOf));
    await setRecipes(true);

    expect(await Promise.all(ids.map(originOf))).toEqual(before);
  });
});

describe("the Inbox entries of a Journal day", () => {
  const entriesSchema = z.array(
    z.object({
      id: z.string(),
      proposalSummary: z
        .object({ targetItemName: z.string().nullable(), targetItemId: z.string().nullable() })
        .nullable(),
      openTarget: z.object({ itemId: z.string(), databaseKey: z.string().nullable() }).nullable(),
      text: z.string().nullable(),
      status: z.string().nullable(),
    }),
  );
  type Entry = z.infer<typeof entriesSchema>[number];

  const entriesById = (entries: Entry[]): Map<string, Entry> => new Map(entries.map((entry) => [entry.id, entry]));
  const parse = (value: unknown): Entry[] => entriesSchema.parse(value);

  async function routeEntries(): Promise<{ inbox: Entry[]; item: Entry[] }> {
    const answer = await inTenant(() =>
      createJournalPeriodReadRouteHandler(dataPool)({ params: { type: "day", period: channels.journal.period } }),
    );
    const body = z.object({ inbox: z.unknown(), item: z.object({ computed: z.object({ inboxItems: z.unknown() }) }) });
    const parsed = body.parse(answer.body);
    return { inbox: parse(parsed.inbox), item: parse(parsed.item.computed.inboxItems) };
  }

  const READERS: Array<{ name: string; reader: () => DatabaseReader }> = [
    { name: "the person", reader: () => PERSON_READER },
    { name: "an external client", reader: () => ({ externalClient: true }) },
    { name: "an agent's project", reader: () => world.agent.projectItemId },
  ];

  async function readerEntries(reader: DatabaseReader): Promise<Entry[][]> {
    const dayId = channels.journal.dayItemId;
    const found = await inTenant(() => chokePoint.findItem(dayId, undefined, reader));
    const listed = await inTenant(() => chokePoint.listItems(journalDatabaseId, { reader, limit: 200 }));
    const queried = await inTenant(() => chokePoint.queryDatabaseItems(journalDatabaseId, {}, undefined, reader));
    return [found, listed.items.find((item) => item.id === dayId), queried.items.find((item) => item.id === dayId)].map(
      (day) => parse(day?.computed.inboxItems),
    );
  }

  async function storedEntries(): Promise<unknown> {
    const { rows } = await adminPool.query<{ computed: Record<string, unknown> }>(
      "SELECT computed FROM items WHERE id = $1",
      [channels.journal.dayItemId],
    );
    return rows[0]?.computed.inboxItems;
  }

  function expectOpen(entries: Entry[]): void {
    const byId = entriesById(entries);
    expect(byId.get(channels.journal.closedProposedEntryId)?.proposalSummary).toMatchObject({
      targetItemName: recipes.title,
      targetItemId: recipes.item.id,
    });
    expect(byId.get(channels.journal.closedConfirmedEntryId)?.openTarget).toEqual({
      itemId: recipes.item.id,
      databaseKey: "recipes",
    });
    expect(byId.get(channels.journal.openProposedEntryId)?.proposalSummary).not.toBeNull();
    expect(byId.get(channels.journal.openConfirmedEntryId)?.openTarget).not.toBeNull();
  }

  function expectClosed(entries: Entry[]): void {
    const byId = entriesById(entries);
    for (const id of [channels.journal.closedProposedEntryId, channels.journal.closedConfirmedEntryId]) {
      const entry = byId.get(id);
      // The entry stays: it is the person's own capture, which names no app module.
      expect(entry?.text).toEqual(expect.stringContaining("entry"));
      expect(entry?.proposalSummary).toBeNull();
      expect(entry?.openTarget).toBeNull();
    }
    expect(byId.get(channels.journal.closedProposedEntryId)?.status).toBe("proposed");
    expect(byId.get(channels.journal.closedConfirmedEntryId)?.status).toBe("confirmed");
    expect(byId.get(channels.journal.openProposedEntryId)?.proposalSummary).not.toBeNull();
    expect(byId.get(channels.journal.openConfirmedEntryId)?.openTarget).not.toBeNull();
    const text = JSON.stringify(entries);
    for (const secret of [recipes.item.id, recipes.title]) expect(text).not.toContain(secret);
  }

  it("shows the proposal summary and the open target of the entries that target the app module while it is on", async () => {
    const { inbox, item } = await routeEntries();

    expectOpen(inbox);
    expectOpen(item);
    for (const { reader } of READERS) for (const entries of await readerEntries(reader())) expectOpen(entries);
  });

  it("leaves them out of the day the Journal route answers, in the list and in the item", async () => {
    await setRecipes(false);

    const { inbox, item } = await routeEntries();

    expectClosed(inbox);
    expectClosed(item);
  });

  it.each(READERS)("leaves them out of the day $name reads", async ({ reader }) => {
    await setRecipes(false);

    for (const entries of await readerEntries(reader())) expectClosed(entries);
  });

  it("keeps the cache as it was computed and shows it again once the app module is on", async () => {
    const stored = await storedEntries();
    const before = await routeEntries();
    await setRecipes(false);
    await routeEntries();

    expect(await storedEntries()).toEqual(stored);
    await setRecipes(true);

    expect(await routeEntries()).toEqual(before);
  });

  it("indexes only the text of the entries into the search document of the day, whether the app module is on or off", async () => {
    const read = async () => {
      const { rows } = await adminPool.query<{ body: string | null; vector: string }>(
        "SELECT body, search_vector::text AS vector FROM item_search_index WHERE item_id = $1",
        [channels.journal.dayItemId],
      );
      return rows[0];
    };
    const open = await read();
    await setRecipes(false);
    const closed = await read();

    expect(open?.body).toEqual(expect.stringContaining("entry"));
    expect(closed).toEqual(open);
    for (const document of [open, closed]) {
      const text = `${document?.body ?? ""} ${document?.vector ?? ""}`.toLowerCase();
      for (const secret of [recipes.item.id, recipes.title]) expect(text).not.toContain(secret.toLowerCase());
    }
  });
});

describe("the approval requests of a run", () => {
  const OWNER = (): string => world.userId;

  const read = inTransaction;

  async function pendingIds(): Promise<string[]> {
    return sorted((await read((client) => listPendingApprovalRequests(client, OWNER()))).map(({ id }) => id));
  }
  async function pageIds(status: "pending" | "decided"): Promise<string[]> {
    const page = await read((client) =>
      listApprovalRequestsPage(client, {
        ownerUserId: OWNER(),
        status,
        sourceKinds: null,
        search: null,
        order: "asc",
        cursor: null,
        limit: 50,
      }),
    );
    return sorted(page.requests.map(({ id }) => id));
  }
  async function queueIds(): Promise<string[]> {
    return sorted((await read((client) => listApprovalRequestsQueue(client, OWNER(), "en"))).map(({ id }) => id));
  }
  async function queuePageIds(): Promise<string[]> {
    const page = await read((client) =>
      listApprovalRequestsQueuePage(client, {
        ownerUserId: OWNER(),
        status: "pending",
        sourceKinds: null,
        search: null,
        order: "asc",
        cursor: null,
        limit: 50,
        locale: "en",
      }),
    );
    return sorted(page.rows.map(({ id }) => id));
  }
  const countOf = (): Promise<number> =>
    read((client) => countPendingApprovalRequests(client, { ownerUserId: OWNER(), sourceKinds: null }));
  const badgeOf = async (): Promise<{ approvals: number; badge: number }> => ({
    approvals: (await read((client) => loadBadgeCounts(client, OWNER()))).pendingApprovals,
    badge: await read((client) => computeBadgeForUser(client, OWNER())),
  });
  async function ownedIds(ids: readonly string[]): Promise<string[]> {
    const found = await Promise.all(ids.map((id) => read((client) => getApprovalRequestForOwner(client, id, OWNER()))));
    return sorted(found.flatMap((request) => (request === null ? [] : [request.id])));
  }
  async function stateIds(ids: readonly string[]): Promise<string[]> {
    const owned = await read((client) => listApprovalRequestStatesByIdsForOwner(client, ids, OWNER()));
    const any = await read((client) => listApprovalRequestStatesByIds(client, ids));
    expect(sorted(any.map(({ id }) => id))).toEqual(sorted(owned.map(({ id }) => id)));
    return sorted(owned.map(({ id }) => id));
  }
  const decide = (id: string) =>
    observed((client) =>
      decideAndEnqueueApprovalRequest(client, {
        approvalRequestId: id,
        decision: "approved",
        decidedByUserId: OWNER(),
      }),
    );
  async function unreadApprovalNotificationIds(): Promise<string[]> {
    const unread = await read((client) => listUnreadNotificationsForUser(client, OWNER()));
    return sorted(unread.filter(({ kind }) => kind === "approval_pending").map(({ id }) => id));
  }

  it("lists, queues and counts all of them while the app module is on", async () => {
    expect(await pendingIds()).toEqual(allApprovalIds());
    expect(await pageIds("pending")).toEqual(allApprovalIds());
    expect(await queueIds()).toEqual(allApprovalIds());
    expect(await queuePageIds()).toEqual(allApprovalIds());
    expect(await countOf()).toBe(allApprovalIds().length);
    expect((await badgeOf()).approvals).toBe(allApprovalIds().length);
    expect(await ownedIds(allApprovalIds())).toEqual(allApprovalIds());
    expect(await stateIds(allApprovalIds())).toEqual(allApprovalIds());
  });

  it("leaves the requests for an item, a Files item, a relation, a database, a property and a view out of the list, the queue and every count", async () => {
    await setRecipes(false);

    expect(await pendingIds()).toEqual(approvalIds("open"));
    expect(await pageIds("pending")).toEqual(approvalIds("open"));
    expect(await queueIds()).toEqual(approvalIds("open"));
    expect(await queuePageIds()).toEqual(approvalIds("open"));
    expect(await countOf()).toBe(1);
    const open = await badgeOf();
    expect(open.approvals).toBe(1);
    expect(open.badge).toBeGreaterThanOrEqual(1);
  });

  it("answers as unknown for each of them by id, in the reads, the live step states and the decision", async () => {
    await setRecipes(false);
    const hidden = HIDDEN_APPROVALS.map((key) => channels.approvals[key].id);

    expect(await ownedIds(allApprovalIds())).toEqual(approvalIds("open"));
    expect(await stateIds(allApprovalIds())).toEqual(approvalIds("open"));
    for (const id of hidden) {
      expect(await decide(id)).toBeNull();
    }
    const { rows } = await adminPool.query<{ id: string; status: string; execution_status: string }>(
      "SELECT id, status, execution_status FROM approval_requests WHERE id = ANY($1::uuid[])",
      [hidden],
    );
    expect(rows).toHaveLength(hidden.length);
    expect(rows.every((row) => row.status === "pending" && row.execution_status === "not_approved")).toBe(true);
  });

  it("keeps the requests and shows them again, decidable, once the app module is on", async () => {
    const before = { page: await pageIds("pending"), badge: await badgeOf() };
    await setRecipes(false);
    await pendingIds();
    await setRecipes(true);

    expect(await pageIds("pending")).toEqual(before.page);
    expect(await pendingIds()).toEqual(allApprovalIds());
    expect(await countOf()).toBe(allApprovalIds().length);
    expect(await badgeOf()).toEqual(before.badge);
    expect(await ownedIds(allApprovalIds())).toEqual(allApprovalIds());
    expect(await decide(channels.approvals.item.id)).toMatchObject({ outcome: "decided" });
  });

  it("leaves them out of the pending count of the project and of the pending approval of a chat thread", async () => {
    const summary = () =>
      read(
        async (client) => (await getProjectAgentSummary(client, world.agent.projectItemId)).attention.pendingApprovals,
      );
    const chatThreadApproval = async () => {
      const { rows } = await read((client) =>
        listSempThreads(client, {
          kinds: ["chat"],
          subjectInboxItemId: null,
          search: null,
          cursor: null,
          limit: 50,
          locale: "en",
        }),
      );
      return rows.flatMap((row) => (row.pendingApproval === null ? [] : [JSON.stringify(row.pendingApproval)]));
    };
    expect(await summary()).toBe(allApprovalIds().length);
    expect(await chatThreadApproval()).toEqual([expect.stringContaining(recipes.title)]);
    await setRecipes(false);

    expect(await summary()).toBe(1);
    expect(await chatThreadApproval()).toEqual([]);
  });

  it("leaves their notifications out of the unread list and the point read", async () => {
    const notificationIds = (keys: readonly ApprovalRequestKey[]) =>
      sorted(keys.map((key) => channels.approvals[key].notificationId));
    expect(await unreadApprovalNotificationIds()).toEqual(
      expect.arrayContaining(notificationIds(["open", ...HIDDEN_APPROVALS])),
    );
    await setRecipes(false);

    const unread = await unreadApprovalNotificationIds();
    expect(unread).toContain(channels.approvals.open.notificationId);
    for (const key of HIDDEN_APPROVALS) {
      const { notificationId } = channels.approvals[key];
      expect(unread).not.toContain(notificationId);
      expect(await read((client) => getNotificationById(client, notificationId))).toBeNull();
    }
    await setRecipes(true);
    for (const key of HIDDEN_APPROVALS) {
      const { notificationId } = channels.approvals[key];
      expect(await read((client) => getNotificationById(client, notificationId))).not.toBeNull();
    }
  });

  describe("the push of their notifications", () => {
    let sendWebPush: Mock<PushSenders["sendWebPush"]>;
    let senders: PushSenders & { now: () => Date };

    beforeEach(async () => {
      sendWebPush = vi.fn<PushSenders["sendWebPush"]>().mockResolvedValue({ outcome: "delivered" });
      senders = { sendWebPush, sendApns: vi.fn(), now: () => FAN_OUT_AT };
      // One registration, so a push is one call; an earlier case's registration and its deliveries are dropped.
      await adminPool.query("DELETE FROM push_deliveries WHERE tenant_id = $1", [world.tenantId]);
      await adminPool.query("DELETE FROM push_subscriptions WHERE user_id = $1", [world.userId]);
      await read((client) =>
        upsertWebPushSubscription(client, {
          userId: OWNER(),
          sessionId: null,
          endpoint: `https://push.example/${randomUUID()}`,
          p256dh: "p256dh-key",
          authSecret: "auth-secret",
        }),
      );
    });

    const fanOut = (notificationId: string) =>
      inTenant(() => handleNotificationFanoutTask(dataPool, { notificationId }, senders));

    it("sends no push for a request of a closed item or database, and sends the others", async () => {
      await setRecipes(false);

      for (const key of HIDDEN_APPROVALS) await fanOut(channels.approvals[key].notificationId);
      expect(sendWebPush).not.toHaveBeenCalled();
      await fanOut(channels.approvals.open.notificationId);

      expect(sendWebPush).toHaveBeenCalledTimes(1);
      expect(sendWebPush).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ notificationId: channels.approvals.open.notificationId, kind: "approval_pending" }),
      );
    });

    it("sends the push again for the same request once the app module is on", async () => {
      await setRecipes(false);
      await fanOut(channels.approvals.item.notificationId);
      expect(sendWebPush).not.toHaveBeenCalled();
      await setRecipes(true);

      await fanOut(channels.approvals.item.notificationId);

      expect(sendWebPush).toHaveBeenCalledTimes(1);
    });
  });
});
