import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { createTenantZeroUser, getTestPool, inTenantZero, resetDatabase } from "@alldots/data/testSupport";
import {
  ApprovalRequiredError,
  ValidationError,
  createAgentRun,
  createChokePoint,
  createViewTypeRegistry,
  decideAndEnqueueApprovalRequest,
  getApprovalRequest,
  getDatabaseByModuleId,
  isGenericOperationApprovalRequestPayload,
  seedSystem,
  withTransaction,
  type ApprovalRequest,
  type ChokePoint,
  type CollectionMetadataResolver,
  type GenericOperationApprovalRequestPayload,
} from "@alldots/data";
import { CAPABILITY_IDS, type AuthenticatedActor, type GenericOperationName } from "@alldots/shared";
import { createGenericOperationGateway, replayApprovedGenericOperation } from "../genericOperationGateway.js";

// Seeding the system databases is the slow part of this file.
const SEEDING_TEST_TIMEOUT_MS = 120_000;

const metadataResolver: CollectionMetadataResolver = {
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

const ALL_CAPABILITIES = new Set(CAPABILITY_IDS);

let pool: Pool;
let chokePoint: ChokePoint;
let projectsDatabaseId: string;
let subprojectsPropertyId: string;
let parentPropertyId: string;

type GenericRequest = ApprovalRequest & { payload: GenericOperationApprovalRequestPayload };

const gateway = () => createGenericOperationGateway(pool, metadataResolver);

function newProject(): Promise<string> {
  return chokePoint.createItem({ databaseId: projectsDatabaseId, properties: {} }).then((item) => item.id);
}

/** A run credential's actor: a run of a fresh Projects item, as the AgentTool and MCP composition roots build it. */
async function newAgent(): Promise<AuthenticatedActor> {
  const projectItemId = await newProject();
  const run = await createAgentRun(pool, { projectItemId, triggeredBy: "user", task: "project tree" });
  return { userId: run.actorUserId, runId: run.id, agentProjectItemId: projectItemId };
}

const countRequests = async (): Promise<number> =>
  (await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM approval_requests")).rows[0]?.count ?? 0;

async function parentOf(projectId: string): Promise<string | null> {
  const edges = await chokePoint.listItemRelations(projectId, parentPropertyId);
  return edges?.[0]?.targetItemId ?? null;
}

/** Invokes an approval-gated operation and returns the id of the request it raised. */
async function requestApproval(operation: GenericOperationName, actor: AuthenticatedActor, input: unknown) {
  try {
    await gateway().invoke(operation, actor, ALL_CAPABILITIES, input);
  } catch (error) {
    if (error instanceof ApprovalRequiredError) return error.details.approvalRequestId;
    throw error;
  }
  throw new Error(`Expected ${operation} to require approval`);
}

function approve(approvalRequestId: string, decidedByUserId: string) {
  return withTransaction(pool, (client) =>
    decideAndEnqueueApprovalRequest(client, { approvalRequestId, decision: "approved", decidedByUserId }),
  );
}

async function loadGeneric(requestId: string): Promise<GenericRequest> {
  const request = await getApprovalRequest(pool, requestId);
  if (!request || !isGenericOperationApprovalRequestPayload(request.payload)) {
    throw new Error("Expected a generic-operation approval request");
  }
  return { ...request, payload: request.payload };
}

async function executionStatusOf(requestId: string) {
  return (await getApprovalRequest(pool, requestId))?.executionStatus;
}

describe("an agent writing the project tree through the generic operations", () => {
  beforeAll(async () => {
    pool = getTestPool();
    chokePoint = createChokePoint(pool);
    await resetDatabase(pool);
    await inTenantZero(async () => {
      await seedSystem(pool, createViewTypeRegistry());
      await createTenantZeroUser(pool);
      const projects = await withTransaction(pool, (client) => getDatabaseByModuleId(client, "projects"));
      if (!projects) throw new Error("The Projects database was not seeded");
      projectsDatabaseId = projects.id;
      const properties = await chokePoint.listProperties(projects.id);
      const idOf = (key: string): string => {
        const property = properties.find((candidate) => candidate.key === key);
        if (!property) throw new Error(`Projects has no ${key} property`);
        return property.id;
      };
      subprojectsPropertyId = idOf("subprojects");
      parentPropertyId = idOf("parent");
    });
  }, SEEDING_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await pool.end();
  });

  it("sets, replaces and puts a parent at once, as any unflagged edge, without raising a request", () =>
    inTenantZero(async () => {
      const actor = await newAgent();
      const [first, second, child, other] = [
        await newProject(),
        await newProject(),
        await newProject(),
        await newProject(),
      ];
      const requestsBefore = await countRequests();

      await gateway().invoke("relation.set", actor, ALL_CAPABILITIES, {
        relationPropertyId: parentPropertyId,
        callerItemId: child,
        targetItemId: first,
      });
      expect(await parentOf(child)).toBe(first);
      await gateway().invoke("relation.set", actor, ALL_CAPABILITIES, {
        relationPropertyId: parentPropertyId,
        callerItemId: child,
        targetItemId: second,
      });
      expect(await parentOf(child)).toBe(second);
      await gateway().invoke("relation.put", actor, ALL_CAPABILITIES, {
        relationPropertyId: subprojectsPropertyId,
        callerItemId: first,
        targetItemId: other,
      });
      expect(await parentOf(other)).toBe(first);

      expect(await countRequests()).toBe(requestsBefore);
    }));

  it.each([
    ["relation.set", "parent"],
    ["relation.put", "parent"],
    ["relation.put", "subprojects"],
  ] as const)(
    "is refused by %s on %s with each reason of the guard, and nothing is written or requested",
    (operation, side) =>
      inTenantZero(async () => {
        const actor = await newAgent();
        const [top, middle, bottom] = [await newProject(), await newProject(), await newProject()];
        await chokePoint.setRelation({ relationPropertyId: parentPropertyId, callerItemId: middle, targetItemId: top });
        await chokePoint.setRelation({
          relationPropertyId: parentPropertyId,
          callerItemId: bottom,
          targetItemId: middle,
        });
        const system = (
          await chokePoint.createItem({ databaseId: projectsDatabaseId, properties: { systemActive: true } })
        ).id;
        const lone = await newProject();
        const requestsBefore = await countRequests();
        const attach = (parent: string, child: string) =>
          gateway().invoke(operation, actor, ALL_CAPABILITIES, {
            relationPropertyId: side === "parent" ? parentPropertyId : subprojectsPropertyId,
            callerItemId: side === "parent" ? child : parent,
            targetItemId: side === "parent" ? parent : child,
          });

        for (const [code, parent, child] of [
          ["projectParentSelf", lone, lone],
          ["projectSystemNotNestable", system, lone],
          ["projectParentCycle", bottom, top],
        ] as const) {
          const rejection = attach(parent, child);
          await expect(rejection, code).rejects.toBeInstanceOf(ValidationError);
          await expect(rejection, code).rejects.toMatchObject({ status: 400, details: { code } });
        }

        expect(await parentOf(top)).toBeNull();
        expect(await parentOf(lone)).toBeNull();
        expect(await countRequests()).toBe(requestsBefore);
      }),
  );

  it("is refused a level below the deepest by relation.set with projectDepthExceeded", () =>
    inTenantZero(async () => {
      const actor = await newAgent();
      const chain: string[] = [];
      for (let level = 0; level < 10; level += 1) {
        chain.push(await newProject());
        if (level > 0) {
          await chokePoint.setRelation({
            relationPropertyId: parentPropertyId,
            callerItemId: chain[level]!,
            targetItemId: chain[level - 1]!,
          });
        }
      }
      const extra = await newProject();
      const rejection = gateway().invoke("relation.set", actor, ALL_CAPABILITIES, {
        relationPropertyId: parentPropertyId,
        callerItemId: extra,
        targetItemId: chain.at(-1),
      });

      await expect(rejection).rejects.toMatchObject({
        status: 400,
        details: { code: "projectDepthExceeded", maxDepth: 10 },
      });
      expect(await parentOf(extra)).toBeNull();
    }));

  it("needs an approval to delete an edge, and the approved replay removes it with the guard registered", () =>
    inTenantZero(async () => {
      const actor = await newAgent();
      const [parent, child] = [await newProject(), await newProject()];
      await chokePoint.setRelation({ relationPropertyId: parentPropertyId, callerItemId: child, targetItemId: parent });

      const requestId = await requestApproval("relation.delete", actor, {
        relationPropertyId: subprojectsPropertyId,
        callerItemId: parent,
        targetItemId: child,
      });
      expect(await parentOf(child)).toBe(parent);

      await approve(requestId, actor.userId);
      expect((await replayApprovedGenericOperation(pool, await loadGeneric(requestId))).error).toBe(false);

      expect(await executionStatusOf(requestId)).toBe("succeeded");
      expect(await parentOf(child)).toBeNull();
    }));
});
