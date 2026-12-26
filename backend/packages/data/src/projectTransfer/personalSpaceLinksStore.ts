// SQL for `personal_space_links`: the pointers a person keeps where an edge led out of a project that moved, with both
// ends as tenant and item. An end is no foreign key, since the item it names is in another tenant.
import type { PoolClient } from "pg";
import { requireAffectedRows } from "../db/pool.js";
import { requireRowCount } from "./movedRows.js";
import { DATABASE_KEY_SQL } from "./systemSchema.js";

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

// A mail thread's link to a project of a space is the pointer of its `Threads.project` edge: `item_a` the thread's item
// in the tenant in scope, `item_b` the project in the space.

export interface MailThreadLink {
  threadItemId: string;
  spaceId: string;
  projectId: string;
}

/**
 * `false` when the link is there already. Either way it counts as asked for now (`metadata.askedAt`), so an older
 * removal leaves it, while its place among the thread's links stays.
 */
export async function upsertMailThreadLink(client: PoolClient, link: MailThreadLink): Promise<boolean> {
  const { rows } = await client.query<{ inserted: boolean }>(
    `INSERT INTO personal_space_links
       (database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b, metadata)
     VALUES ('threads', 'project', app_tenant_default(), $1, $2, $3, jsonb_build_object('askedAt', now()))
     ON CONFLICT (tenant_id, item_a, item_b, database_key, relation_key) DO UPDATE SET metadata = EXCLUDED.metadata
     RETURNING (xmax = 0) AS inserted`,
    [link.threadItemId, link.spaceId, link.projectId],
  );
  return rows[0]?.inserted === true;
}

export async function listMailThreadLinks(
  client: PoolClient,
  filter: { threadItemIds?: readonly string[]; spaceId?: string; projectId?: string },
): Promise<MailThreadLink[]> {
  const { rows } = await client.query<{ item_a: string; item_b_tenant_id: string; item_b: string }>(
    `SELECT item_a, item_b_tenant_id, item_b FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND database_key = 'threads' AND relation_key = 'project'
        AND item_a_tenant_id = tenant_id AND item_b_tenant_id <> tenant_id
        AND ($1::uuid[] IS NULL OR item_a = ANY($1)) AND ($2::uuid IS NULL OR item_b_tenant_id = $2)
        AND ($3::uuid IS NULL OR item_b = $3)
      ORDER BY created_at, id`,
    [filter.threadItemIds ?? null, filter.spaceId ?? null, filter.projectId ?? null],
  );
  return rows.map((row) => ({ threadItemId: row.item_a, spaceId: row.item_b_tenant_id, projectId: row.item_b }));
}

/**
 * The thread links to `spaceId` that no request asked for: the move of a project cut them from `Threads.project` edges.
 * In order of thread and project, after `after`.
 */
export async function listUnaskedMailThreadLinks(
  client: PoolClient,
  spaceId: string,
  page: { after: MailThreadLink | null; limit: number },
): Promise<MailThreadLink[]> {
  const { rows } = await client.query<{ item_a: string; item_b: string }>(
    `SELECT item_a, item_b FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND database_key = 'threads' AND relation_key = 'project'
        AND item_a_tenant_id = tenant_id AND item_b_tenant_id = $1 AND metadata->>'askedAt' IS NULL
        AND ($2::uuid IS NULL OR (item_a, item_b) > ($2, $3::uuid))
      ORDER BY item_a, item_b LIMIT $4`,
    [spaceId, page.after?.threadItemId ?? null, page.after?.projectId ?? null, page.limit],
  );
  return rows.map((row) => ({ threadItemId: row.item_a, spaceId, projectId: row.item_b }));
}

/** `false` when none was deleted. */
export async function deleteMailThreadLinks(
  client: PoolClient,
  filter: { threadItemId: string; spaceId?: string; projectId?: string; askedNotAfter?: string },
): Promise<boolean> {
  const { rowCount } = await client.query(
    `DELETE FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND database_key = 'threads' AND relation_key = 'project'
        AND item_a_tenant_id = tenant_id AND item_b_tenant_id <> tenant_id AND item_a = $1
        AND ($2::uuid IS NULL OR item_b_tenant_id = $2) AND ($3::uuid IS NULL OR item_b = $3)
        AND ($4::timestamptz IS NULL OR metadata->>'askedAt' IS NULL
          OR (metadata->>'askedAt')::timestamptz <= $4)`,
    [filter.threadItemId, filter.spaceId ?? null, filter.projectId ?? null, filter.askedNotAfter ?? null],
  );
  return (rowCount ?? 0) > 0;
}

/** Gives the links of one thread to another; a link both have stays once. */
export async function moveMailThreadLinks(client: PoolClient, fromItemId: string, toItemId: string): Promise<void> {
  // The link keeps when it was asked for, so a removal made before a merge still counts it as older.
  await client.query(
    `INSERT INTO personal_space_links
       (database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b, metadata, created_at)
     SELECT database_key, relation_key, item_a_tenant_id, $2, item_b_tenant_id, item_b, metadata, created_at
       FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND database_key = 'threads' AND relation_key = 'project'
        AND item_a_tenant_id = tenant_id AND item_a = $1 AND item_b_tenant_id <> tenant_id
     ON CONFLICT (tenant_id, item_a, item_b, database_key, relation_key) DO UPDATE
       SET metadata = CASE
         WHEN (EXCLUDED.metadata->>'askedAt')::timestamptz > (personal_space_links.metadata->>'askedAt')::timestamptz
         THEN EXCLUDED.metadata ELSE personal_space_links.metadata END`,
    [fromItemId, toItemId],
  );
  await deleteMailThreadLinks(client, { threadItemId: fromItemId });
}

/** A pointer from an item of the tenant in scope into a space, as the value of one of its relation properties. */
export interface SpaceTarget {
  propertyId: string;
  itemId: string;
  targetId: string;
  spaceId: string;
}

/**
 * The targets, in spaces the tenant's person is an active member of, of the relation properties `propertyIds` of
 * `itemIds`, oldest first. A mail thread's projects are left out: the thread's own routes answer them.
 */
export async function listSpaceTargets(
  client: PoolClient,
  itemIds: readonly string[],
  propertyIds: readonly string[],
): Promise<SpaceTarget[]> {
  if (itemIds.length === 0 || propertyIds.length === 0) return [];
  const { rows } = await client.query<{ property_id: string; item_id: string; target_id: string; space_id: string }>(
    `WITH pointer AS (
       SELECT database_key, relation_key, true AS side_a, item_a AS item_id, item_b AS target_id,
              item_b_tenant_id AS space_id, created_at, id
         FROM personal_space_links
        WHERE tenant_id = app_tenant_default() AND item_a_tenant_id = tenant_id AND item_b_tenant_id <> tenant_id
          AND item_a = ANY($1::uuid[])
       UNION ALL
       SELECT database_key, relation_key, false, item_b, item_a, item_a_tenant_id, created_at, id
         FROM personal_space_links
        WHERE tenant_id = app_tenant_default() AND item_b_tenant_id = tenant_id AND item_a_tenant_id <> tenant_id
          AND item_b = ANY($1::uuid[])
     )
     SELECT p.id AS property_id, pointer.item_id, pointer.target_id, pointer.space_id
       FROM pointer
       JOIN databases d ON d.tenant_id = app_tenant_default()
         AND coalesce(${DATABASE_KEY_SQL}, d.id::text) = pointer.database_key
       JOIN properties a ON a.tenant_id = d.tenant_id AND a.database_id = d.id AND a.key = pointer.relation_key
       JOIN relation_definitions rd ON rd.tenant_id = a.tenant_id AND rd.property_id_a = a.id
       JOIN properties p ON p.tenant_id = rd.tenant_id
         AND p.id = CASE WHEN pointer.side_a THEN rd.property_id_a ELSE rd.property_id_b END
      WHERE p.id = ANY($2::uuid[]) AND NOT (pointer.database_key = 'threads' AND pointer.relation_key = 'project')
        AND EXISTS (SELECT 1 FROM users person
              JOIN tenant_memberships m ON m.user_id = person.id AND m.state = 'active'
              JOIN tenants space ON space.id = m.tenant_id AND space.kind = 'space' AND space.status = 'active'
             WHERE person.tenant_id = app_tenant_default() AND m.tenant_id = pointer.space_id)
      ORDER BY pointer.created_at, pointer.id`,
    [itemIds, propertyIds],
  );
  return rows.map((row) => ({
    propertyId: row.property_id,
    itemId: row.item_id,
    targetId: row.target_id,
    spaceId: row.space_id,
  }));
}

/**
 * The pointers that hold the value of the relation `$1` for the item `$3` on side A (`$2`) or side B.
 * A mail thread's projects are not such a value: a thread has any number of them.
 */
const POINTERS_OF_END_SQL = `link.tenant_id = app_tenant_default() AND rd.tenant_id = link.tenant_id AND rd.id = $1
    AND a.tenant_id = rd.tenant_id AND a.id = rd.property_id_a AND d.tenant_id = a.tenant_id AND d.id = a.database_id
    AND link.database_key = coalesce(${DATABASE_KEY_SQL}, d.id::text) AND link.relation_key = a.key
    AND CASE WHEN $2::boolean THEN link.item_a ELSE link.item_b END = $3
    AND NOT (link.database_key = 'threads' AND link.relation_key = 'project')`;

/** The other ends of those pointers, as far as a read shows them: in spaces the person is an active member of. */
export async function listPointerTargets(
  client: PoolClient,
  end: { definitionId: string; sideA: boolean; itemId: string },
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT CASE WHEN $2::boolean THEN link.item_b ELSE link.item_a END AS id
       FROM personal_space_links link, relation_definitions rd, properties a, databases d
      WHERE ${POINTERS_OF_END_SQL}
        AND EXISTS (SELECT 1 FROM users person
              JOIN tenant_memberships m ON m.user_id = person.id AND m.state = 'active'
              JOIN tenants space ON space.id = m.tenant_id AND space.kind = 'space' AND space.status = 'active'
             WHERE person.tenant_id = app_tenant_default()
               AND m.tenant_id IN (link.item_a_tenant_id, link.item_b_tenant_id))`,
    [end.definitionId, end.sideA, end.itemId],
  );
  return rows.map((row) => row.id);
}

/** Deletes those pointers, but the ones to `keep`; returns how many went. */
export async function deletePointersOfEnd(
  client: PoolClient,
  end: { definitionId: string; sideA: boolean; itemId: string },
  keep: readonly string[] = [],
): Promise<number> {
  const result = await client.query(
    `DELETE FROM personal_space_links link USING relation_definitions rd, properties a, databases d
      WHERE ${POINTERS_OF_END_SQL}
        AND CASE WHEN $2::boolean THEN link.item_b ELSE link.item_a END <> ALL($4::uuid[])`,
    [end.definitionId, end.sideA, end.itemId, keep],
  );
  return result.rowCount ?? 0;
}

/** Keeps a pointer from an item of the tenant in scope as side A or B of a relation to an item of a space. */
export async function insertPointerOfEnd(
  client: PoolClient,
  end: { databaseKey: string; relationKey: string; sideA: boolean; itemId: string },
  target: { spaceId: string; itemId: string },
): Promise<void> {
  await client.query(
    `INSERT INTO personal_space_links (database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b)
     SELECT $1, $2,
            CASE WHEN $3::boolean THEN app_tenant_default() ELSE $5::uuid END,
            CASE WHEN $3::boolean THEN $4::uuid ELSE $6::uuid END,
            CASE WHEN $3::boolean THEN $5::uuid ELSE app_tenant_default() END,
            CASE WHEN $3::boolean THEN $6::uuid ELSE $4::uuid END
     ON CONFLICT (tenant_id, item_a, item_b, database_key, relation_key) DO NOTHING`,
    [end.databaseKey, end.relationKey, end.sideA, end.itemId, target.spaceId, target.itemId],
  );
}
