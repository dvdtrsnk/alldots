import type { CollectionMetadataResolver } from "@alldots/data";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import {
  createTenantZeroUser,
  getTenantZeroId,
  getTestPool,
  inTenantZero,
  registerRelationEdgeDeleteHook,
  resetDatabase,
} from "@alldots/data/testSupport";
import {
  FakeCalendarProvider,
  remoteEvent,
  runAccountSyncPass,
  syncAccountCalendars,
} from "@alldots/data/testSupport/accountCalendarFixture";
import { runOnce } from "@alldots/queue";
import * as data from "@alldots/data";
import {
  createAgentRun,
  createChokePoint,
  createCoreTaskList,
  createViewTypeRegistry,
  decideAndEnqueueApprovalRequest,
  getApprovalRequest,
  getDatabaseByModuleId,
  insertValueLink,
  isGenericOperationApprovalRequestPayload,
  setInvalidationHook,
  type InvalidationEvent,
  seedSystem,
  withTransaction,
  type ApprovalRequiredError,
  type ChokePoint,
  type WriterIdentity,
} from "@alldots/data";
import { CAPABILITY_IDS, type AuthenticatedActor } from "@alldots/shared";
import { createGenericOperationGateway, replayApprovedGenericOperation } from "../genericOperationGateway.js";

const testMetadataResolver: CollectionMetadataResolver = {
  resolve: () => ({
    icon: null,
    color: null,
    overviewOrder: null,
    switcherOrder: null,
    clientVisible: true,
    overviewHidden: false,
  }),
  collectionFilter: () => undefined,
  overviewHideable: () => false,
};

// The approved-operation executor calls these two data-layer functions by name; wrapping them
// (still running the real implementation) records the writer it passes.
vi.mock("@alldots/data", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@alldots/data")>();
  return {
    ...actual,
    itemDeleteWithClient: vi.fn(actual.itemDeleteWithClient),
    deleteRelationWithClient: vi.fn(actual.deleteRelationWithClient),
  };
});

const ALL_CAPABILITIES = new Set(CAPABILITY_IDS);

let pool: Pool;
let chokePoint: ChokePoint;
// Hooks cannot be unregistered; this recorder is emptied before each test.
const edgeDeletesBy: WriterIdentity[] = [];
registerRelationEdgeDeleteHook(async (context) => {
  edgeDeletesBy.push(context.writer);
});

async function makeAgentActor(): Promise<AuthenticatedActor> {
  const projects = await withTransaction(pool, (client) => getDatabaseByModuleId(client, "projects"));
  const projectItemId = (await chokePoint.createItem({ databaseId: projects!.id, properties: {} })).id;
  const run = await createAgentRun(pool, { projectItemId, triggeredBy: "user", task: "approved delete" });
  return { userId: run.actorUserId, runId: run.id, agentProjectItemId: projectItemId };
}

/** Requests a destructive operation as the agent and approves the queued request. */
async function approve(operation: "item.delete" | "relation.delete", actor: AuthenticatedActor, input: unknown) {
  let requestId = "";
  try {
    await createGenericOperationGateway(pool, testMetadataResolver).invoke(operation, actor, ALL_CAPABILITIES, input);
    expect.unreachable("expected ApprovalRequiredError");
  } catch (err) {
    requestId = (err as ApprovalRequiredError).details.approvalRequestId;
  }
  await inTenantZero(() =>
    withTransaction(pool, (client) =>
      decideAndEnqueueApprovalRequest(client, {
        approvalRequestId: requestId,
        decision: "approved",
        decidedByUserId: actor.userId,
      }),
    ),
  );
  return requestId;
}

describe("approved destructive operations write as the requesting agent (issue #1415)", () => {
  beforeEach(async () => {
    pool ??= getTestPool();
    chokePoint ??= createChokePoint(pool);
    vi.mocked(data.itemDeleteWithClient).mockClear();
    vi.mocked(data.deleteRelationWithClient).mockClear();
    edgeDeletesBy.length = 0;
    await resetDatabase(pool);
    await seedSystem(pool, createViewTypeRegistry());
    await createTenantZeroUser(pool);
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("the approvalExecute job executes an approved item.delete with agent, the request's run id and project, and its user", async () => {
    // The queue worker runs as the system scope, which cannot be entered from inside a tenant.
    const { item, actor, requestId } = await inTenantZero(async () => {
      const database = await chokePoint.createDatabase({ name: "Approved delete" });
      const item = await chokePoint.createItem({ databaseId: database.id, properties: {} });
      const actor = await makeAgentActor();
      const requestId = await approve("item.delete", actor, { itemId: item.id });
      return { item, actor, requestId };
    });

    // Only the trailing replay slot matters; the other positional parameters default sensibly.
    const taskList = createCoreTaskList(
      pool,
      new Map(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      replayApprovedGenericOperation,
    );
    await runOnce({ pgPool: pool, taskList });

    await inTenantZero(async () => {
      const request = await getApprovalRequest(pool, requestId);
      expect(data.itemDeleteWithClient).toHaveBeenCalledTimes(1);
      expect(vi.mocked(data.itemDeleteWithClient).mock.calls[0]?.[3]).toMatchObject({
        writer: {
          writerKind: "agent",
          agentRunId: request!.agentRunId,
          agentProjectItemId: actor.agentProjectItemId,
          onBehalfOfUserId: actor.userId,
        },
      });
      expect(request?.executionStatus).toBe("succeeded");
      expect(await chokePoint.findItem(item.id)).toBeNull();
    });
  });

  it("an approved item.delete of a provider's exception stores its day on the trashed item and records one push", async () => {
    const tenantId = getTenantZeroId();
    const actor = await inTenantZero(makeAgentActor);
    const fake = new FakeCalendarProvider();
    fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "work", color: null, readOnly: false, ctag: null });
    const weekly = {
      name: "Weekly",
      timeFrom: "09:00",
      timeTo: "09:30",
      timeZone: "Europe/Prague",
    };
    fake.putEvent(
      "work",
      remoteEvent("weekly", { ...weekly, date: "2027-01-06", recurrenceRule: "FREQ=WEEKLY;BYDAY=WE" }),
    );
    fake.putEvent(
      "work",
      remoteEvent(
        "weekly-moved",
        { ...weekly, date: "2027-01-13", timeFrom: "14:00", timeTo: "14:30", recurrenceId: "2027-01-13T09:00" },
        { seriesRemoteId: "weekly" },
      ),
    );
    const accountId = await syncAccountCalendars(pool, tenantId, actor.userId, fake);
    await runAccountSyncPass(pool, tenantId, accountId, fake);
    const readItem = async () => {
      const { rows } = await pool.query<{ id: string; day: string | null; deleted: boolean; version: string }>(
        `SELECT id, properties->>'occurrenceDate' AS day, deleted_at IS NOT NULL AS deleted, version
           FROM items WHERE tenant_id = $1 AND properties->>'recurrenceId' = '2027-01-13T09:00'`,
        [tenantId],
      );
      return rows[0]!;
    };
    const before = await readItem();
    expect(before).toMatchObject({ day: null, deleted: false });

    await inTenantZero(async () => {
      const requestId = await approve("item.delete", actor, { itemId: before.id });
      const request = await getApprovalRequest(pool, requestId);
      if (!request || !isGenericOperationApprovalRequestPayload(request.payload)) {
        throw new Error("Missing generic approval request");
      }
      expect(await replayApprovedGenericOperation(pool, { ...request, payload: request.payload })).toMatchObject({
        error: false,
      });
    });

    expect(await readItem()).toEqual({ ...before, day: "2027-01-13", deleted: true });
    const { rows: pushes } = await pool.query(
      `SELECT operation, status, desired_revision::int AS revision FROM calendar_event_push_state
        WHERE tenant_id = $1`,
      [tenantId],
    );
    expect(pushes).toEqual([{ operation: "delete", status: "pending", revision: 1 }]);
  });

  it("rolls back a linked approved relation deletion without publishing an invalidation", async () => {
    await inTenantZero(async () => {
      const a = await chokePoint.createDatabase({ name: "Rollback A" });
      const b = await chokePoint.createDatabase({ name: "Rollback B" });
      const { property } = await chokePoint.createRelationProperty({
        sourceDatabaseId: a.id,
        key: "bs",
        name: "Bs",
        targetDatabaseId: b.id,
      });
      const itemA = await chokePoint.createItem({ databaseId: a.id, properties: {} });
      const itemB = await chokePoint.createItem({ databaseId: b.id, properties: {} });
      const input = { relationPropertyId: property.id, callerItemId: itemA.id, targetItemId: itemB.id };
      const edge = await chokePoint.createRelation({ ...input, metadata: { note: "original" } });
      const readEdge = () =>
        pool.query<{ id: string; item_a: string; item_b: string; metadata: unknown }>(
          "SELECT id, item_a, item_b, metadata FROM item_relations WHERE id = $1",
          [edge.id],
        );
      const beforeEdge = (await readEdge()).rows;
      expect(beforeEdge).toEqual([expect.objectContaining({ id: edge.id, metadata: { note: "original" } })]);
      await withTransaction(pool, (client) =>
        insertValueLink(client, {
          itemId: itemA.id,
          propertyKey: "bs",
          ruleKey: "test",
          sources: [],
        }),
      );
      const actor = await makeAgentActor();
      const requestId = await approve("relation.delete", actor, input);
      const request = await getApprovalRequest(pool, requestId);
      if (!request || !isGenericOperationApprovalRequestPayload(request.payload)) {
        throw new Error("Missing generic approval request");
      }
      const genericRequest = { ...request, payload: request.payload };
      const actual = await vi.importActual<typeof import("@alldots/data")>("@alldots/data");
      const failure = new Error("forced post-delete failure");
      vi.mocked(data.deleteRelationWithClient).mockImplementationOnce(async (...args) => {
        await actual.deleteRelationWithClient(...args);
        throw failure;
      });
      const events: InvalidationEvent[] = [];
      setInvalidationHook((event) => events.push(event));
      try {
        await expect(replayApprovedGenericOperation(pool, genericRequest)).rejects.toBe(failure);
        expect(events.filter((event) => event.scope === "item" && event.itemId === itemA.id)).toEqual([]);
        expect((await readEdge()).rows).toEqual(beforeEdge);
        expect((await chokePoint.getValueLinksForItems([itemA.id])).get(itemA.id)?.bs).toMatchObject({
          valueKind: "inherited",
          brokenBy: null,
        });
      } finally {
        setInvalidationHook(() => {});
      }
    });
  });

  it("an approved relation.delete executes with agent, the request's run id and project, and its user", async () => {
    await inTenantZero(async () => {
      const a = await chokePoint.createDatabase({ name: "A" });
      const b = await chokePoint.createDatabase({ name: "B" });
      const { property } = await chokePoint.createRelationProperty({
        sourceDatabaseId: a.id,
        key: "bs",
        name: "Bs",
        targetDatabaseId: b.id,
      });
      const itemA = await chokePoint.createItem({ databaseId: a.id, properties: {} });
      const itemB = await chokePoint.createItem({ databaseId: b.id, properties: {} });
      const input = { relationPropertyId: property.id, callerItemId: itemA.id, targetItemId: itemB.id };
      await chokePoint.createRelation(input);
      await withTransaction(pool, (client) =>
        insertValueLink(client, { itemId: itemA.id, propertyKey: "bs", ruleKey: "test", sources: [] }),
      );
      const actor = await makeAgentActor();
      const requestId = await approve("relation.delete", actor, input);
      const request = await getApprovalRequest(pool, requestId);
      if (!request || !isGenericOperationApprovalRequestPayload(request.payload)) {
        throw new Error("Missing generic approval request");
      }
      const genericRequest = { ...request, payload: request.payload };

      const events: InvalidationEvent[] = [];
      setInvalidationHook((event) => events.push(event));
      try {
        const outcome = await replayApprovedGenericOperation(pool, genericRequest);
        expect(outcome.error).toBe(false);
        expect(events.filter((event) => event.scope === "item" && event.itemId === itemA.id)).toEqual([
          expect.objectContaining({ userId: actor.userId }),
        ]);
      } finally {
        setInvalidationHook(() => {});
      }

      const expected: WriterIdentity = {
        writerKind: "agent",
        agentRunId: request.agentRunId,
        agentProjectItemId: actor.agentProjectItemId,
        onBehalfOfUserId: actor.userId,
      };
      expect(vi.mocked(data.deleteRelationWithClient).mock.calls[0]?.[3]).toEqual(expected);
      // The edge-delete hook is what a consumer observes: it sees the agent and the request's run id.
      expect(edgeDeletesBy).toEqual([expected]);
    });
  });
});
