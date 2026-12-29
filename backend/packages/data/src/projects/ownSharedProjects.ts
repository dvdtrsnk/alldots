// The projects a person shares and owns, seen from their personal tenant: the ids from the moves of the projects, the
// names and statuses from each project's space.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { getTenantKind, getTenantUserId } from "../auth/usersStore.js";
import { inSharedSpace } from "../calendar/sharedEventMailSpace.js";
import { isAppModuleSatellite } from "../appModules/closedAppModuleDatabases.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getItemById } from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { listProjectDescendantIds } from "./projectTree.js";

export interface OwnSharedProject {
  spaceId: string;
  /** The space's project, the one that was shared, or one below it where the reader asks for those. */
  projectId: string;
}

export interface OwnSharedProjectEntry extends OwnSharedProject {
  name: string;
  status: string | null;
  color: string | null;
}

/**
 * The shared projects the user of the personal tenant in scope owns, oldest share first; empty in any other tenant. A
 * project counts from the move into its space until the move back, while its space is active.
 */
export async function listOwnSharedProjectIds(client: PoolClient): Promise<OwnSharedProject[]> {
  if ((await getTenantKind(client)) !== "personal") return [];
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT t.space_tenant_id, t.project_item_id
       FROM project_transfers t
       JOIN tenants s ON s.id = t.space_tenant_id AND s.kind = 'space' AND s.status = 'active'
       JOIN tenant_memberships m ON m.tenant_id = s.id AND m.user_id = t.owner_user_id
        AND m.state = 'active' AND m.role = 'owner'
      WHERE t.personal_tenant_id = app_tenant_default() AND t.direction = 'share' AND t.state IN ('settling', 'done')
        AND NOT EXISTS (SELECT 1 FROM project_transfers back
              WHERE back.space_tenant_id = t.space_tenant_id AND back.direction = 'return'
                AND back.state IN ('settling', 'done'))
      ORDER BY t.created_at, t.space_tenant_id`,
  );
  return z
    .array(z.object({ space_tenant_id: z.uuid(), project_item_id: z.uuid() }))
    .parse(rows)
    .map((row) => ({ spaceId: row.space_tenant_id, projectId: row.project_item_id }));
}

async function readSpaceProject(client: PoolClient, projectId: string) {
  const projects = await getDatabaseByModuleId(client, PROJECTS_MODULE_ID);
  const project = projects ? await getItemById(client, projects.id, projectId) : null;
  if (!project || project.deletedAt || (await isAppModuleSatellite(client, project.id))) return null;
  const { name, status, color } = project.properties;
  return {
    name: typeof name === "string" ? name : "",
    status: typeof status === "string" ? status : null,
    color: typeof color === "string" && color !== "" ? color : null,
  };
}

/**
 * The live shared projects the user of the personal tenant in scope owns, each read in its space; with `subprojects`
 * also every live project below each, in the same visit. Called with no transaction open.
 */
export async function readOwnSharedProjects(
  pool: Pool,
  { subprojects = false }: { subprojects?: boolean } = {},
): Promise<OwnSharedProjectEntry[]> {
  const { userId, shared } = await withTransaction(pool, async (client) => ({
    shared: await listOwnSharedProjectIds(client),
    userId: (await getTenantKind(client)) === "personal" ? await getTenantUserId(client) : null,
  }));
  if (userId === null) return [];
  const entries: OwnSharedProjectEntry[] = [];
  for (const project of shared) {
    const read = await inSharedSpace(pool, project.spaceId, userId, async (client) => {
      const below = subprojects ? await listProjectDescendantIds(client, project.projectId) : [];
      const found: OwnSharedProjectEntry[] = [];
      for (const projectId of [project.projectId, ...below]) {
        const entry = await readSpaceProject(client, projectId);
        if (entry) found.push({ spaceId: project.spaceId, projectId, ...entry });
      }
      return found;
    });
    entries.push(...(read ?? []));
  }
  return entries;
}
