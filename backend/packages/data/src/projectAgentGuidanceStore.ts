import type { Pool, PoolClient } from "pg";
import { currentActingUserId, GuidanceReferenceNotFoundError } from "@alldots/shared";
import type {
  GuidanceReferenceStore,
  ProjectAgentGuidance,
  ProjectAgentGuidanceStore,
  TransactionRunner,
} from "@alldots/shared";
import { requireAffectedRows, requireSingleRow, withTransaction } from "./db/pool.js";
import { NotFoundError } from "./errors.js";
import { getDatabaseByModuleId } from "./chokePoint/databasesStore.js";
import { getItemById } from "./chokePoint/itemsStore.js";
import { getTenantOwnerUserId, getUserById, holdSpaceOwner } from "./auth/usersStore.js";
import { PROJECTS_MODULE_ID } from "./seed/tenDatabaseKeys.js";
import { projectAgentGuidanceVersionStore } from "./projectAgentGuidanceVersionStore.js";
import { publishProjectAgentInvalidation } from "./projectAgent/projectAgentInvalidation.js";

type ProjectAgentGuidanceRow = {
  project_item_id: string;
  owner_user_id: string;
  markdown: string;
  updated_at: Date;
};

function mapRow(row: ProjectAgentGuidanceRow): ProjectAgentGuidance {
  return {
    projectItemId: row.project_item_id,
    ownerUserId: row.owner_user_id,
    markdown: row.markdown,
    updatedAt: row.updated_at.toISOString(),
  };
}

async function lockGuidance(tx: PoolClient, projectItemId: string): Promise<ProjectAgentGuidanceRow | null> {
  await projectAgentGuidanceVersionStore.lock(tx, projectItemId);
  const { rows } = await tx.query<ProjectAgentGuidanceRow>(
    `SELECT project_item_id, owner_user_id, markdown, updated_at
     FROM project_agent_guidance WHERE project_item_id = $1 FOR UPDATE`,
    [projectItemId],
  );
  return rows[0] ?? null;
}

export const projectAgentGuidanceStore: ProjectAgentGuidanceStore<PoolClient> = {
  async loadForUpdate(tx, projectItemId) {
    const row = await lockGuidance(tx, projectItemId);
    return row ? mapRow(row) : null;
  },
  async delete(tx, projectItemId) {
    const current = await lockGuidance(tx, projectItemId);
    if (!current) throw new NotFoundError(`Project agent guidance for project ${projectItemId} not found`);
    await projectAgentGuidanceVersionStore.remember(tx, projectItemId, current.updated_at);
    const result = await tx.query("DELETE FROM project_agent_guidance WHERE project_item_id = $1", [projectItemId]);
    if (result.rowCount !== 1) throw new NotFoundError(`Project agent guidance for project ${projectItemId} not found`);
    publishProjectAgentInvalidation(tx, projectItemId);
  },
  async load(tx, projectItemId) {
    const { rows } = await tx.query<ProjectAgentGuidanceRow>(
      `SELECT project_item_id, owner_user_id, markdown, updated_at
       FROM project_agent_guidance WHERE project_item_id = $1`,
      [projectItemId],
    );
    return rows[0] ? mapRow(rows[0]) : null;
  },

  async upsert(tx, row) {
    // `owner_user_id` is absent from `DO UPDATE`: an existing row keeps its owner.
    const current = await lockGuidance(tx, row.projectItemId);
    const version = await projectAgentGuidanceVersionStore.next(tx, row.projectItemId, current?.updated_at ?? null);
    const { rows } = await tx.query<ProjectAgentGuidanceRow>(
      `INSERT INTO project_agent_guidance (project_item_id, owner_user_id, markdown, updated_at, updated_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, project_item_id)
       DO UPDATE SET markdown = EXCLUDED.markdown, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by
       RETURNING project_item_id, owner_user_id, markdown, updated_at`,
      [row.projectItemId, row.ownerUserId, row.markdown, version, currentActingUserId()],
    );
    publishProjectAgentInvalidation(tx, row.projectItemId);
    return mapRow(requireSingleRow(rows, "project_agent_guidance upsert"));
  },
};

/** Who wrote the instructions last, of a row the caller holds locked. */
export async function loadGuidanceWriter(tx: PoolClient, projectItemId: string): Promise<string | null> {
  const { rows } = await tx.query<{ updated_by: string | null }>(
    "SELECT updated_by FROM project_agent_guidance WHERE project_item_id = $1",
    [projectItemId],
  );
  return requireSingleRow(rows, "project_agent_guidance writer").updated_by;
}

export async function setGuidanceWriter(tx: PoolClient, projectItemId: string, writer: string | null): Promise<void> {
  const updated = await tx.query("UPDATE project_agent_guidance SET updated_by = $2 WHERE project_item_id = $1", [
    projectItemId,
    writer,
  ]);
  requireAffectedRows(updated, "project_agent_guidance writer");
}

/** A text written by someone else that no agent reads until the owner accepts it as the project's instructions. */
export interface GuidanceProposal {
  markdown: string;
  version: string;
  byName: string | null;
}

export async function loadGuidanceProposal(tx: PoolClient, projectItemId: string): Promise<GuidanceProposal | null> {
  const { rows } = await tx.query<{
    proposed_markdown: string;
    proposed_version: Date;
    proposed_by_name: string | null;
  }>(
    `SELECT proposed_markdown, proposed_version, proposed_by_name
     FROM project_agent_guidance WHERE project_item_id = $1 AND proposed_markdown IS NOT NULL`,
    [projectItemId],
  );
  const row = rows[0];
  return row
    ? { markdown: row.proposed_markdown, version: row.proposed_version.toISOString(), byName: row.proposed_by_name }
    : null;
}

/**
 * Ends the proposed text of a row the caller holds locked and says whether it had one. The caller announces the change.
 */
export async function clearGuidanceProposal(tx: PoolClient, projectItemId: string): Promise<boolean> {
  const { rowCount } = await tx.query(
    `UPDATE project_agent_guidance SET proposed_markdown = NULL, proposed_version = NULL, proposed_by_name = NULL
     WHERE project_item_id = $1 AND proposed_markdown IS NOT NULL`,
    [projectItemId],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * `requireProjectsItem` looks the item up in the Projects database: no foreign key ties an id to one logical
 * database, and `project_agent_guidance` carries none (its rows outlive a purged project).
 */
export const guidanceReferenceStore: GuidanceReferenceStore<PoolClient> = {
  async requireProjectsItem(tx, projectItemId) {
    const database = await getDatabaseByModuleId(tx, PROJECTS_MODULE_ID);
    // A missing Projects database is an infrastructure failure, not a 400 "item not found".
    if (!database) {
      throw new Error(`Projects module database not found for module ${PROJECTS_MODULE_ID}`);
    }
    const item = await getItemById(tx, database.id, projectItemId);
    if (!item) {
      throw new GuidanceReferenceNotFoundError(`Project item ${projectItemId} not found in the Projects database`);
    }
  },

  async requireUser(tx, userId) {
    await requireTenantOwner(tx, userId);
  },

  async requireUserLocale(tx, userId) {
    return (await requireTenantOwner(tx, userId)).locale;
  },

  holdOwner: holdSpaceOwner,
};

/**
 * Resolves `userId` only when it is the current tenant's owner; anything else fails the same way, so no user outside
 * the tenant can be named owner or drift recipient.
 */
async function requireTenantOwner(tx: PoolClient, userId: string) {
  const user = await getUserById(tx, userId);
  if (!user || (await getTenantOwnerUserId(tx)) !== userId) {
    throw new GuidanceReferenceNotFoundError(`User ${userId} not found`);
  }
  return user;
}

/** Delegates to `withTransaction`, so after-commit hooks registered inside fire after the commit as usual. */
export function createPoolClientTransactionRunner(pool: Pool): TransactionRunner<PoolClient> {
  return {
    withTransaction: (options, work) => withTransaction(pool, work, { isolation: options.isolation }),
  };
}

/** Every instruction row of the tenant in scope that names `fromUserId` names `toUserId`; the instructions stay. */
export async function reassignGuidanceOwner(
  client: PoolClient,
  input: { fromUserId: string; toUserId: string },
): Promise<void> {
  await client.query("UPDATE project_agent_guidance SET owner_user_id = $2 WHERE owner_user_id = $1", [
    input.fromUserId,
    input.toUserId,
  ]);
}
