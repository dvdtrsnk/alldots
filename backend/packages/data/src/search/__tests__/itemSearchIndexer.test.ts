import "../../domainWriteHooks.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { createChokePoint, type ChokePoint } from "../../chokePoint/chokePoint.js";
import { createItemWithClient } from "../../chokePoint/itemWrites.js";
import { createRelationWithClient } from "../../chokePoint/relationOps.js";
import { withTransaction } from "../../db/pool.js";
import { seedSystem } from "../../seed/seedSystem.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { indexItem } from "../itemSearchIndexer.js";

let admin: Pool;
let pool: Pool;
let cp: ChokePoint;
let tenant: string;

async function databaseId(moduleId: string): Promise<string> {
  const database = (await cp.listDatabases()).find((row) => row.ownerModuleId === moduleId);
  if (!database) throw new Error(`Missing database ${moduleId}`);
  return database.id;
}

async function relationProperty(moduleId: string, key: string): Promise<{ id: string; definitionId: string }> {
  const property = (await cp.listProperties(await databaseId(moduleId))).find((row) => row.key === key);
  if (!property) throw new Error(`Missing property ${moduleId}.${key}`);
  const { rows } = await pool.query<{ id: string }>(
    "SELECT id FROM relation_definitions WHERE property_id_a = $1 OR property_id_b = $1",
    [property.id],
  );
  const definition = rows[0];
  if (!definition) throw new Error(`Missing relation definition of ${moduleId}.${key}`);
  return { id: property.id, definitionId: definition.id };
}

async function createNamed(moduleId: string, name: string): Promise<string> {
  return (await cp.createItem({ databaseId: await databaseId(moduleId), properties: { name } })).id;
}

async function link(moduleId: string, key: string, callerItemId: string, targetItemId: string): Promise<void> {
  const { id } = await relationProperty(moduleId, key);
  await cp.createRelation({ relationPropertyId: id, callerItemId, targetItemId });
}

/** Rebuilds the item's search document and counts how often `word` stands in it. */
async function occurrences(client: PoolClient, itemId: string, word: string): Promise<number> {
  await indexItem(client, itemId);
  // The vector holds the document twice, once in the `czech` configuration and once in `czech_simple`.
  const { rows } = await client.query<{ positions: number }>(
    `SELECT coalesce(sum(cardinality(lexeme.positions)), 0)::int AS positions
       FROM item_search_index document, unnest(document.search_vector) lexeme
      WHERE document.item_id = $1
        AND lexeme.lexeme = ANY(tsvector_to_array(to_tsvector('czech', $2) || to_tsvector('czech_simple', $2)))`,
    [itemId, word],
  );
  const row = rows[0];
  if (!row) throw new Error("The occurrence count returned no row");
  return row.positions / 2;
}

function occurrencesOf(itemId: string, word: string): Promise<number> {
  return withTransaction(pool, (client) => occurrences(client, itemId, word));
}

interface PlanNode {
  "Relation Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  "Rows Removed by Index Recheck"?: number;
  Plans?: PlanNode[];
}

const planNode: z.ZodType<PlanNode> = z.lazy(() =>
  z.object({
    "Relation Name": z.string().optional(),
    "Actual Rows": z.number(),
    "Actual Loops": z.number(),
    "Rows Removed by Filter": z.number().optional(),
    "Rows Removed by Index Recheck": z.number().optional(),
    Plans: z.array(planNode).optional(),
  }),
);
const explained = z.tuple([z.object({ Plan: planNode })]);

/** Every row the plan read from `relation`, the ones a filter then dropped included. */
function rowsReadFrom(relation: string, node: PlanNode): number {
  const own =
    node["Relation Name"] === relation
      ? (node["Actual Rows"] + (node["Rows Removed by Filter"] ?? 0) + (node["Rows Removed by Index Recheck"] ?? 0)) *
        node["Actual Loops"]
      : 0;
  return (node.Plans ?? []).reduce((sum, child) => sum + rowsReadFrom(relation, child), own);
}

const PLANNED_TABLES = ["databases", "items", "item_relations", "properties", "relation_definitions"];

/**
 * Runs `work` in one transaction in which the tables of the query count as never analyzed. An earlier file of the
 * worker, or autovacuum after the reset, may have left statistics, so they are cleared first. The lock then keeps
 * autovacuum from analyzing the tables until the transaction ends.
 */
async function withoutStatistics(work: (client: PoolClient) => Promise<void>): Promise<void> {
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    await admin.query("SELECT pg_clear_relation_stats('public', name) FROM unnest($1::text[]) name", [PLANNED_TABLES]);
    await admin.query(
      `SELECT pg_clear_attribute_stats(schemaname::text, tablename::text, attname::text, inherited)
         FROM pg_stats WHERE schemaname = 'public' AND tablename = ANY($1::text[])`,
      [PLANNED_TABLES],
    );
    const ran = await withTransaction(pool, async (client) => {
      await client.query(
        "LOCK TABLE databases, items, item_relations, properties, relation_definitions IN SHARE UPDATE EXCLUSIVE MODE",
      );
      const { rows } = await client.query<{ analyzed: number }>(
        `SELECT count(*)::int AS analyzed FROM pg_class
          WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1::text[]) AND reltuples >= 0`,
        [PLANNED_TABLES],
      );
      if (rows[0]?.analyzed !== 0) return false;
      await work(client);
      return true;
    });
    if (ran) return;
  }
  throw new Error("Autovacuum analyzed the tables again after every attempt to clear their statistics");
}

const statement = z.tuple([z.string(), z.array(z.unknown())]);

/** Runs `work` on a view of `client` that records its statements; the pooled client itself is not patched. */
async function recordStatements(
  client: PoolClient,
  work: (recording: PoolClient) => Promise<void>,
): Promise<z.infer<typeof statement>[]> {
  const statements: z.infer<typeof statement>[] = [];
  await work(
    new Proxy(client, {
      get(target, key): unknown {
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        return (...args: unknown[]): unknown => {
          const recorded = statement.safeParse(args);
          if (key === "query" && recorded.success) statements.push(recorded.data);
          return Reflect.apply(value, target, args);
        };
      },
    }),
  );
  return statements;
}

describe("titles of linked items in the search document", () => {
  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data");
    cp = createChokePoint(pool);
  });

  beforeEach(async () => {
    await resetDatabase(admin);
    tenant = await createTestTenant(admin);
    await runInTenant(tenant, () => seedSystem(pool));
  });

  afterAll(async () => {
    await pool.end();
    await admin.end();
  });

  it("reads only the edges of the indexed item while the tables were never analyzed", async () => {
    await runInTenant(tenant, async () => {
      const projects = await databaseId("projects");
      const tasks = await databaseId("tasks");
      const taskProject = await relationProperty("tasks", "project");
      await withoutStatistics(async (client) => {
        const project = await createItemWithClient(client, { databaseId: projects, properties: { name: "Hub" } });
        const linked: string[] = [];
        for (let index = 0; index < 100; index += 1) {
          const task = await createItemWithClient(client, { databaseId: tasks, properties: { name: `Task ${index}` } });
          await createRelationWithClient(client, {
            relationPropertyId: taskProject.id,
            callerItemId: task.id,
            targetItemId: project.id,
          });
          linked.push(task.id);
        }
        const [one] = linked;
        if (one === undefined) throw new Error("No linked task");
        const { rows: edges } = await client.query<{ item: number; all: number }>(
          `SELECT count(*) FILTER (WHERE $1 IN (item_a, item_b))::int AS item, count(*)::int AS all FROM item_relations`,
          [one],
        );
        expect(edges).toEqual([{ item: 1, all: 100 }]);

        const statements = await recordStatements(client, (recording) => indexItem(recording, one));
        const [linkedTitles, ...others] = statements.filter(([text]) => text.includes("item_relations"));
        if (linkedTitles === undefined) throw new Error("indexItem ran no statement over item_relations");
        expect(others).toEqual([]);
        const [text, values] = linkedTitles;
        const { rows } = await client.query<{ "QUERY PLAN": unknown }>(
          `EXPLAIN (ANALYZE, FORMAT JSON) ${text}`,
          values,
        );
        const [{ Plan: plan }] = explained.parse(rows[0]?.["QUERY PLAN"]);
        expect(plan["Actual Rows"]).toBe(1);
        expect(rowsReadFrom("item_relations", plan)).toBe(1);
        // Lookups by id, a few per edge: the plan does not go through the tenant's hundred tasks.
        expect(rowsReadFrom("items", plan)).toBeLessThan(100);
      });
    });
  });

  it("holds the titles of items linked from either side of a relation", async () => {
    await runInTenant(tenant, async () => {
      const person = await createNamed("people", "Quillfeather");
      const project = await createNamed("projects", "Marzipan");
      await link("people", "projects", person, project);
      expect(await occurrencesOf(person, "Marzipan")).toBe(1);
      expect(await occurrencesOf(project, "Quillfeather")).toBe(1);
    });
  });

  it("holds the title of an item linked to itself once", async () => {
    await runInTenant(tenant, async () => {
      const project = await createNamed("projects", "Marzipan");
      expect(await occurrencesOf(project, "Marzipan")).toBe(1);
      const { definitionId } = await relationProperty("projects", "subprojects");
      // Raw: the project tree guard refuses an edge from a project to itself.
      await pool.query("INSERT INTO item_relations (relation_definition_id, item_a, item_b) VALUES ($1, $2, $2)", [
        definitionId,
        project,
      ]);
      // Its own title and the linked one.
      expect(await occurrencesOf(project, "Marzipan")).toBe(2);
    });
  });

  it("leaves out a trashed item", async () => {
    await runInTenant(tenant, async () => {
      const task = await createNamed("tasks", "Quillfeather");
      const project = await createNamed("projects", "Marzipan");
      await link("tasks", "project", task, project);
      expect(await occurrencesOf(task, "Marzipan")).toBe(1);
      await cp.softDeleteItem(await databaseId("projects"), project);
      expect(await occurrencesOf(task, "Marzipan")).toBe(0);
    });
  });

  it("leaves out an item of a database the reader may not see", async () => {
    const other = await createTestTenant(admin);
    await runInTenant(other, () => seedSystem(pool));
    const foreignProject = await runInTenant(other, () => createNamed("projects", "Marzipan"));
    let found: number | undefined;
    await runInTenant(tenant, async () => {
      const task = await createNamed("tasks", "Quillfeather");
      const { definitionId } = await relationProperty("tasks", "project");
      // Raw, and only until the commit: the deferred foreign key refuses an edge to another tenant's item there.
      await expect(
        withTransaction(pool, async (client) => {
          await client.query(
            "INSERT INTO item_relations (relation_definition_id, item_a, item_b) VALUES ($1, $2, $3)",
            [definitionId, foreignProject, task],
          );
          found = await occurrences(client, task, "Marzipan");
        }),
      ).rejects.toMatchObject({ code: "23503" });
    });
    expect(found).toBe(0);
  });

  it("holds a declared relation's titles and leaves out one neither declared nor to a project, person or company", async () => {
    await runInTenant(tenant, async () => {
      // Files declares `healthRecords`; Health records declares no `files`.
      const file = await createNamed("files", "Quillfeather");
      const record = await createNamed("healthRecords", "Marzipan");
      await link("files", "healthRecords", file, record);
      expect(await occurrencesOf(file, "Marzipan")).toBe(1);
      expect(await occurrencesOf(record, "Quillfeather")).toBe(0);
    });
  });
});
