// An edge a late request asks for between an item of the user's personal tenant and one of a space: kept as a row of
// `personal_space_links` in the personal tenant, since no edge crosses tenants.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { withTransaction } from "../db/pool.js";
import { ConflictError } from "../errors.js";
import { getItemById } from "../chokePoint/itemsStore.js";
import { loadRelationEdgeContext } from "../chokePoint/relationEdgeContext.js";
import type { RelationEdge } from "../chokePoint/relationOps.js";
import { inPlace, personalPlace, type MovedItemUser, type TenantPlace } from "./locateMovedItem.js";
import { removeOwnRecordLink } from "./sharedHealthRecords/lifecycle.js";
import {
  deletePersonalSpaceLink,
  deletePersonalSpaceLinkOfEnds,
  lockPointerTargets,
  upsertPersonalSpaceLink,
} from "./personalSpaceLinksStore.js";
import { queueCopiesOfWrittenItems } from "./sharedCopyQueue.js";
import { readSystemSchema, type SystemSchema } from "./systemSchema.js";

export interface PointerEdgeRequest {
  /** The item of the request's path, and the tenant that holds it. */
  subjectId: string;
  subject: TenantPlace;
  targetId: string;
  target: TenantPlace;
  /** The relation property of the subject. */
  propertyKey: string;
}

/** The ends of a pointer in the order of the relation's sides. */
interface PointerEnds {
  databaseKey: string;
  relationKey: string;
  itemATenantId: string;
  itemA: string;
  itemBTenantId: string;
  itemB: string;
  /** Of the subject's tenant, as an edge names it. */
  definitionId: string;
}

const metadataSchema = z.record(z.string(), z.unknown());

interface RelationName {
  databaseKey: string;
  relationKey: string;
  side: "a" | "b";
  definitionId: string;
}

/** The relation of `propertyKey` as a pointer names it, by the property on its side a. */
function relationName(schema: SystemSchema, databaseId: string, propertyKey: string): RelationName | null {
  const databaseKey = [...schema.databases].find(([, id]) => id === databaseId)?.[0];
  const definition = schema.properties.get(`${databaseKey}.${propertyKey}`)?.definition;
  if (!definition) return null;
  const sideA = [...schema.properties].find(
    ([, property]) => property.definition?.id === definition.id && property.definition.side === "a",
  );
  if (!sideA) return null;
  const [name, property] = sideA;
  return {
    databaseKey: name.slice(0, -property.key.length - 1),
    relationKey: property.key,
    side: definition.side,
    definitionId: definition.id,
  };
}

async function databaseOf(client: PoolClient, itemId: string): Promise<string | undefined> {
  const { rows } = await client.query<{ database_id: string }>(
    "SELECT database_id FROM items WHERE tenant_id = app_tenant_default() AND id = $1",
    [itemId],
  );
  return rows[0]?.database_id;
}

async function edgeTargetOf(client: PoolClient, relation: RelationName, subjectId: string): Promise<string | null> {
  const [own, other] = relation.side === "a" ? ["item_a", "item_b"] : ["item_b", "item_a"];
  const { rows } = await client.query<{ target_id: string }>(
    `SELECT r.${other} AS target_id
       FROM item_relations r JOIN items t ON t.tenant_id = r.tenant_id AND t.id = r.${other}
      WHERE r.tenant_id = app_tenant_default() AND r.relation_definition_id = $1 AND r.${own} = $2
        AND t.deleted_at IS NULL`,
    [relation.definitionId, subjectId],
  );
  return rows[0]?.target_id ?? null;
}

/** The relation of a database's property and the key of the database at its other side. */
interface PointableRelation extends RelationName {
  targetDatabaseKey: string;
}

function pointableRelation(
  pool: Pool,
  user: MovedItemUser,
  subject: TenantPlace,
  databaseId: string,
  propertyKey: string,
): Promise<PointableRelation | null> {
  return inPlace(user, subject, () =>
    withTransaction(pool, async (client) => {
      const schema = await readSystemSchema(client);
      const name = relationName(schema, databaseId, propertyKey);
      if (!name) return null;
      const databaseKey = [...schema.databases].find(([, id]) => id === databaseId)?.[0];
      const property = schema.properties.get(`${databaseKey}.${propertyKey}`);
      if (!property) return null;
      const { targetDatabaseId } = await loadRelationEdgeContext(client, property.id);
      const targetDatabaseKey = [...schema.databases].find(([, id]) => id === targetDatabaseId)?.[0];
      return targetDatabaseKey === undefined ? null : { ...name, targetDatabaseKey };
    }),
  );
}

/** Whether the target is a live item of the database the relation leads to, as the tenant that holds it has it. */
function isTargetOf(
  pool: Pool,
  user: MovedItemUser,
  target: TenantPlace,
  targetId: string,
  databaseKey: string,
): Promise<boolean> {
  return inPlace(user, target, () =>
    withTransaction(pool, async (client) => {
      const databaseId = (await readSystemSchema(client)).databases.get(databaseKey);
      if (databaseId === undefined) return false;
      const item = await getItemById(client, databaseId, targetId);
      return item !== null && item.deletedAt === null;
    }),
  );
}

/** Whether an item of the database can point at `targetId` of another tenant by the property. */
export async function canPoint(
  pool: Pool,
  user: MovedItemUser,
  subject: TenantPlace,
  databaseId: string,
  propertyKey: string,
  target: TenantPlace,
  targetId: string,
): Promise<boolean> {
  const relation = await pointableRelation(pool, user, subject, databaseId, propertyKey);
  return relation !== null && (await isTargetOf(pool, user, target, targetId, relation.targetDatabaseKey));
}

async function pointerEnds(pool: Pool, user: MovedItemUser, request: PointerEdgeRequest): Promise<PointerEnds | null> {
  const databaseId = await inPlace(user, request.subject, () =>
    withTransaction(pool, (client) => databaseOf(client, request.subjectId)),
  );
  if (databaseId === undefined) return null;
  const relation = await pointableRelation(pool, user, request.subject, databaseId, request.propertyKey);
  if (!relation) return null;
  const { targetDatabaseKey, side, definitionId } = relation;
  if (!(await isTargetOf(pool, user, request.target, request.targetId, targetDatabaseKey))) return null;
  const subject = { tenantId: request.subject.tenantId, id: request.subjectId };
  const target = { tenantId: request.target.tenantId, id: request.targetId };
  const [a, b] = side === "a" ? [subject, target] : [target, subject];
  return {
    databaseKey: relation.databaseKey,
    relationKey: relation.relationKey,
    itemATenantId: a.tenantId,
    itemA: a.id,
    itemBTenantId: b.tenantId,
    itemB: b.id,
    definitionId,
  };
}

function toEdge(ends: PointerEnds, id: string, metadata: unknown): RelationEdge {
  return {
    id,
    relationDefinitionId: ends.definitionId,
    itemA: ends.itemA,
    itemB: ends.itemB,
    metadata: metadataSchema.parse(metadata),
  };
}

function linksIntoRecordCopy({ databaseKey, relationKey }: PointerEnds): boolean {
  return relationKey === "healthRecords" && (databaseKey === "tasks" || databaseKey === "files");
}

/** `null` when the relation is no system relation of the subject or the target is not one of its items. */
export async function writePointerEdge(
  pool: Pool,
  user: MovedItemUser,
  request: PointerEdgeRequest,
  metadata: Record<string, unknown>,
): Promise<RelationEdge | null> {
  if (request.subject.member !== null && request.target.member !== null) {
    throw new ConflictError("Shared projects cannot be linked", undefined, "item_link_elsewhere");
  }
  const ends = await pointerEnds(pool, user, request);
  if (!ends) return null;
  return inPlace(user, personalPlace(user), () =>
    withTransaction(pool, async (client) => {
      const written = await upsertPersonalSpaceLink(client, { ...ends, metadata: JSON.stringify(metadata) });
      // A task or file of a shared project linked to a record of the user's own: the record's copy takes the link.
      if (linksIntoRecordCopy(ends)) await queueCopiesOfWrittenItems(client, [ends.itemB]);
      return toEdge(ends, written.id, written.metadata);
    }),
  );
}

/** `null` when there is no such pointer. */
export async function removePointerEdge(
  pool: Pool,
  user: MovedItemUser,
  request: PointerEdgeRequest,
): Promise<RelationEdge | null> {
  const ends = await pointerEnds(pool, user, request);
  if (!ends) return null;
  // A record taken off a project of a shared project is taken out of its space in the same transaction.
  if (ends.databaseKey === "healthRecords" && ends.relationKey === "projects") {
    const found = await inPlace(user, personalPlace(user), () =>
      withTransaction(pool, async (client) => {
        const { rows } = await client.query<{ id: string; metadata: unknown }>(
          `SELECT id, metadata FROM personal_space_links
            WHERE tenant_id = app_tenant_default() AND item_a = $1 AND item_b = $2 AND database_key = $3
              AND relation_key = $4`,
          [ends.itemA, ends.itemB, ends.databaseKey, ends.relationKey],
        );
        return rows[0];
      }),
    );
    if (!found) return null;
    await removeOwnRecordLink(pool, {
      userId: user.userId,
      personalTenantId: ends.itemATenantId,
      spaceId: ends.itemBTenantId,
      originalId: ends.itemA,
      projectId: ends.itemB,
    });
    return toEdge(ends, found.id, found.metadata);
  }
  return inPlace(user, personalPlace(user), () =>
    withTransaction(pool, async (client) => {
      const removed = await deletePersonalSpaceLinkOfEnds(client, ends);
      if (removed && linksIntoRecordCopy(ends)) await queueCopiesOfWrittenItems(client, [ends.itemB]);
      return removed ? toEdge(ends, removed.id, removed.metadata) : null;
    }),
  );
}

/** The pointers one relation of an item has, for a write that sets the relation anew. */
export interface OwnPointers {
  /** The items they lead to. */
  readonly targetIds: readonly string[];
  /** The live item the relation's edge in the subject's own tenant leads to. */
  readonly edgeTargetId: string | null;
  /** Deletes those of `targetIds`, but one that leads to `keptTargetId`. A pointer written since stays. */
  remove(keptTargetId: string | null): Promise<void>;
}

export async function readOwnPointers(
  pool: Pool,
  user: MovedItemUser,
  subject: TenantPlace,
  subjectId: string,
  propertyKey: string,
): Promise<OwnPointers> {
  const none: OwnPointers = { targetIds: [], edgeTargetId: null, remove: async () => {} };
  const databaseId = await inPlace(user, subject, () =>
    withTransaction(pool, (client) => databaseOf(client, subjectId)),
  );
  if (databaseId === undefined) return none;
  const relation = await pointableRelation(pool, user, subject, databaseId, propertyKey);
  if (!relation) return none;
  const end = { ...relation, itemId: subjectId };
  const read = () =>
    inPlace(user, personalPlace(user), () => withTransaction(pool, (client) => lockPointerTargets(client, end)));
  const found = await read();
  if (found.length === 0) return none;
  const seen = new Set(found.map((pointer) => pointer.itemId));
  const edgeTargetId = await inPlace(user, subject, () =>
    withTransaction(pool, (client) => edgeTargetOf(client, relation, subjectId)),
  );
  return {
    targetIds: [...seen],
    edgeTargetId,
    remove: (keptTargetId) =>
      inPlace(user, personalPlace(user), () =>
        withTransaction(pool, async (client) => {
          for (const pointer of await lockPointerTargets(client, end)) {
            if (seen.has(pointer.itemId) && pointer.itemId !== keptTargetId)
              await deletePersonalSpaceLink(client, pointer.id);
          }
        }),
      ),
  };
}
