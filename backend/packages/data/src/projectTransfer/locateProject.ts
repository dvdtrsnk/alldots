// Where the project an account request names lives: in the user's own tenant, or in the space of a shared project they
// are an active member of. The request names no tenant, so the user's are searched.
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { isAppModuleSatellite } from "../appModules/closedAppModuleDatabases.js";
import * as databasesStore from "../chokePoint/databasesStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import { NotFoundError } from "../errors.js";
import { listProjectAncestorIds } from "../projects/projectTree.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { listActiveSpaceMemberships, type MembershipRole } from "../tenancy/membershipsStore.js";
import { getSpaceProject, type SpaceProject } from "../tenancy/spaceProfilesStore.js";
import { getUserTenantBinding } from "../tenancy/tenantsStore.js";

/** A live project of the user's own tenant, its stored id and name, and the projects above it, nearest first. */
export interface OwnProject {
  kind: "own";
  tenantId: string;
  projectId: string;
  name: string;
  ancestors: readonly { id: string; name: string }[];
}

/** A live project of a shared project: the root or a subproject of it. */
export interface SharedProjectPlace {
  kind: "shared";
  spaceId: string;
  role: MembershipRole;
  root: SpaceProject;
  projectId: string;
}

export type ProjectPlace = OwnProject | SharedProjectPlace;

/** `NotFoundError` for a project the user cannot read: unknown, trashed, or in a space they are no member of. */
export async function locateProject(pool: Pool, userId: string, projectId: string): Promise<ProjectPlace> {
  const binding = await getUserTenantBinding(pool, userId);
  if (!binding) throw new NotFoundError("Project not found", { projectId });
  const own = await runInTenant(binding.tenantId, () =>
    withTransaction(pool, (client) => readOwnProject(client, binding.tenantId, projectId)),
  );
  if (own) return own;
  for (const membership of await listActiveSpaceMemberships(pool, userId)) {
    const found = await runInTenant(membership.tenantId, () =>
      withTransaction(pool, async (client) => {
        const root = await getSpaceProject(client);
        const project = root && (await readProject(client, projectId));
        return project ? { root, projectId: project.id } : null;
      }),
    );
    if (found) return { kind: "shared", spaceId: membership.tenantId, role: membership.role, ...found };
  }
  throw new NotFoundError("Project not found", { projectId });
}

async function readOwnProject(client: PoolClient, tenantId: string, projectId: string): Promise<OwnProject | null> {
  const project = await readProject(client, projectId);
  if (!project) return null;
  const ancestors = [];
  for (const id of await listProjectAncestorIds(client, project.id)) {
    const ancestor = await readProject(client, id);
    if (ancestor) ancestors.push(ancestor);
  }
  return { kind: "own", tenantId, projectId: project.id, name: project.name, ancestors };
}

/** A live project of the tenant in scope by its id, unless a disabled app module hides it; `name` is the empty string for one without. */
async function readProject(client: PoolClient, projectId: string): Promise<{ id: string; name: string } | null> {
  const projects = await databasesStore.getDatabaseByModuleId(client, PROJECTS_MODULE_ID);
  const project = projects ? await itemsStore.getItemById(client, projects.id, projectId) : null;
  if (!project || project.deletedAt || (await isAppModuleSatellite(client, project.id))) return null;
  const { name } = project.properties;
  return { id: project.id, name: typeof name === "string" ? name : "" };
}
