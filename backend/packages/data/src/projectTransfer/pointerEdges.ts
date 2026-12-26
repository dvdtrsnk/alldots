// An edge a late request asks for between an item of the user's personal tenant and one of a space: kept as a row of
// `personal_space_links` in the personal tenant, since no edge crosses tenants.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { withTransaction } from "../db/pool.js";
import { CardinalityViolationError, ConflictError, ValidationError } from "../errors.js";
import { deleteRelationWithClient } from "../chokePoint/relationOps.js";
import { isSingleValuedSide, lockRelationCardinality } from "../chokePoint/relationPointerValues.js";
import * as relationsStore from "../chokePoint/relationsStore.js";
import { deletePointersOfEnd, listPointerTargets } from "./personalSpaceLinksStore.js";
import type { RelationEdge } from "../chokePoint/relationOps.js";
import { inPlace, personalPlace, type MovedItemUser, type TenantPlace } from "./locateMovedItem.js";
import { removeOwnRecordLink } from "./sharedHealthRecords/lifecycle.js";
import { queueCopiesOfWrittenItems } from "./sharedCopyQueue.js";
import { DATABASE_KEY_SQL, readSystemSchema } from "./systemSchema.js";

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

async function pointerEnds(pool: Pool, user: MovedItemUser, request: PointerEdgeRequest): Promise<PointerEnds | null> {
  return inPlace(user, request.subject, () =>
    withTransaction(pool, async (client) => {
      const schema = await readSystemSchema(client);
      const { rows } = await client.query<{ database_id: string }>(
        "SELECT database_id FROM items WHERE tenant_id = app_tenant_default() AND id = $1",
        [request.subjectId],
      );
      const databaseKey = [...schema.databases].find(([, id]) => id === rows[0]?.database_id)?.[0];
      const definition = schema.properties.get(`${databaseKey}.${request.propertyKey}`)?.definition;
      if (!definition) return null;
      const sideA = [...schema.properties].find(
        ([, property]) => property.definition?.id === definition.id && property.definition.side === "a",
      );
      if (!sideA) return null;
      const [name, property] = sideA;
      const subject = { tenantId: request.subject.tenantId, id: request.subjectId };
      const target = { tenantId: request.target.tenantId, id: request.targetId };
      const [a, b] = definition.side === "a" ? [subject, target] : [target, subject];
      return {
        databaseKey: name.slice(0, -property.key.length - 1),
        relationKey: property.key,
        itemATenantId: a.tenantId,
        itemA: a.id,
        itemBTenantId: b.tenantId,
        itemB: b.id,
        definitionId: definition.id,
      };
    }),
  );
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

/** Whether an item of the database can point at another tenant by the property. */
export async function canPoint(
  pool: Pool,
  user: MovedItemUser,
  place: TenantPlace,
  databaseId: string,
  propertyKey: string,
): Promise<boolean> {
  const schema = await inPlace(user, place, () => withTransaction(pool, readSystemSchema));
  const databaseKey = [...schema.databases].find(([, id]) => id === databaseId)?.[0];
  return schema.properties.get(`${databaseKey}.${propertyKey}`)?.definition !== undefined;
}

/** A thread's projects are written by the thread's own route. */
function assertNotThreadProject(ends: PointerEnds): void {
  if (ends.databaseKey === "threads" && ends.relationKey === "project") {
    throw new ConflictError("A thread is added to a shared project by its own route", undefined, "item_link_elsewhere");
  }
}

/** Refuses a target in a shared project that is no live item of the database the relation targets. */
async function assertPointerTarget(pool: Pool, user: MovedItemUser, request: PointerEdgeRequest): Promise<void> {
  const expected = await inPlace(user, request.subject, () =>
    withTransaction(pool, async (client) => {
      const { rows } = await client.query<{ key: string | null }>(
        `SELECT coalesce(${DATABASE_KEY_SQL}, d.id::text) AS key
           FROM items i
           JOIN properties p ON p.tenant_id = i.tenant_id AND p.database_id = i.database_id AND p.key = $2
           JOIN databases d ON d.tenant_id = p.tenant_id AND d.id::text = p.config ->> 'targetDatabaseId'
          WHERE i.tenant_id = app_tenant_default() AND i.id = $1`,
        [request.subjectId, request.propertyKey],
      );
      return rows[0]?.key ?? null;
    }),
  );
  const found = await inPlace(user, request.target, () =>
    withTransaction(pool, async (client) => {
      const { rows } = await client.query(
        `SELECT 1 FROM items i JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id
          WHERE i.tenant_id = app_tenant_default() AND i.id = $1 AND i.deleted_at IS NULL
            AND coalesce(${DATABASE_KEY_SQL}, d.id::text) = $2`,
        [request.targetId, expected],
      );
      return rows.length > 0;
    }),
  );
  if (!found) throw new ValidationError("The target is not one of the relation", { field: "targetItemId" });
}

/**
 * The person's own values that a new pointer leaves no room for: those of each side of the relation that has one value,
 * as edges and as other pointers. A `set` replaces them; any other write is refused.
 */
async function makeRoom(
  client: PoolClient,
  user: MovedItemUser,
  ends: PointerEnds,
  options: { replace: boolean },
): Promise<void> {
  const { rows } = await client.query<{ id: string; cardinality: string }>(
    `SELECT rd.id, rd.cardinality
       FROM relation_definitions rd
       JOIN properties a ON a.tenant_id = rd.tenant_id AND a.id = rd.property_id_a
       JOIN databases d ON d.tenant_id = a.tenant_id AND d.id = a.database_id
      WHERE rd.tenant_id = app_tenant_default() AND coalesce(${DATABASE_KEY_SQL}, d.id::text) = $1 AND a.key = $2`,
    [ends.databaseKey, ends.relationKey],
  );
  const definition = rows[0];
  if (!definition) return;
  if (isSingleValuedSide(definition.cardinality, true) || isSingleValuedSide(definition.cardinality, false)) {
    // The person's own items before the relation, the order an edge write takes them in.
    await client.query(
      "SELECT 1 FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) ORDER BY id FOR UPDATE",
      [[ends.itemA, ends.itemB]],
    );
    await lockRelationCardinality(client, definition.id);
  }
  for (const sideA of [true, false]) {
    if (!isSingleValuedSide(definition.cardinality, sideA)) continue;
    const [itemId, tenantId, other] = sideA
      ? [ends.itemA, ends.itemATenantId, ends.itemB]
      : [ends.itemB, ends.itemBTenantId, ends.itemA];
    const end = { definitionId: definition.id, sideA, itemId };
    const pointed = (await listPointerTargets(client, end)).filter((target) => target !== other);
    const edges =
      tenantId === user.personalTenantId
        ? (await relationsStore.listRelationsForItem(client, definition.id, itemId)).filter(
            (edge) => (sideA ? edge.itemA : edge.itemB) === itemId,
          )
        : [];
    if (pointed.length === 0 && edges.length === 0) continue;
    if (!options.replace) {
      throw new CardinalityViolationError("The relation already has a value", { field: ends.relationKey });
    }
    await deletePointersOfEnd(client, end, [other]);
    for (const edge of edges) {
      const property = await relationProperty(client, definition.id, sideA);
      await deleteRelationWithClient(client, {
        relationPropertyId: property,
        callerItemId: itemId,
        targetItemId: sideA ? edge.itemB : edge.itemA,
      });
    }
  }
}

async function relationProperty(client: PoolClient, definitionId: string, sideA: boolean): Promise<string> {
  const definition = await relationsStore.getRelationDefinition(client, definitionId);
  const id = sideA ? definition?.propertyIdA : definition?.propertyIdB;
  if (!id) throw new Error("A relation has no property on a side an edge names");
  return id;
}

/** `null` when the subject's database has no such system relation. */
export async function writePointerEdge(
  pool: Pool,
  user: MovedItemUser,
  request: PointerEdgeRequest,
  metadata: Record<string, unknown>,
  options: { replace: boolean } = { replace: false },
): Promise<RelationEdge | null> {
  if (request.subject.member !== null && request.target.member !== null) {
    throw new ConflictError("Shared projects cannot be linked", undefined, "item_link_elsewhere");
  }
  const ends = await pointerEnds(pool, user, request);
  if (!ends) return null;
  assertNotThreadProject(ends);
  if (request.target.member !== null) await assertPointerTarget(pool, user, request);
  return inPlace(user, personalPlace(user), () =>
    withTransaction(pool, async (client) => {
      await makeRoom(client, user, ends, options);
      const { rows } = await client.query<{ id: string; metadata: unknown }>(
        `INSERT INTO personal_space_links
           (database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         ON CONFLICT (tenant_id, item_a, item_b, database_key, relation_key)
           DO UPDATE SET metadata = EXCLUDED.metadata
         RETURNING id, metadata`,
        [
          ends.databaseKey,
          ends.relationKey,
          ends.itemATenantId,
          ends.itemA,
          ends.itemBTenantId,
          ends.itemB,
          JSON.stringify(metadata),
        ],
      );
      const written = rows[0];
      if (!written) throw new Error("A pointer was not written");
      // A task of a shared project linked to a record of the user's own: the record's copy takes the link.
      if (ends.databaseKey === "tasks" && ends.relationKey === "healthRecords") {
        await queueCopiesOfWrittenItems(client, [ends.itemB]);
      }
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
  assertNotThreadProject(ends);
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
      const { rows } = await client.query<{ id: string; metadata: unknown }>(
        `DELETE FROM personal_space_links
          WHERE tenant_id = app_tenant_default() AND item_a = $1 AND item_b = $2 AND database_key = $3
            AND relation_key = $4
          RETURNING id, metadata`,
        [ends.itemA, ends.itemB, ends.databaseKey, ends.relationKey],
      );
      const removed = rows[0];
      if (removed && ends.databaseKey === "tasks" && ends.relationKey === "healthRecords") {
        await queueCopiesOfWrittenItems(client, [ends.itemB]);
      }
      return removed ? toEdge(ends, removed.id, removed.metadata) : null;
    }),
  );
}
