import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import pg from "pg";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { PERSON_READER, type DatabaseReader } from "../agentGrants/agentDatabaseAccess.js";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { getAgentRunDetail } from "../agentRuns/agentRunDetail.js";
import { createListAgentRunsRouteHandler } from "../agentRuns/agentRunsListRouteHandler.js";
import { getAgentRun } from "../agentRuns/agentRunsStore.js";
import type { AppModuleKey } from "../appModules/appModuleCatalog.js";
import { listItemIdsInClosedScope } from "../appModules/closedItemPaths.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { withTransaction } from "../db/pool.js";
import { listInboxCards } from "../inbox/inboxCardsStore.js";
import { countOpenInboxCards } from "../inbox/openInboxCount.js";
import { createItemOriginRouteHandler } from "../inbox/inboxRouteHandlers.js";
import { listJournalEntryCards } from "../inbox/journalInboxCompute.js";
import { createJournalPeriodReadRouteHandler } from "../journal/journalRouteHandlers.js";
import { getProjectAgentSummary } from "../mcp/projectAgentSummary.js";
import {
  countPendingApprovalRequests,
  decideApprovalRequest,
  getApprovalRequestForOwner,
  listApprovalRequestsPage,
  listApprovalRequestStatesByIds,
  listApprovalRequestStatesByIdsForOwner,
  listPendingApprovalRequests,
} from "../mcp/approvalRequestsStore.js";
import { decideAndEnqueueApprovalRequest } from "../mcp/approvalDecisionAction.js";
import { listApprovalRequestsQueue, listApprovalRequestsQueuePage } from "../mcp/approvalRequestsQueue.js";
import { computeBadgeForUser, loadBadgeCounts } from "../notifications/badgeCount.js";
import { getOverviewSummary } from "../overview/overviewSummary.js";
import { badgeRefreshJobKey } from "../push/badgeRefreshEnqueue.js";
import { readSempRefContext } from "../semp/sempRefReadContext.js";
import { validateSempMessageRefs } from "../semp/sempMessageRefs.js";
import { resolveSempHistoryContexts } from "../semp/sempRefHistory.js";
import { handleNotificationFanoutTask, notificationFanoutJobKey } from "../notifications/notificationFanoutJob.js";
import { getNotificationById, listUnreadNotificationsForUser } from "../notifications/notificationsStore.js";
import { upsertWebPushSubscription } from "../push/pushSubscriptionsStore.js";
import { listSempThreads } from "../semp/sempThreadsListStore.js";
import type { PushSenders } from "../push/pushSenders.js";
import { PROCESSING_PROPOSALS_MODULE_ID } from "../seed/inboxPipelineKeys.js";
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
/** The proposal cards of the app module's data that the Inbox leaves out (see the leak matrix) and the MCP run's request. */
const HIDDEN_INBOX_CARDS = 5 + 1;
const HIDDEN_APPROVALS: readonly ApprovalRequestKey[] = [
  "item",
  "satellite",
  "relation",
  "database",
  "property",
  "relationProperty",
  "view",
  "thread",
  "mcp",
  "heartbeatProject",
  "heartbeatRule",
  "heartbeatOf",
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

interface ItemsScan {
  /** The rows the scan read over all its loops, those it filtered out too. */
  rowsRead: number;
  /** What it looks the rows up by and filters them with. */
  conditions: string;
}

/** Every scan of `items` in an `EXPLAIN (ANALYZE, FORMAT JSON)` plan. */
function itemsScans(node: unknown): ItemsScan[] {
  if (Array.isArray(node)) return node.flatMap(itemsScans);
  if (typeof node !== "object" || node === null) return [];
  const record: Record<string, unknown> = Object.fromEntries(Object.entries(node));
  const perLoop = Number(record["Actual Rows"]) + Number(record["Rows Removed by Filter"] ?? 0);
  const scan: ItemsScan = {
    rowsRead: perLoop * Number(record["Actual Loops"]),
    conditions: ["Index Cond", "Recheck Cond", "Filter"]
      .map((key) => record[key])
      .filter((condition) => typeof condition === "string")
      .join(" "),
  };
  return [
    ...(record["Relation Name"] === "items" ? [scan] : []),
    ...itemsScans(record.Plan),
    ...itemsScans(record.Plans),
  ];
}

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

  it("answers as for a missing origin for an item that stays visible when the card that created it targets the app module", async () => {
    const { closedCard } = channels.origin;
    expect(await originOf(closedCard.visibleItemId)).toMatchObject({
      status: 200,
      body: { proposalId: closedCard.proposalId, sourceText: channels.origin.sourceText },
    });
    await setRecipes(false);

    const answer = await originOf(closedCard.visibleItemId);

    expect(answer).toEqual(NOT_FOUND);
    expect(JSON.stringify(answer)).not.toContain(closedCard.proposalId);
    // A card that targets a Person is open: the origin of what it created is served, with or without the app module.
    expect(await originOf(channels.origin.visibleItemId)).toMatchObject({
      status: 200,
      body: { proposalId: channels.origin.proposalId },
    });
    await setRecipes(true);
    expect(await originOf(closedCard.visibleItemId)).toMatchObject({
      status: 200,
      body: { proposalId: closedCard.proposalId },
    });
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

  it("resolves the card of every entry of a day with the statements it takes for one entry", async () => {
    const { journal } = channels;
    const entryIds = [
      journal.closedProposedEntryId,
      journal.closedConfirmedEntryId,
      journal.openProposedEntryId,
      journal.openConfirmedEntryId,
    ];
    const statementsFor = async (ids: readonly string[]): Promise<{ statements: number; cards: number }> => {
      const spy = vi.spyOn(pg.Client.prototype, "query");
      try {
        return await inTransaction(async (client) => {
          const cardsDatabase = await getDatabaseByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID);
          if (cardsDatabase === null) throw new Error("The Processing proposals database was not seeded");
          spy.mockClear();
          const cards = await listJournalEntryCards(client, cardsDatabase.id, ids);
          return { statements: spy.mock.calls.length, cards: cards.size };
        });
      } finally {
        spy.mockRestore();
      }
    };

    const one = await statementsFor(entryIds.slice(0, 1));
    const all = await statementsFor(entryIds);

    expect(one.cards).toBe(1);
    expect(all.cards).toBe(entryIds.length);
    expect(all.statements).toBe(one.statements);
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

describe("the test of whether an app module hides an item", () => {
  const OTHER_ITEMS = 5_000;

  // No app module hides anything here, so each test has to finish every walk.
  it.each<{ name: string; send: (client: PoolClient) => Promise<unknown>; answer: unknown }>([
    {
      name: "a subpage and the items above it",
      send: (client) => listItemIdsInClosedScope(client, [recipes.subpage.id], new Set([randomUUID()])),
      answer: new Set(),
    },
    {
      name: "the items the pending approval requests name",
      send: (client) => countPendingApprovalRequests(client, { ownerUserId: world.userId, sourceKinds: null }),
      answer: 1 + HIDDEN_APPROVALS.length,
    },
  ])("looks up $name by id, not by reading the tenant's other items", async ({ send, answer }) => {
    const [text, values] = await inTransaction(async (client) => {
      const spy = vi.spyOn(client, "query");
      try {
        expect(await send(client)).toEqual(answer);
        return z.tuple([z.string(), z.array(z.unknown())]).parse(spy.mock.calls[0]);
      } finally {
        spy.mockRestore();
      }
    });

    const client = await adminPool.connect();
    let plan: unknown;
    try {
      await client.query("BEGIN");
      // Raw rows: the planner only has to see a tenant of many items, and the transaction is rolled back.
      await client.query(
        "INSERT INTO items (tenant_id, database_id, properties) SELECT $1, $2, '{}'::jsonb FROM generate_series(1, $3::int)",
        [world.tenantId, world.people.id, OTHER_ITEMS],
      );
      await client.query("ANALYZE items");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [world.tenantId]);
      await client.query("SET LOCAL ROLE alldots_data");
      // `text` is the captured production statement with its values bound as parameters; nothing is interpolated.
      const { rows } = await client.query<{ "QUERY PLAN": unknown }>(`EXPLAIN (ANALYZE, FORMAT JSON) ${text}`, values);
      plan = rows[0]?.["QUERY PLAN"];
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }

    const scans = itemsScans(plan);
    const rowsRead = scans.reduce((sum, scan) => sum + scan.rowsRead, 0);
    expect(rowsRead).toBeGreaterThan(0);
    expect(rowsRead).toBeLessThan(OTHER_ITEMS);
    // Postgres 18 looks items up by ids that the condition itself reads from a request's payload. Postgres 16, which
    // production runs, does not under row-level security and reads the whole tenant.
    expect(scans.filter((scan) => scan.conditions.includes("payload"))).toEqual([]);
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
  async function queuePageIds(status: "pending" | "decided" = "pending"): Promise<string[]> {
    const page = await read((client) =>
      listApprovalRequestsQueuePage(client, {
        ownerUserId: OWNER(),
        status,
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
    approvals: (await loadBadgeCounts(dataPool, OWNER())).pendingApprovals,
    badge: await computeBadgeForUser(dataPool, OWNER()),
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
    // The chat thread of the item request, and the chat thread of the heartbeat requests: each shows its latest.
    const shown = await chatThreadApproval();
    expect(shown).toHaveLength(2);
    expect(shown).toEqual(expect.arrayContaining([expect.stringContaining(recipes.title)]));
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

  it("leaves the decided requests of a deleted property and a deleted view out of the decided list, the queue and the reads by id", async () => {
    // The approved operations deleted what these name, so only what the requests persisted tells the database.
    const decided = sorted([channels.decided.property.id, channels.decided.view.id]);
    const states = async () => ({
      page: await pageIds("decided"),
      queue: await queuePageIds("decided"),
      owned: await ownedIds(decided),
      states: await stateIds(decided),
    });
    expect(await states()).toEqual({ page: decided, queue: decided, owned: decided, states: decided });
    await setRecipes(false);

    expect(await states()).toEqual({ page: [], queue: [], owned: [], states: [] });
    await setRecipes(true);
    expect(await states()).toEqual({ page: decided, queue: decided, owned: decided, states: decided });
  });

  describe("the run that asked", () => {
    const RUN_REQUESTS: Array<{ name: string; run: () => string; keys: readonly ApprovalRequestKey[] }> = [
      {
        name: "the run of the agent's project",
        run: () => world.agent.runId,
        keys: ["open", "item", "satellite", "relation", "database", "property", "relationProperty", "view"],
      },
      { name: "the run of an MCP client", run: () => channels.runs.mcp, keys: ["mcp"] },
      { name: "the chat run of a thread", run: () => channels.runs.thread, keys: ["thread"] },
      {
        name: "the chat run that asked for the heartbeat tools",
        run: () => channels.runs.tools,
        keys: ["heartbeatProject", "heartbeatRule", "heartbeatOf"],
      },
    ];

    async function detailOf(runId: string) {
      const run = await read((client) => getAgentRun(client, runId));
      if (run === null) throw new Error(`The run ${runId} does not exist`);
      return read((client) => getAgentRunDetail(client, run));
    }

    /** What the run's detail counts and lists: the requests of `keys` that are pending, and the two that were decided. */
    const detailOfRequests = (keys: readonly ApprovalRequestKey[], decided: boolean) => {
      const pending = keys.map((key) => channels.approvals[key].id);
      const approved = decided ? [channels.decided.property.id, channels.decided.view.id] : [];
      return {
        count: pending.length + approved.length,
        pending: pending.length,
        approved: approved.length,
        rejected: 0,
        ids: sorted([...pending, ...approved]),
      };
    };

    it.each(RUN_REQUESTS)(
      "counts and lists the requests of $name while the app module is on",
      async ({ run, keys }) => {
        const expected = detailOfRequests(keys, run() === world.agent.runId);

        const { approvals } = await detailOf(run());

        expect({ ...approvals, requestIds: sorted(approvals.requestIds) }).toEqual({
          count: expected.count,
          pending: expected.pending,
          approved: expected.approved,
          rejected: expected.rejected,
          requestIds: expected.ids,
        });
      },
    );

    it.each(RUN_REQUESTS)(
      "counts and lists no request of $name that names what the app module hides, and still says that it waits",
      async ({ run, keys }) => {
        await setRecipes(false);
        const kept = keys.filter((key) => key === "open");

        const detail = await detailOf(run());

        expect(detail.approvals).toEqual({
          count: kept.length,
          pending: kept.length,
          approved: 0,
          rejected: 0,
          requestIds: kept.map((key) => channels.approvals[key].id),
        });
        // The status names no request: a run that asked for a decision does not read as done.
        expect(detail.displayStatus).toBe("waiting_approval");
        await setRecipes(true);
        expect((await detailOf(run())).approvals.count).toBe(detailOfRequests(keys, run() === world.agent.runId).count);
      },
    );

    it("lists the runs of the project with the status of a run that waits, whether the app module is on or off", async () => {
      const statuses = async (): Promise<Record<string, string>> => {
        const answer = await inTenant(() =>
          createListAgentRunsRouteHandler(dataPool)({
            req: { url: `/api/agent-runs?projectItemId=${world.agent.projectItemId}&limit=100` },
            identity: { user: { id: world.userId, locale: "en" } },
          }),
        );
        const { rows } = z
          .object({ rows: z.array(z.object({ agentRunId: z.string(), displayStatus: z.string() })) })
          .parse(JSON.parse(JSON.stringify(answer.body)));
        return Object.fromEntries(rows.map((row) => [row.agentRunId, row.displayStatus]));
      };
      const waiting = Object.fromEntries(RUN_REQUESTS.map(({ run }) => [run(), "waiting_approval"]));

      expect(await statuses()).toMatchObject(waiting);
      await setRecipes(false);

      expect(await statuses()).toMatchObject(waiting);
    });
  });

  it("leaves the request of an MCP client's run out of the Inbox cards, their count and the Overview", async () => {
    const cards = () => read((client) => listInboxCards(client, { ownerUserId: OWNER(), locale: "en" }));
    const approvalCardIds = async (): Promise<string[]> =>
      sorted((await cards()).cards.flatMap((card) => (card.source === "approval" ? [card.cardId] : [])));
    const counts = async () => ({
      listed: (await cards()).total,
      counted: await read((client) => countOpenInboxCards(client, { ownerUserId: OWNER() })),
      overview: (await inTenant(() => getOverviewSummary(dataPool, { ownerUserId: OWNER() }))).inboxPending,
    });
    // The other runs' requests are asked in a chat, which the Inbox lists no card for.
    expect(await approvalCardIds()).toEqual([channels.approvals.mcp.id]);
    const open = await counts();
    expect(open.listed).toBe(open.counted);
    expect(open.overview).toBe(open.counted);
    await setRecipes(false);

    expect(await approvalCardIds()).toEqual([]);
    expect(await counts()).toEqual({
      listed: open.listed - HIDDEN_INBOX_CARDS,
      counted: open.counted - HIDDEN_INBOX_CARDS,
      overview: open.overview - HIDDEN_INBOX_CARDS,
    });
    await setRecipes(true);
    expect(await counts()).toEqual(open);
  });

  describe("the badge of the person", () => {
    const jobKey = (): string => badgeRefreshJobKey(OWNER());
    const jobs = async (): Promise<string[]> => {
      const { rows } = await adminPool.query<{ task_identifier: string }>(
        "SELECT task_identifier FROM graphile_worker.jobs WHERE key = $1",
        [jobKey()],
      );
      return rows.map((row) => row.task_identifier);
    };
    const dropJobs = async (): Promise<void> => {
      await adminPool.query("SELECT graphile_worker.remove_job($1)", [jobKey()]);
    };

    it.each<{ name: string; key: AppModuleKey; queued: string[] }>([
      {
        name: "is refreshed once when a switch of an app module that owns a database changes the approvals it counts",
        key: "recipes",
        queued: [CORE_TASK_NAMES.PUSH_BADGE_REFRESH],
      },
      { name: "is not refreshed by a switch of an app module that owns no database", key: "finance", queued: [] },
    ])("$name ($key)", async ({ key, queued }) => {
      await dropJobs();

      await setAppModulesForTest(dataPool, world.tenantId, { [key]: false });
      expect(await jobs()).toEqual(queued);
      await dropJobs();
      await setAppModulesForTest(dataPool, world.tenantId, { [key]: true });

      expect(await jobs()).toEqual(queued);
    });

    it("is not refreshed by a PATCH that changes no switch", async () => {
      await dropJobs();

      await setRecipes(true);

      expect(await jobs()).toEqual([]);
    });
  });

  describe("a decision that is made while the app module is on", () => {
    const LOCK_PATIENCE_MS = 10_000;
    const POLL_MS = 20;

    /**
     * Decides the request in a transaction that is held open, and rolled back by `release()` so the request stays. The
     * store's decision is used, not `decideAndEnqueueApprovalRequest`: that one also queues the badge refresh of the person,
     * a job a switch queues too, so a PATCH would wait for it whatever the decision does with the switches.
     */
    async function holdDecision(id: string) {
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let hold: (pid: number) => void = () => {};
      const held = new Promise<number>((resolve) => {
        hold = resolve;
      });
      const done = observed(async (client) => {
        expect((await decideApprovalRequest(client, id, "approved", OWNER()))?.id).toBe(id);
        const { rows } = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
        hold(rows[0]?.pid ?? 0);
        await gate;
      });
      const pid = await Promise.race([held, done]);
      if (typeof pid !== "number") throw new Error("The decision ended before it could be held");
      return { pid, release, done };
    }

    async function someoneWaitsFor(blockerPid: number): Promise<boolean> {
      const { rows } = await adminPool.query<{ waiting: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS waiting",
        [blockerPid],
      );
      return rows[0]?.waiting === true;
    }

    it("makes a PATCH that disables the app module wait for it, then leaves the request pending and hidden", async () => {
      const deciding = await holdDecision(channels.approvals.item.id);
      const patch = setRecipes(false);
      let finished = false;
      void patch.then(() => {
        finished = true;
      });
      let waiting = false;
      try {
        for (const deadline = Date.now() + LOCK_PATIENCE_MS; Date.now() < deadline && !finished && !waiting;) {
          waiting = await someoneWaitsFor(deciding.pid);
          if (!waiting) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        }
      } finally {
        deciding.release();
      }
      await Promise.all([deciding.done, patch]);

      expect(waiting).toBe(true);
      expect(await pendingIds()).toEqual(approvalIds("open"));
      await setRecipes(true);
      expect(await pendingIds()).toEqual(allApprovalIds());
    });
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

    it("sends the push of a request the job skipped only when the job is run again once the app module is on", async () => {
      const { notificationId } = channels.approvals.item;
      const jobsOf = async (): Promise<number> => {
        const { rows } = await adminPool.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM graphile_worker.jobs WHERE key = $1",
          [notificationFanoutJobKey(notificationId)],
        );
        return rows[0]?.n ?? 0;
      };
      const queued = await jobsOf();
      await setRecipes(false);
      await fanOut(notificationId);
      expect(sendWebPush).not.toHaveBeenCalled();
      await setRecipes(true);

      // Switching the app module on queues no job for the notification: the skipped push is sent when the job is run again.
      expect(await jobsOf()).toBe(queued);
      expect(sendWebPush).not.toHaveBeenCalled();
      await fanOut(notificationId);

      expect(sendWebPush).toHaveBeenCalledTimes(1);
    });
  });

  describe("a Semp reference to a request", () => {
    const refOf = (key: ApprovalRequestKey) => ({
      kind: "approvalRequest" as const,
      approvalRequestId: channels.approvals[key].id,
    });
    const readRef = (key: ApprovalRequestKey) => read((client) => readSempRefContext(client, refOf(key)));
    const validated = (keys: readonly ApprovalRequestKey[]) =>
      read((client) => validateSempMessageRefs(client, keys.map(refOf)));
    const unknownRef = () => ({ kind: "approvalRequest" as const, approvalRequestId: randomUUID() });
    /** What a send is refused with for a request that does not exist, and for one that names what the app module hides. */
    const refusal = async (run: () => Promise<unknown>): Promise<{ name: string; message: string }> => {
      try {
        await run();
      } catch (error) {
        if (error instanceof Error) return { name: error.name, message: error.message };
        throw error;
      }
      throw new Error("The references were accepted");
    };
    const historyOf = async (keys: readonly ApprovalRequestKey[]) =>
      (await read((client) => resolveSempHistoryContexts(client, [keys.map(refOf)]))).map((page) =>
        Array.isArray(page) ? page.length : -1,
      );
    const ALL: readonly ApprovalRequestKey[] = ["open", ...HIDDEN_APPROVALS];

    it("reads, validates and resolves every request while the app module is on", async () => {
      for (const key of ALL) expect(await readRef(key)).not.toBeNull();
      expect(await validated(ALL)).toEqual(ALL.map(refOf));
      expect(await historyOf(ALL)).toEqual([ALL.length]);
    });

    it("reads as a request that does not exist, is refused and is left out of the history while the app module is off", async () => {
      await setRecipes(false);

      for (const key of HIDDEN_APPROVALS) expect(await readRef(key)).toBeNull();
      expect(await readRef("open")).not.toBeNull();
      const unknown = await refusal(() => read((client) => validateSempMessageRefs(client, [unknownRef()])));
      for (const key of HIDDEN_APPROVALS) expect(await refusal(() => validated([key]))).toEqual(unknown);
      expect(await validated(["open"])).toEqual([refOf("open")]);
      expect(await historyOf(ALL)).toEqual([1]);
      await setRecipes(true);

      for (const key of HIDDEN_APPROVALS) expect(await readRef(key)).not.toBeNull();
      expect(await historyOf(ALL)).toEqual([ALL.length]);
    });
  });
});
