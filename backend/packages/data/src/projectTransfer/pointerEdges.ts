// An edge a late request asks for between an item of the user's personal tenant and one of a space: kept as a row of
// `personal_space_links` in the personal tenant, since no edge crosses tenants.
import type { Pool } from "pg";
import { z } from "zod";
import { withTransaction } from "../db/pool.js";
import { ConflictError } from "../errors.js";
import type { RelationEdge } from "../chokePoint/relationOps.js";
import { inPlace, personalPlace, type MovedItemUser, type TenantPlace } from "./locateMovedItem.js";
import { removeOwnRecordLink } from "./sharedHealthRecords/lifecycle.js";
import { queueCopiesOfWrittenItems } from "./sharedCopyQueue.js";
import { readSystemSchema } from "./systemSchema.js";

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

/** `null` when the subject's database has no such system relation. */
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
      const { rows, rowCount } = await client.query<{ id: string; metadata: unknown }>(
        `DELETE FROM personal_space_links
          WHERE tenant_id = app_tenant_default() AND item_a = $1 AND item_b = $2 AND database_key = $3
            AND relation_key = $4
          RETURNING id, metadata`,
        [ends.itemA, ends.itemB, ends.databaseKey, ends.relationKey],
      );
      const removed = rows[0];
      if (rowCount && removed && ends.databaseKey === "tasks" && ends.relationKey === "healthRecords") {
        await queueCopiesOfWrittenItems(client, [ends.itemB]);
      }
      return rowCount && removed ? toEdge(ends, removed.id, removed.metadata) : null;
    }),
  );
}
