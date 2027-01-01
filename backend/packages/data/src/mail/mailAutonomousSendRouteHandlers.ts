import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { withTransaction } from "../db/pool.js";
import { projectCapabilities } from "../manifest/projectCapabilities.js";

const projectRow = z.object({ id: z.uuid(), name: z.string(), properties: z.record(z.string(), z.unknown()) });

/**
 * Live projects whose permission manifest grants `capabilities.email.send.autonomous`, decided by
 * `projectCapabilities`, which the manifest of an agent run uses. No send consults this grant yet: every agent
 * send needs approval. Read only; runs in the caller's tenant transaction.
 */
export async function listAutonomousSendProjects(client: PoolClient): Promise<{ projectId: string; name: string }[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT i.id, COALESCE(i.properties->>'name', '') AS name, i.properties
       FROM items i JOIN databases d ON d.id = i.database_id AND d.tenant_id = i.tenant_id
      WHERE i.tenant_id = app_tenant_default() AND d.system AND d.owner_module_id = 'projects'
        AND i.deleted_at IS NULL
      ORDER BY name, i.id`,
  );
  return z
    .array(projectRow)
    .parse(rows)
    .filter((project) => projectCapabilities(project.properties).email.send.autonomous)
    .map((project) => ({ projectId: project.id, name: project.name }));
}

/** `GET /api/mail/autonomous-send-projects`. */
export function createMailAutonomousSendProjectsRouteHandler(pool: Pool) {
  return async () => ({
    status: 200,
    body: await withTransaction(pool, (client) => listAutonomousSendProjects(client)),
  });
}
