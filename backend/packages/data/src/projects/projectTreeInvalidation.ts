// The realtime announcements a project's ancestors need. A project's related collections count what lies in its
// subtree (`chokePoint/relatedOps.ts`), computed at read time and stored nowhere, so a change below a project changes
// the answer of every project above it without writing a row of any of them. The write announces the projects the edge
// names itself (`announceRelation` in `chokePoint/relationOps.ts`); these hooks add their ancestors.
//
// The events are thin `relation` invalidations of the ancestor, the kind its own edges announce: they carry no
// `updatedAt`, so a client cannot discard one as a stale echo of an item that did not change, and it refetches the
// related collections. No ancestor row is written, so no item version or `updatedAt` moves.
import type { PoolClient } from "pg";
import type { ItemDeleteHook, ItemRestoreHook, RelationEdgeChangedHook } from "../chokePoint/hooks.js";
import { runAfterCommitKeyed } from "../db/pool.js";
import { notifyInvalidation } from "../realtimeHook.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { listProjectAncestorIds, lockProjectTreeShared, PROJECT_SUBPROJECTS_KEY } from "./projectTree.js";

/** One event survives per ancestor, property key and counterpart database in a transaction, the last registered. */
const PROJECT_TREE_INVALIDATION_NAMESPACE = Symbol("project tree invalidation");

interface ProjectEndRow {
  own_database_id: string;
  own_is_a: boolean;
  project_database_id: string;
  project_property_key: string | null;
}

/**
 * Per property of the definition that points at the Projects database, the project end of an edge: `own_is_a` says
 * the property is side A, so the project is `item_b`. `project_property_key` is the property on the project's side, or
 * null for a one-way relation. `Projects.subprojects` is left out: a project's collections never list its parent, so a
 * change of an edge above it does not change them.
 */
const PROJECT_ENDS_SQL = `
  SELECT p.database_id::text AS own_database_id,
         (rd.property_id_a = p.id) AS own_is_a,
         target.id::text AS project_database_id,
         other.key AS project_property_key
  FROM relation_definitions rd
  JOIN properties p ON p.tenant_id = rd.tenant_id AND p.id IN (rd.property_id_a, rd.property_id_b)
    AND p.type = 'relation'
  JOIN databases target ON target.tenant_id = p.tenant_id AND target.id::text = p.config ->> 'targetDatabaseId'
    AND target.system AND target.owner_module_id = $2
  LEFT JOIN properties other ON other.tenant_id = rd.tenant_id AND other.id IN (rd.property_id_a, rd.property_id_b)
    AND other.id <> p.id
  WHERE rd.tenant_id = app_tenant_default() AND rd.id = $1
    AND NOT (p.database_id = target.id AND p.key = $3)`;

interface AncestorAnnouncement {
  /** The Projects database. */
  projectDatabaseId: string;
  /** The database at the other end of the edge that changed. */
  counterpartDatabaseId: string;
  propertyKey: string | null;
  op: "put" | "delete";
}

/** Queues the events for `ancestorIds`; they go out after the transaction commits and never for one that rolls back. */
function announceAncestors(
  client: PoolClient,
  ancestorIds: readonly string[],
  announcement: AncestorAnnouncement,
): void {
  const { projectDatabaseId, counterpartDatabaseId, propertyKey, op } = announcement;
  for (const itemId of ancestorIds) {
    runAfterCommitKeyed(
      client,
      PROJECT_TREE_INVALIDATION_NAMESPACE,
      JSON.stringify([itemId, propertyKey, counterpartDatabaseId]),
      () =>
        notifyInvalidation({
          scope: "relation",
          databaseId: projectDatabaseId,
          counterpartDatabaseId,
          itemId,
          propertyKey,
          op,
        }),
    );
  }
}

/**
 * The live ancestors of `projectId`, read under the tree lock in shared mode, which the transaction then holds to its
 * end. A move of a project takes the lock exclusively and commits before it announces, so the writer that reads here
 * either sees the chain the move left, or the move waits until the writer committed: in both cases the record, or the
 * trashed project, is committed when the ancestors it names refetch their collections. Read without the lock, a move
 * that commits between the read and the writer's commit would announce an ancestor the writer never names, to a client
 * that refetches before the record is visible, and the ancestor would keep its old counts until its next event.
 *
 * A transaction that holds the lock exclusively already (it wrote an edge of the tree) is granted it at once. One that
 * writes a content edge before an edge of the tree holds it shared and asks for it exclusive; two such writers, or one
 * and a move, can wait for each other. Postgres then fails one with a deadlock (`40P01`), which an API write retries
 * (`retryingTransientConflicts`).
 */
async function listAncestorsUnderTreeLock(client: PoolClient, projectId: string): Promise<string[]> {
  await lockProjectTreeShared(client);
  return listProjectAncestorIds(client, projectId);
}

/**
 * An edge created or removed between a project and another record, or between two projects, changes the collections of
 * the ancestors of the project it reaches: a content item moved from project C to D changes those of C, D and their
 * ancestors, a project moved from parent P_old to P_new those of P_old, P_new and their ancestors (the project that
 * moves keeps its own). A metadata update and a repeated create change no collection and announce nothing.
 *
 * The ancestors are read in the writer's transaction under the tree lock (`listAncestorsUnderTreeLock`), for an edge of
 * the tree and for any other edge alike.
 */
export const projectTreeEdgeChangedHook: RelationEdgeChangedHook = async ({
  client,
  op,
  repeated,
  relationDefinitionId,
  itemA,
  itemB,
}) => {
  if (op === "update" || repeated === true) return;
  const { rows: ends } = await client.query<ProjectEndRow>(PROJECT_ENDS_SQL, [
    relationDefinitionId,
    PROJECTS_MODULE_ID,
    PROJECT_SUBPROJECTS_KEY,
  ]);
  for (const end of ends) {
    announceAncestors(client, await listAncestorsUnderTreeLock(client, end.own_is_a ? itemB : itemA), {
      projectDatabaseId: end.project_database_id,
      counterpartDatabaseId: end.own_database_id,
      propertyKey: end.project_property_key,
      op: op === "create" ? "put" : "delete",
    });
  }
};

/**
 * Trashing or restoring a project with a live parent changes what the parent and every ancestor above it count: the
 * project and its whole subtree leave or join their subtrees. The walk ends at a trashed ancestor, whose subtree no
 * longer holds the project either way. The ancestors are read under the tree lock, as for an edge.
 */
async function announceParentChain(
  client: PoolClient,
  databaseId: string,
  ownerModuleId: string | null,
  projectId: string,
  op: "put" | "delete",
): Promise<void> {
  if (ownerModuleId !== PROJECTS_MODULE_ID) return;
  announceAncestors(client, await listAncestorsUnderTreeLock(client, projectId), {
    projectDatabaseId: databaseId,
    counterpartDatabaseId: databaseId,
    propertyKey: PROJECT_SUBPROJECTS_KEY,
    op,
  });
}

/** Per project of a trash cascade. */
export const projectTreeItemDeleteHook: ItemDeleteHook = ({ client, database, item }) =>
  announceParentChain(client, database.id, database.ownerModuleId, item.id, "delete");

/** Per project of a restore cascade. */
export const projectTreeItemRestoreHook: ItemRestoreHook = ({ client, database, item }) =>
  announceParentChain(client, database.id, database.ownerModuleId, item.id, "put");
