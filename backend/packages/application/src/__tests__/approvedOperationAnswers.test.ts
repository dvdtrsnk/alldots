import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { createTenantZeroUser, getTestPool, inTenantZero, resetDatabase } from "@alldots/data/testSupport";
import {
  ApprovalRequiredError,
  createAgentRun,
  createChokePoint,
  conflictResourceShownTo,
  createViewTypeRegistry,
  decideAndEnqueueApprovalRequest,
  getApprovalRequest,
  getDatabaseByModuleId,
  insertValueLink,
  isGenericOperationApprovalRequestPayload,
  recomputeRollupCell,
  seedSystem,
  SYSTEM_WRITER,
  withTransaction,
  type ChokePoint,
  type CollectionMetadataResolver,
  type DatabaseRow,
  type PropertyRow,
} from "@alldots/data";
import {
  CAPABILITY_IDS,
  type AuthenticatedActor,
  type GenericOperationName,
  type InputByOperation,
} from "@alldots/shared";
import { createGenericOperationGateway, replayApprovedGenericOperation } from "../genericOperationGateway.js";

// The stored result of an approved operation is what the project that asked may read.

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
const HIDDEN_ROLLUP = { value: null, hidden: true };
const SEEDING_TIMEOUT_MS = 120_000;

let pool: Pool;
let cp: ChokePoint;
let health: DatabaseRow;
let projects: DatabaseRow;
let cases: DatabaseRow;
let rollup: PropertyRow;
let relationPropertyId: string;
let diagnosisId: string;

/** A case linked to the diagnosis, whose `note` follows another case. */
async function caseItem(): Promise<{ id: string; sourceId: string }> {
  const source = await cp.createItem({ databaseId: cases.id, properties: { note: "followed" } });
  const item = await cp.createItem({ databaseId: cases.id, properties: { note: "followed" } });
  await cp.createRelation({ relationPropertyId, callerItemId: item.id, targetItemId: diagnosisId }, SYSTEM_WRITER);
  await recomputeRollupCell(pool, rollup.id, item.id);
  await withTransaction(pool, (client) =>
    insertValueLink(client, {
      itemId: item.id,
      propertyKey: "note",
      ruleKey: "test",
      sources: [{ kind: "item", sourceItemId: source.id, sourcePropertyKey: "note" }],
    }),
  );
  return { id: item.id, sourceId: source.id };
}

async function versionOf(itemId: string): Promise<string> {
  const item = await cp.findItem(itemId);
  if (!item) throw new Error("Item not found");
  return item.version;
}

async function agent(grant: boolean): Promise<AuthenticatedActor> {
  const projectItemId = (await cp.createItem({ databaseId: projects.id, properties: {} })).id;
  const run = await createAgentRun(pool, { projectItemId, triggeredBy: "user", task: "tidy cases" });
  if (grant) {
    // The user-only admin store is not exported from `@alldots/data`, so the fixture writes the decision directly.
    await withTransaction(pool, (client) =>
      client.query("INSERT INTO agent_database_grants (project_item_id, database_id, access) VALUES ($1, $2, 'read')", [
        projectItemId,
        health.id,
      ]),
    );
  }
  return { userId: run.actorUserId, runId: run.id, agentProjectItemId: projectItemId };
}

/** Asks, lets `between` happen, approves and replays. */
async function approve<K extends GenericOperationName>(
  operation: K,
  actor: AuthenticatedActor,
  input: InputByOperation[K],
  between: () => Promise<unknown> = async () => undefined,
): Promise<unknown> {
  const gateway = createGenericOperationGateway(pool, metadataResolver);
  const outcome = await gateway.invoke(operation, actor, ALL_CAPABILITIES, input).catch((error: unknown) => error);
  if (!(outcome instanceof ApprovalRequiredError)) throw new Error("Expected an approval", { cause: outcome });
  const id = outcome.details.approvalRequestId;
  await between();
  await withTransaction(pool, (client) =>
    decideAndEnqueueApprovalRequest(client, {
      approvalRequestId: id,
      decision: "approved",
      decidedByUserId: actor.userId,
    }),
  );
  const stored = await getApprovalRequest(pool, id);
  if (!stored || !isGenericOperationApprovalRequestPayload(stored.payload)) throw new Error("Expected generic request");
  const executed = await replayApprovedGenericOperation(pool, { ...stored, payload: stored.payload });
  return JSON.parse(executed.result);
}

describe("the result of an approved operation", () => {
  beforeAll(async () => {
    pool = getTestPool();
    cp = createChokePoint(pool);
    await resetDatabase(pool);
    await inTenantZero(async () => {
      await seedSystem(pool, createViewTypeRegistry());
      await createTenantZeroUser(pool);
      const found = await withTransaction(pool, (client) => getDatabaseByModuleId(client, "healthRecords"));
      if (!found) throw new Error("Health records is missing");
      health = found;
      const projectsDatabase = await withTransaction(pool, (client) => getDatabaseByModuleId(client, "projects"));
      if (!projectsDatabase) throw new Error("Projects is missing");
      projects = projectsDatabase;
      cases = await cp.createDatabase({ name: "Cases" });
      await cp.createProperty({ databaseId: cases.id, key: "note", name: "Note", type: "text" });
      const { property } = await cp.createRelationProperty({
        sourceDatabaseId: cases.id,
        key: "records",
        name: "Records",
        targetDatabaseId: health.id,
        cardinality: "many_to_many",
      });
      relationPropertyId = property.id;
      rollup = await cp.createProperty({
        databaseId: cases.id,
        key: "recordCount",
        name: "Record count",
        type: "rollup",
        config: { relationPropertyKey: "records", aggregation: "count" },
      });
      diagnosisId = (await cp.createItem({ databaseId: health.id, properties: { name: "Private diagnosis" } })).id;
    });
  }, SEEDING_TIMEOUT_MS);

  afterAll(async () => {
    await pool?.end();
  });

  const operations = [
    {
      name: "item.delete",
      run: (actor: AuthenticatedActor, id: string) => approve("item.delete", actor, { itemId: id }),
    },
    {
      name: "item.patch ending a value link",
      run: async (actor: AuthenticatedActor, id: string) =>
        approve("item.patch", actor, { itemId: id, ifVersion: await versionOf(id), properties: { note: "own" } }),
    },
  ];

  it.each(operations)("hides a rollup the project may not read in the result of $name", ({ run }) =>
    inTenantZero(async () => {
      const closed = await caseItem();
      const open = await caseItem();
      expect(await run(await agent(false), closed.id)).toMatchObject({
        result: { computed: { [rollup.key]: HIDDEN_ROLLUP } },
      });
      expect(await run(await agent(true), open.id)).toMatchObject({ result: { computed: { [rollup.key]: 1 } } });
    }),
  );

  it.each([
    { grant: false, expected: HIDDEN_ROLLUP },
    { grant: true, expected: 1 },
  ])("shows the item of a conflict as the project may read it (grant: $grant)", ({ grant, expected }) =>
    inTenantZero(async () => {
      const item = await caseItem();
      const patch = { itemId: item.id, ifVersion: await versionOf(item.id), properties: { note: "own" } };
      const stored = await approve("item.patch", await agent(grant), patch, () =>
        cp.updateItem({ databaseId: cases.id, itemId: item.id, propertiesPatch: { note: "changed" } }),
      );
      expect(stored).toMatchObject({
        error: { details: { currentResource: { item: { computed: { [rollup.key]: expected } } } } },
      });
    }),
  );

  it.each([{ grant: false }, { grant: true }])(
    "leaves out a conflict row of a database the project may not read (grant: $grant)",
    ({ grant }) =>
      inTenantZero(async () => {
        const item = await caseItem();
        const actor = await agent(grant);
        const [own, diagnosis] = await Promise.all([cp.findItem(item.id), cp.findItem(diagnosisId)]);
        const shown = await withTransaction(pool, (client) =>
          conflictResourceShownTo(client, actor.agentProjectItemId!, {
            item: own,
            caller: diagnosis,
            target: own,
            key: "records",
          }),
        );
        const hidden = { computed: { [rollup.key]: grant ? 1 : HIDDEN_ROLLUP } };
        expect(shown).toMatchObject({ item: hidden, target: hidden, key: "records" });
        if (grant) expect(shown).toMatchObject({ caller: { id: diagnosisId } });
        else expect(shown).not.toHaveProperty("caller");
      }),
  );
});
