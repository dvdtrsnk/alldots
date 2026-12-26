// An edge a late request asks for between an item of the user's personal tenant and one of a space: kept as a row of
// `personal_space_links` in the personal tenant, since no edge crosses tenants.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { assertRelationPropertyWritable } from "../chokePoint/relationEdgeContext.js";
import { requireSingleRow, withTransaction } from "../db/pool.js";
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

/** The system relation a property of the database names, and the property itself; `null` when there is none. */
async function describeRelation(client: PoolClient, databaseId: string, propertyKey: string) {
  const schema = await readSystemSchema(client);
  const databaseKey = [...schema.databases].find(([, id]) => id === databaseId)?.[0];
  const definition = schema.properties.get(`${databaseKey}.${propertyKey}`)?.definition;
  if (!definition) return null;
  const sideA = [...schema.properties].find(
    ([, property]) => property.definition?.id === definition.id && property.definition.side === "a",
  );
  const written = await getPropertyByKey(client, databaseId, propertyKey);
  if (!sideA || !written) return null;
  const [name, first] = sideA;
  return {
    databaseKey: name.slice(0, -first.key.length - 1),
    relationKey: first.key,
    definitionId: definition.id,
    /** Whether `propertyKey` is the relation's first side. */
    fromSideA: definition.side === "a",
    property: written,
  };
}

async function pointerEnds(pool: Pool, user: MovedItemUser, request: PointerEdgeRequest): Promise<PointerEnds | null> {
  return inPlace(user, request.subject, () =>
    withTransaction(pool, async (client) => {
      const { rows } = await client.query<{ database_id: string }>(
        "SELECT database_id FROM items WHERE tenant_id = app_tenant_default() AND id = $1",
        [request.subjectId],
      );
      const relation = rows[0] && (await describeRelation(client, rows[0].database_id, request.propertyKey));
      if (!relation) return null;
      assertRelationPropertyWritable(relation.property, undefined);
      const subject = { tenantId: request.subject.tenantId, id: request.subjectId };
      const target = { tenantId: request.target.tenantId, id: request.targetId };
      const [a, b] = relation.fromSideA ? [subject, target] : [target, subject];
      return {
        databaseKey: relation.databaseKey,
        relationKey: relation.relationKey,
        itemATenantId: a.tenantId,
        itemA: a.id,
        itemBTenantId: b.tenantId,
        itemB: b.id,
        definitionId: relation.definitionId,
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

/** A thread's projects are written by the thread's own route. */
function assertNotThreadProject(ends: Pick<PointerEnds, "databaseKey" | "relationKey">): void {
  if (ends.databaseKey === "threads" && ends.relationKey === "project") {
    throw new ConflictError("A thread is added to a shared project by its own route", undefined, "item_link_elsewhere");
  }
}

/** Refuses a target in a shared project that is no live item of the database the relation targets. */
async function assertPointerTarget(
  pool: Pool,
  user: MovedItemUser,
  request: { subject: TenantPlace; databaseId: string; propertyKey: string; target: TenantPlace; targetId: string },
): Promise<void> {
  const expected = await inPlace(user, request.subject, () =>
    withTransaction(pool, async (client) => {
      const { rows } = await client.query<{ key: string | null }>(
        `SELECT coalesce(${DATABASE_KEY_SQL}, d.id::text) AS key
           FROM properties p
           JOIN databases d ON d.tenant_id = p.tenant_id AND d.id::text = p.config ->> 'targetDatabaseId'
          WHERE p.tenant_id = app_tenant_default() AND p.database_id = $1 AND p.key = $2`,
        [request.databaseId, request.propertyKey],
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

/** Whether each side of a relation of the tenant in scope holds one value. */
async function readOwnCardinality(client: PoolClient, ends: Pick<PointerEnds, "databaseKey" | "relationKey">) {
  const { rows } = await client.query<{ id: string; cardinality: string }>(
    `SELECT rd.id, rd.cardinality
       FROM relation_definitions rd
       JOIN properties a ON a.tenant_id = rd.tenant_id AND a.id = rd.property_id_a
       JOIN databases d ON d.tenant_id = a.tenant_id AND d.id = a.database_id
      WHERE rd.tenant_id = app_tenant_default() AND coalesce(${DATABASE_KEY_SQL}, d.id::text) = $1 AND a.key = $2`,
    [ends.databaseKey, ends.relationKey],
  );
  return rows[0];
}

export interface NewItemPointers {
  /** Where the item is going to be made, and its database. */
  subject: TenantPlace;
  databaseId: string;
  propertyKey: string;
  /** How many targets the create names for the property, those it can link by an edge included. */
  targetCount: number;
  targets: readonly { targetId: string; target: TenantPlace }[];
}

/**
 * Refuses, before the item of a create is made, the links `writePointerEdge` would refuse afterwards; `false` when the
 * property can point at no other tenant.
 */
export async function assertCanPointFromNewItem(
  pool: Pool,
  user: MovedItemUser,
  request: NewItemPointers,
): Promise<boolean> {
  const relation = await inPlace(user, request.subject, () =>
    withTransaction(pool, (client) => describeRelation(client, request.databaseId, request.propertyKey)),
  );
  if (!relation) return false;
  assertRelationPropertyWritable(relation.property, undefined);
  assertNotThreadProject(relation);
  for (const { targetId, target } of request.targets) {
    if (target.member !== null) {
      await assertPointerTarget(pool, user, { ...request, target, targetId });
    }
  }
  await inPlace(user, personalPlace(user), () =>
    withTransaction(pool, async (client) => {
      const definition = await readOwnCardinality(client, relation);
      if (!definition) return;
      const full = () =>
        new CardinalityViolationError("The relation already has a value", { field: relation.relationKey });
      if (isSingleValuedSide(definition.cardinality, relation.fromSideA) && request.targetCount > 1) throw full();
      const otherSideA = !relation.fromSideA;
      if (!isSingleValuedSide(definition.cardinality, otherSideA)) return;
      for (const { targetId, target } of request.targets) {
        const pointed = await listPointerTargets(client, {
          definitionId: definition.id,
          sideA: otherSideA,
          itemId: targetId,
        });
        const edges =
          target.tenantId === user.personalTenantId
            ? (await relationsStore.listRelationsForItem(client, definition.id, targetId)).filter(
                (edge) => (otherSideA ? edge.itemA : edge.itemB) === targetId.toLowerCase(),
              )
            : [];
        if (pointed.length + edges.length > 0) throw full();
      }
    }),
  );
  return true;
}

/**
 * The person's own values that a new pointer leaves no room for: those of each side of the relation that has one value,
 * as edges and as other pointers. A `set` replaces them; any other write is refused.
 */
async function makeRoom(
  client: PoolClient,
  user: MovedItemUser,
  ends: PointerEnds,
  options: { replace: boolean; subjectId: string },
): Promise<void> {
  const definition = await readOwnCardinality(client, ends);
  if (!definition) return;
  if (isSingleValuedSide(definition.cardinality, true) || isSingleValuedSide(definition.cardinality, false)) {
    // The person's own items before the relation, the order an edge write takes them in.
    await client.query(
      "SELECT 1 FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) ORDER BY id FOR UPDATE",
      [[ends.itemA, ends.itemB]],
    );
    await lockRelationCardinality(client, definition.id);
  }
  if (options.replace && !isSingleValuedSide(definition.cardinality, ends.itemA === options.subjectId)) {
    throw new ValidationError("Relation property is not single-valued", { field: "propertyKey" });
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
    if (!options.replace && pointed.length + edges.length > 0) {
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
  if (request.target.member !== null) {
    const databaseId = await inPlace(user, request.subject, () =>
      withTransaction(pool, async (client) => {
        const { rows } = await client.query<{ database_id: string }>(
          "SELECT database_id FROM items WHERE tenant_id = app_tenant_default() AND id = $1",
          [request.subjectId],
        );
        return requireSingleRow(rows, "pointer subject").database_id;
      }),
    );
    await assertPointerTarget(pool, user, { ...request, databaseId });
  }
  return inPlace(user, personalPlace(user), () =>
    withTransaction(pool, async (client) => {
      await makeRoom(client, user, ends, { ...options, subjectId: request.subjectId.toLowerCase() });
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
