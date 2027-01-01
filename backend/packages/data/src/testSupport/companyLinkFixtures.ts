import type { Pool } from "pg";
import { CORE_TASK_NAMES, runOnce } from "@alldots/queue";
import type { ProjectTreeWorld } from "./projectTreeFixtures.js";
import { createActionRegistry } from "../scheduler/actions.js";
import { createCoreTaskList } from "../worker.js";

/** Runs the queued value-link propagations. A tenant's jobs share one lane and one `runOnce` runs one of them. */
export async function propagateValueLinks(adminPool: Pool, pool: Pool): Promise<void> {
  const name = CORE_TASK_NAMES.VALUE_LINKS_PROPAGATE;
  const handler = createCoreTaskList(pool, createActionRegistry())[name];
  if (!handler) throw new Error("The propagation handler is missing");
  for (let round = 0; round < 20; round += 1) {
    const { rows } = await adminPool.query(
      `SELECT 1 FROM graphile_worker._private_jobs job
         JOIN graphile_worker._private_tasks task ON task.id = job.task_id WHERE task.identifier = $1`,
      [name],
    );
    if (rows.length === 0) return;
    await runOnce({ pgPool: pool, taskList: { [name]: handler } });
  }
  throw new Error("Value-link propagations are still queued");
}

/** The companies the item is linked to, in whichever tenant holds the link, sorted. */
export async function companiesLinkedTo(adminPool: Pool, itemId: string): Promise<string[]> {
  const { rows } = await adminPool.query<{ id: string }>(
    `SELECT company.id FROM item_relations edge
       JOIN items company ON company.tenant_id = edge.tenant_id AND company.id <> $1
        AND company.id IN (edge.item_a, edge.item_b)
       JOIN databases d ON d.tenant_id = company.tenant_id AND d.id = company.database_id
        AND d.owner_module_id = 'companies'
      WHERE $1 IN (edge.item_a, edge.item_b)
      ORDER BY company.id`,
    [itemId],
  );
  return rows.map((row) => row.id);
}

/** A person linking a company to a file by hand, which ends the rule that fills the file's companies. */
export async function linkCompanyByHand(world: ProjectTreeWorld, fileId: string, companyId: string): Promise<void> {
  await world.run(async () => {
    const properties = await world.cp.listProperties(world.databaseId("files"));
    const companies = properties.find((property) => property.key === "companies");
    if (!companies) throw new Error("Files has no companies property");
    await world.cp.createRelation(
      { relationPropertyId: companies.id, callerItemId: fileId, targetItemId: companyId },
      { writerKind: "user" },
    );
  });
}
