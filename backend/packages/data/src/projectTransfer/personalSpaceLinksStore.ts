// SQL for `personal_space_links`: the pointers a person keeps where an edge led out of a project that moved, with both
// ends as tenant and item. An end is no foreign key, since the item it names is in another tenant.
import type { PoolClient } from "pg";
import { requireAffectedRows } from "../db/pool.js";
import { requireRowCount } from "./movedRows.js";

export interface PersonalSpaceLinkInput {
  /** The id of the edge the pointer stands for. */
  id: string;
  /** The key of the database of the relation's side A, or its id for a database without a key. */
  databaseKey: string;
  relationKey: string;
  itemATenantId: string;
  itemA: string;
  itemBTenantId: string;
  itemB: string;
  /** JSON text. */
  metadata: string;
}

export async function insertPersonalSpaceLinks(
  client: PoolClient,
  links: readonly PersonalSpaceLinkInput[],
): Promise<void> {
  if (links.length === 0) return;
  const result = await client.query(
    `INSERT INTO personal_space_links
       (id, database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b, metadata)
     SELECT id, database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b, metadata::jsonb
       FROM unnest($1::uuid[], $2::text[], $3::text[], $4::uuid[], $5::uuid[], $6::uuid[], $7::uuid[], $8::text[])
         AS link (id, database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b, metadata)`,
    [
      links.map((link) => link.id),
      links.map((link) => link.databaseKey),
      links.map((link) => link.relationKey),
      links.map((link) => link.itemATenantId),
      links.map((link) => link.itemA),
      links.map((link) => link.itemBTenantId),
      links.map((link) => link.itemB),
      links.map((link) => link.metadata),
    ],
  );
  requireRowCount(result, links.length, "personal_space_links insert");
}

/** Rewrites the ends of older pointers that name one of `itemIds` where it was, in `fromTenantId`. */
export async function repointPersonalSpaceLinks(
  client: PoolClient,
  itemIds: readonly string[],
  fromTenantId: string,
  toTenantId: string,
): Promise<void> {
  await client.query(
    `UPDATE personal_space_links
        SET item_a_tenant_id = CASE WHEN item_a_tenant_id = $2 AND item_a = ANY($1::uuid[]) THEN $3 ELSE item_a_tenant_id END,
            item_b_tenant_id = CASE WHEN item_b_tenant_id = $2 AND item_b = ANY($1::uuid[]) THEN $3 ELSE item_b_tenant_id END
      WHERE tenant_id = app_tenant_default()
        AND ((item_a_tenant_id = $2 AND item_a = ANY($1::uuid[])) OR (item_b_tenant_id = $2 AND item_b = ANY($1::uuid[])))`,
    [itemIds, fromTenantId, toTenantId],
  );
}

/** The items of the tenant in scope that a pointer connects with an item of the space. */
export async function listOwnEndsOfSpaceLinks(client: PoolClient, spaceTenantId: string): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT item_a AS id FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND item_a_tenant_id = tenant_id AND item_b_tenant_id = $1
     UNION
     SELECT item_b FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND item_b_tenant_id = tenant_id AND item_a_tenant_id = $1`,
    [spaceTenantId],
  );
  return rows.map((row) => row.id);
}

export interface PersonalSpaceLink {
  id: string;
  database_key: string;
  relation_key: string;
  item_a_tenant_id: string;
  item_a: string;
  item_b_tenant_id: string;
  item_b: string;
  /** JSON text. */
  metadata: string;
}

/** The pointers that name the space, locked to the end of the transaction. */
export async function lockPersonalSpaceLinks(client: PoolClient, spaceTenantId: string): Promise<PersonalSpaceLink[]> {
  const { rows } = await client.query<PersonalSpaceLink>(
    `SELECT id, database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b, metadata::text AS metadata
       FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND (item_a_tenant_id = $1 OR item_b_tenant_id = $1)
      ORDER BY id FOR UPDATE`,
    [spaceTenantId],
  );
  return rows;
}

/** Writes both ends of a pointer the caller holds locked. */
export async function setPersonalSpaceLinkEnds(
  client: PoolClient,
  link: Pick<PersonalSpaceLink, "id" | "item_a_tenant_id" | "item_a" | "item_b_tenant_id" | "item_b">,
): Promise<void> {
  const result = await client.query(
    `UPDATE personal_space_links SET item_a_tenant_id = $2, item_a = $3, item_b_tenant_id = $4, item_b = $5
      WHERE tenant_id = app_tenant_default() AND id = $1`,
    [link.id, link.item_a_tenant_id, link.item_a, link.item_b_tenant_id, link.item_b],
  );
  requireAffectedRows(result, "personal_space_links ends");
}

export async function deletePersonalSpaceLink(client: PoolClient, id: string): Promise<void> {
  const result = await client.query(
    "DELETE FROM personal_space_links WHERE tenant_id = app_tenant_default() AND id = $1",
    [id],
  );
  requireAffectedRows(result, "personal_space_links delete");
}

export interface PointerEnd {
  databaseKey: string;
  relationKey: string;
  /** The side of the relation the item is on. */
  side: "a" | "b";
  itemId: string;
}

/** Adds the pointer unless the two items have one by this relation, whose metadata then stays. */
export async function insertPersonalSpaceLinkIfAbsent(
  client: PoolClient,
  link: Omit<PersonalSpaceLinkInput, "id" | "metadata">,
): Promise<void> {
  await client.query(
    `INSERT INTO personal_space_links
       (database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (tenant_id, item_a, item_b, database_key, relation_key) DO NOTHING`,
    [link.databaseKey, link.relationKey, link.itemATenantId, link.itemA, link.itemBTenantId, link.itemB],
  );
}

/** Deletes the person's pointers from a health record to projects of the space, to all of them without `projectIds`. */
export async function deleteRecordProjectLinks(
  client: PoolClient,
  spaceTenantId: string,
  originalId: string,
  projectIds?: readonly string[],
): Promise<number> {
  const deleted = await client.query(
    `DELETE FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND database_key = 'healthRecords' AND relation_key = 'projects'
        AND item_a = $1 AND item_b_tenant_id = $2 AND ($3::uuid[] IS NULL OR item_b = ANY($3::uuid[]))`,
    [originalId, spaceTenantId, projectIds ?? null],
  );
  return deleted.rowCount ?? 0;
}

/** The pointer of two items by one relation, written again with the metadata given. */
export async function upsertPersonalSpaceLink(
  client: PoolClient,
  link: Omit<PersonalSpaceLinkInput, "id">,
): Promise<{ id: string; metadata: unknown }> {
  const { rows } = await client.query<{ id: string; metadata: unknown }>(
    `INSERT INTO personal_space_links
       (database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
     ON CONFLICT (tenant_id, item_a, item_b, database_key, relation_key)
       DO UPDATE SET metadata = EXCLUDED.metadata
     RETURNING id, metadata`,
    [link.databaseKey, link.relationKey, link.itemATenantId, link.itemA, link.itemBTenantId, link.itemB, link.metadata],
  );
  const written = rows[0];
  if (!written) throw new Error("A pointer was not written");
  return written;
}

/** `null` when there is no pointer between the two. */
export async function deletePersonalSpaceLinkOfEnds(
  client: PoolClient,
  link: Pick<PersonalSpaceLinkInput, "databaseKey" | "relationKey" | "itemA" | "itemB">,
): Promise<{ id: string; metadata: unknown } | null> {
  const { rows, rowCount } = await client.query<{ id: string; metadata: unknown }>(
    `DELETE FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND item_a = $1 AND item_b = $2 AND database_key = $3
        AND relation_key = $4
      RETURNING id, metadata`,
    [link.itemA, link.itemB, link.databaseKey, link.relationKey],
  );
  return rowCount ? (rows[0] ?? null) : null;
}

/** The items the pointers of one relation of an item lead to, each pointer locked to the end of the transaction. */
export async function lockPointerTargets(
  client: PoolClient,
  end: PointerEnd,
): Promise<{ id: string; itemId: string }[]> {
  const [own, other] = end.side === "a" ? ["item_a", "item_b"] : ["item_b", "item_a"];
  const { rows } = await client.query<{ id: string; item_id: string }>(
    `SELECT id, ${other} AS item_id FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND ${own} = $1 AND database_key = $2 AND relation_key = $3
      ORDER BY id FOR UPDATE`,
    [end.itemId, end.databaseKey, end.relationKey],
  );
  return rows.map((row) => ({ id: row.id, itemId: row.item_id }));
}
