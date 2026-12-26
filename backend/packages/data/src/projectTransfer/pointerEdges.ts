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
import {
  deletePersonalSpaceLink,
  deletePersonalSpaceLinkOfEnds,
  deletePersonalSpaceLinks,
  endColumns,
  lockPointerEnd,
  lockPointerTargets,
  upsertPersonalSpaceLink,
} from "./personalSpaceLinksStore.js";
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
  const [own, other] = endColumns(relation.side);
  // Both column names are literals, chosen by `endColumns`.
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
  /** Whether an item holds at most one target by the property. */
  single: boolean;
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
      const { targetDatabaseId, reldef } = await loadRelationEdgeContext(client, property.id);
      const targetDatabaseKey = [...schema.databases].find(([, id]) => id === targetDatabaseId)?.[0];
      const single = reldef.cardinality === "one_to_one" || (reldef.cardinality === "one_to_many" && name.side === "b");
      return targetDatabaseKey === undefined ? null : { ...name, targetDatabaseKey, single };
    }),
  );
}

/** Whether the target is an item of the database the relation leads to, as the tenant that holds it has it. */
function isTargetOf(
  pool: Pool,
  user: MovedItemUser,
  target: TenantPlace,
  targetId: string,
  databaseKey: string,
  trashedToo = false,
): Promise<boolean> {
  return inPlace(user, target, () =>
    withTransaction(pool, async (client) => {
      const databaseId = (await readSystemSchema(client)).databases.get(databaseKey);
      if (databaseId === undefined) return false;
      const item = await getItemById(client, databaseId, targetId);
      return item !== null && (trashedToo || item.deletedAt === null);
    }),
  );
}

/**
 * The relation by which an item of the database can point at `targetId` of another tenant, or `null` when it cannot.
 */
export async function canPoint(
  pool: Pool,
  user: MovedItemUser,
  subject: TenantPlace,
  databaseId: string,
  propertyKey: string,
  target: TenantPlace,
  targetId: string,
): Promise<{ single: boolean } | null> {
  const relation = await pointableRelation(pool, user, subject, databaseId, propertyKey);
  if (relation === null) return null;
  return (await isTargetOf(pool, user, target, targetId, relation.targetDatabaseKey)) ? relation : null;
}

/** The lock every insert of an edge of the relation takes, so none appears until the transaction ends. */
async function lockEdgeInserts(client: PoolClient, definitionId: string): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [definitionId]);
}

/** Deletes pointers a write made or took the place of. */
export async function removePointers(pool: Pool, user: MovedItemUser, ids: readonly string[]): Promise<void> {
  await inPlace(user, personalPlace(user), () =>
    withTransaction(pool, async (client) => {
      await deletePersonalSpaceLinks(client, ids);
    }),
  );
}

/** The ends of the pointer the request names and whether its relation holds one item; a live target unless removing. */
export async function pointerEnds(
  pool: Pool,
  user: MovedItemUser,
  request: PointerEdgeRequest,
  removing = false,
): Promise<(PointerEnds & { single: boolean; side: "a" | "b" }) | null> {
  const databaseId = await inPlace(user, request.subject, () =>
    withTransaction(pool, (client) => databaseOf(client, request.subjectId)),
  );
  if (databaseId === undefined) return null;
  const relation = await pointableRelation(pool, user, request.subject, databaseId, request.propertyKey);
  if (!relation) return null;
  const { targetDatabaseKey, side, definitionId, single } = relation;
  if (!(await isTargetOf(pool, user, request.target, request.targetId, targetDatabaseKey, removing))) return null;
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
    single,
    side,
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

/** A pointer the relation of the subject already has. */
export interface HeldPointer {
  id: string;
  itemId: string;
}

/**
 * `null` when the relation is no system relation of the subject or the target is not one of its items. `admit` is told
 * the pointers the relation has and whether it holds one item, under the lock of the write, and refuses it by throwing.
 * With `full`, an edge of a relation that holds one item refuses the write too. A personal subject's edge is read in the
 * pointer's transaction. A space's is in another tenant: read before the pointer and again after it, and a pointer this
 * write made is taken back when an edge is there.
 */
export async function writePointerEdge(
  pool: Pool,
  user: MovedItemUser,
  request: PointerEdgeRequest,
  metadata: Record<string, unknown>,
  admit?: (held: readonly HeldPointer[], single: boolean) => void,
  full?: () => Error,
): Promise<RelationEdge | null> {
  const { subject, subjectId, target, targetId } = request;
  if (subject.member !== null && target.member !== null) {
    throw new ConflictError("Shared projects cannot be linked", undefined, "item_link_elsewhere");
  }
  const ends = await pointerEnds(pool, user, request);
  if (!ends) return null;
  const refusal = ends.single ? full : undefined;
  const refuseSpaceEdge = async (undo?: () => Promise<void>): Promise<void> => {
    if (!refusal || !subject.member) return;
    const read = () => withTransaction(pool, (client) => edgeTargetOf(client, ends, subjectId));
    if ((await inPlace(user, subject, read)) === null) return;
    await undo?.();
    throw refusal();
  };
  await refuseSpaceEdge();
  let made = false;
  const edge = await inPlace(user, personalPlace(user), () =>
    withTransaction(pool, async (client) => {
      const end = { ...ends, itemId: subjectId };
      await lockPointerEnd(client, end);
      const held = await lockPointerTargets(client, end);
      admit?.(held, ends.single);
      made = !held.some((other) => other.itemId === targetId.toLowerCase());
      if (refusal && !subject.member) {
        await lockEdgeInserts(client, ends.definitionId);
        if ((await edgeTargetOf(client, ends, subjectId)) !== null) throw refusal();
      }
      const written = await upsertPersonalSpaceLink(client, { ...ends, metadata: JSON.stringify(metadata) });
      return toEdge(ends, written.id, written.metadata);
    }),
  );
  await refuseSpaceEdge(async () => {
    if (made) await removePointers(pool, user, [edge.id]);
  });
  return edge;
}

/** `null` when there is no such pointer. */
export async function removePointerEdge(
  pool: Pool,
  user: MovedItemUser,
  request: PointerEdgeRequest,
): Promise<RelationEdge | null> {
  const ends = await pointerEnds(pool, user, request, true);
  if (!ends) return null;
  return inPlace(user, personalPlace(user), () =>
    withTransaction(pool, async (client) => {
      const removed = await deletePersonalSpaceLinkOfEnds(client, ends);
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
  /**
   * Deletes those of `targetIds`, but one that leads to `keptTargetId`, or with `onlyTargetId` that one alone. A
   * pointer written since stays.
   */
  remove(keptTargetId: string | null, onlyTargetId?: string): Promise<void>;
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
    remove: (keptTargetId, onlyTargetId) =>
      inPlace(user, personalPlace(user), () =>
        withTransaction(pool, async (client) => {
          for (const pointer of await lockPointerTargets(client, end)) {
            const named = onlyTargetId === undefined || pointer.itemId === onlyTargetId;
            if (seen.has(pointer.itemId) && pointer.itemId !== keptTargetId && named)
              await deletePersonalSpaceLink(client, pointer.id);
          }
        }),
      ),
  };
}
