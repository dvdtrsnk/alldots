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

/** With `skipKept` a pointer the person has already, between the same two items, stays as it is. */
export async function insertPersonalSpaceLinks(
  client: PoolClient,
  links: readonly PersonalSpaceLinkInput[],
  { skipKept = false }: { skipKept?: boolean } = {},
): Promise<void> {
  if (links.length === 0) return;
  const result = await client.query(
    `INSERT INTO personal_space_links
       (id, database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b, metadata)
     SELECT id, database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b,
            metadata::jsonb - 'askedAt' - 'pending' - 'intoThreadId' - 'pointer'
       FROM unnest($1::uuid[], $2::text[], $3::text[], $4::uuid[], $5::uuid[], $6::uuid[], $7::uuid[], $8::text[])
         AS link (id, database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b, metadata)
     ${skipKept ? "ON CONFLICT (tenant_id, item_a, item_b, database_key, relation_key) DO NOTHING" : ""}`,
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
  if (!skipKept) requireRowCount(result, links.length, "personal_space_links insert");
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

/**
 * Makes the pointers that name an item of the space by a key of `folded` name the item it maps to; of two that then
 * say the same, one stays.
 */
export async function foldPointedItems(
  client: PoolClient,
  spaceTenantId: string,
  folded: ReadonlyMap<string, string>,
): Promise<void> {
  if (folded.size === 0) return;
  const end = (tenantId: string, id: string) => (tenantId === spaceTenantId ? (folded.get(id) ?? id) : id);
  const moved = (await lockPersonalSpaceLinks(client, spaceTenantId)).flatMap((link) => {
    const itemA = end(link.item_a_tenant_id, link.item_a);
    const itemB = end(link.item_b_tenant_id, link.item_b);
    if (itemA === link.item_a && itemB === link.item_b) return [];
    return {
      id: link.id,
      databaseKey: link.database_key,
      relationKey: link.relation_key,
      itemATenantId: link.item_a_tenant_id,
      itemA,
      itemBTenantId: link.item_b_tenant_id,
      itemB,
      metadata: link.metadata,
    };
  });
  await deletePersonalSpaceLinks(
    client,
    moved.map((link) => link.id),
  );
  await insertPersonalSpaceLinks(client, moved, { skipKept: true });
}

/** The items of the space that a pointer of the person names, the pointers locked to the end of the transaction. */
export async function listPointedSpaceItems(client: PoolClient, spaceTenantId: string): Promise<Set<string>> {
  const links = await lockPersonalSpaceLinks(client, spaceTenantId);
  return new Set(
    links.flatMap((link) => [
      ...(link.item_a_tenant_id === spaceTenantId ? [link.item_a] : []),
      ...(link.item_b_tenant_id === spaceTenantId ? [link.item_b] : []),
    ]),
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

/**
 * The pointer other than `link` that says what `link` says with these items, locked to the end of the transaction, or
 * `null`. The person has at most one.
 */
export async function lockSamePersonalSpaceLink(
  client: PoolClient,
  link: Pick<PersonalSpaceLink, "id" | "database_key" | "relation_key" | "item_a" | "item_b">,
): Promise<Pick<PersonalSpaceLink, "id" | "item_a_tenant_id" | "item_b_tenant_id" | "metadata"> | null> {
  const { rows } = await client.query<
    Pick<PersonalSpaceLink, "id" | "item_a_tenant_id" | "item_b_tenant_id" | "metadata">
  >(
    `SELECT id, item_a_tenant_id, item_b_tenant_id, metadata::text AS metadata FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND item_a = $2 AND item_b = $3 AND database_key = $4
        AND relation_key = $5 AND id <> $1
      FOR UPDATE`,
    [link.id, link.item_a, link.item_b, link.database_key, link.relation_key],
  );
  return rows[0] ?? null;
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

/** The two keys that name a relation: the database of its side A and the property there. */
export type PointerRelation = Pick<PersonalSpaceLinkInput, "databaseKey" | "relationKey">;

/** The items the pointers of the relation lead to from `itemId`, whichever side of it the item is on. */
export async function listPointedItems(
  client: PoolClient,
  itemId: string,
  relation: PointerRelation,
): Promise<string[]> {
  const { rows } = await client.query<{ other_id: string }>(
    `SELECT CASE WHEN item_a = $1 THEN item_b ELSE item_a END AS other_id FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND (item_a = $1 OR item_b = $1) AND database_key = $2
        AND relation_key = $3`,
    [itemId, relation.databaseKey, relation.relationKey],
  );
  return rows.map((row) => row.other_id);
}

/** Deletes the pointers of the relation that `itemId` is an end of and returns how many there were. */
export async function deletePointersOfItem(
  client: PoolClient,
  itemId: string,
  relation: PointerRelation,
): Promise<number> {
  const { rowCount } = await client.query(
    `DELETE FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND (item_a = $1 OR item_b = $1) AND database_key = $2
        AND relation_key = $3`,
    [itemId, relation.databaseKey, relation.relationKey],
  );
  return rowCount ?? 0;
}

/** Deletes those of the pointers that are still there and returns how many they were. */
export async function deletePersonalSpaceLinks(client: PoolClient, ids: readonly string[]): Promise<number> {
  const { rowCount } = await client.query(
    "DELETE FROM personal_space_links WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])",
    [ids],
  );
  return rowCount ?? 0;
}

export async function deletePersonalSpaceLink(client: PoolClient, id: string): Promise<void> {
  const result = await client.query(
    "DELETE FROM personal_space_links WHERE tenant_id = app_tenant_default() AND id = $1",
    [id],
  );
  requireAffectedRows(result, "personal_space_links delete");
}

type EndColumn = "item_a" | "item_b";

/** The columns of the item on `side` of a relation and of the one on its other side. */
export function endColumns(side: "a" | "b"): readonly [own: EndColumn, other: EndColumn] {
  return side === "a" ? ["item_a", "item_b"] : ["item_b", "item_a"];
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

/** Holds other writers of one relation's pointers of an item off until the transaction ends, also while it has none. */
export async function lockPointerEnd(client: PoolClient, end: PointerEnd): Promise<void> {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('pointerEnd:' || app_tenant_default()::text || ':' || $1, 0))",
    [`${end.itemId}:${end.databaseKey}:${end.relationKey}`],
  );
}

/** The items the pointers of one relation of an item lead to, each pointer locked to the end of the transaction. */
export async function lockPointerTargets(
  client: PoolClient,
  end: PointerEnd,
  { lock = true }: { lock?: boolean } = {},
): Promise<{ id: string; itemId: string }[]> {
  const [own, other] = endColumns(end.side);
  // Both column names are literals of `EndColumn`.
  const { rows } = await client.query<{ id: string; item_id: string }>(
    `SELECT id, ${other} AS item_id FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND ${own} = $1 AND database_key = $2 AND relation_key = $3
      ORDER BY id ${lock ? "FOR UPDATE" : ""}`,
    [end.itemId, end.databaseKey, end.relationKey],
  );
  return rows.map((row) => ({ id: row.id, itemId: row.item_id }));
}

// A mail thread's link to a project of a space is the pointer of its `Threads.project` edge: `item_a` the thread's item
// in the tenant in scope, `item_b` the project in the space.

export interface MailThreadLink {
  threadItemId: string;
  spaceId: string;
  projectId: string;
}

/**
 * Writes the link of an add that is asked for now (`metadata.askedAt`), so an older removal leaves it, while its place
 * among the thread's links stays. A row no add had written is the `pointer` a project's move left, and stays marked so.
 * It is `pending` until the space has the source. `inserted` is `false` when the link was there already.
 */
export async function upsertMailThreadLink(
  client: PoolClient,
  link: MailThreadLink,
): Promise<{ inserted: boolean; askedAt: string }> {
  const { rows } = await client.query<{ inserted: boolean; asked_at: string }>(
    `INSERT INTO personal_space_links
       (database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b, metadata)
     VALUES ('threads', 'project', app_tenant_default(), $1, $2, $3,
             jsonb_build_object('askedAt', now(), 'pending', true))
     ON CONFLICT (tenant_id, item_a, item_b, database_key, relation_key) DO UPDATE
       SET metadata = (personal_space_links.metadata - 'intoThreadId') || EXCLUDED.metadata || CASE
         WHEN personal_space_links.metadata ? 'pointer' OR NOT personal_space_links.metadata ? 'askedAt'
         THEN '{"pointer": true}'::jsonb ELSE '{}'::jsonb END
     RETURNING (xmax = 0) AS inserted, metadata->>'askedAt' AS asked_at`,
    [link.threadItemId, link.spaceId, link.projectId],
  );
  const [row] = rows;
  if (row === undefined) throw new Error("A mail thread link was not written");
  return { inserted: row.inserted, askedAt: row.asked_at };
}

/** An add whose source the space may not have yet. */
export interface PendingMailThreadLink {
  projectId: string;
  askedAt: string;
  /** The add of a sent answer's whole thread: its link has `metadata.intoThreadId`. */
  answer: boolean;
}

export async function listPendingMailThreadLinks(
  client: PoolClient,
  filter: { threadItemId: string; spaceId: string },
): Promise<PendingMailThreadLink[]> {
  const { rows } = await client.query<{ item_b: string; asked_at: string; answer: boolean }>(
    `SELECT item_b, metadata->>'askedAt' AS asked_at, metadata ? 'intoThreadId' AS answer
       FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND database_key = 'threads' AND relation_key = 'project'
        AND item_a_tenant_id = tenant_id AND item_a = $1 AND item_b_tenant_id = $2 AND metadata ? 'pending'
      ORDER BY created_at, id`,
    [filter.threadItemId, filter.spaceId],
  );
  return rows.map((row) => ({ projectId: row.item_b, askedAt: row.asked_at, answer: row.answer }));
}

/** Ends the pending state of the add `askedAt` names; a later one stays pending. `false` when there is no link. */
export async function confirmMailThreadLink(
  client: PoolClient,
  link: MailThreadLink,
  askedAt: string,
): Promise<boolean> {
  const { rowCount } = await client.query(
    `UPDATE personal_space_links
        SET metadata = CASE WHEN metadata->>'askedAt' = $4 THEN metadata - 'pending' - 'intoThreadId' ELSE metadata END
      WHERE tenant_id = app_tenant_default() AND database_key = 'threads' AND relation_key = 'project'
        AND item_a_tenant_id = tenant_id AND item_a = $1 AND item_b_tenant_id = $2 AND item_b = $3`,
    [link.threadItemId, link.spaceId, link.projectId, askedAt],
  );
  return (rowCount ?? 0) > 0;
}

/** The threads' pointers to the space that stand for an edge to a task or a file of it. */
export async function listThreadContentPointers(
  client: PoolClient,
  spaceTenantId: string,
): Promise<{ key: "tasks" | "attachments"; threadItemId: string; targetId: string }[]> {
  const { rows } = await client.query<{ relation_key: "tasks" | "attachments"; item_a: string; item_b: string }>(
    `SELECT relation_key, item_a, item_b FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND database_key = 'threads' AND relation_key IN ('tasks', 'attachments')
        AND item_a_tenant_id = tenant_id AND item_b_tenant_id = $1
      ORDER BY id`,
    [spaceTenantId],
  );
  return rows.map((row) => ({ key: row.relation_key, threadItemId: row.item_a, targetId: row.item_b }));
}

/** Drops what an add noted on the project links to the space; it means nothing once the link becomes an edge. */
export async function clearMailThreadLinkAddState(
  client: PoolClient,
  spaceTenantId: string,
  projectIds?: readonly string[],
): Promise<number> {
  const { rowCount } = await client.query(
    `UPDATE personal_space_links SET metadata = metadata - 'askedAt' - 'pending' - 'intoThreadId' - 'pointer'
      WHERE tenant_id = app_tenant_default() AND database_key = 'threads' AND relation_key = 'project'
        AND item_b_tenant_id = $1 AND ($2::uuid[] IS NULL OR item_b = ANY($2))`,
    [spaceTenantId, projectIds ?? null],
  );
  return rowCount ?? 0;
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
 * The thread links to `spaceId` that have no finished add: those no request asked for, which is what a move of a
 * project cut from a `Threads.project` edge, and those whose add is still `pending`. In order of thread and project, after
 * `after`.
 */
export async function listUnaddedMailThreadPointers(
  client: PoolClient,
  spaceId: string,
  page: { after: MailThreadLink | null; limit: number },
): Promise<(MailThreadLink & { pending: boolean })[]> {
  const { rows } = await client.query<{ item_a: string; item_b: string; pending: boolean }>(
    `SELECT item_a, item_b, metadata ? 'pending' AS pending FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND database_key = 'threads' AND relation_key = 'project'
        AND item_a_tenant_id = tenant_id AND item_b_tenant_id = $1
        AND (metadata->>'askedAt' IS NULL OR metadata ? 'pending')
        AND ($2::uuid IS NULL OR (item_a, item_b) > ($2, $3::uuid))
      ORDER BY item_a, item_b LIMIT $4`,
    [spaceId, page.after?.threadItemId ?? null, page.after?.projectId ?? null, page.limit],
  );
  return rows.map((row) => ({ threadItemId: row.item_a, spaceId, projectId: row.item_b, pending: row.pending }));
}

/**
 * Ends the add `askedAt` names without a source: its link goes, but the pointer of a move goes back to what it was. A later
 * ask stays. `false` when no link was deleted.
 */
export async function withdrawMailThreadLink(
  client: PoolClient,
  link: MailThreadLink,
  askedAt: string,
): Promise<boolean> {
  const pointer = await client.query(
    `UPDATE personal_space_links SET metadata = metadata - 'askedAt' - 'pending' - 'intoThreadId' - 'pointer'
      WHERE tenant_id = app_tenant_default() AND database_key = 'threads' AND relation_key = 'project'
        AND item_a_tenant_id = tenant_id AND item_a = $1 AND item_b_tenant_id = $2 AND item_b = $3
        AND metadata ? 'pointer' AND metadata->>'askedAt' = $4`,
    [link.threadItemId, link.spaceId, link.projectId, askedAt],
  );
  if (pointer.rowCount !== 0) return false;
  const { rowCount } = await client.query(
    `DELETE FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND database_key = 'threads' AND relation_key = 'project'
        AND item_a_tenant_id = tenant_id AND item_a = $1 AND item_b_tenant_id = $2 AND item_b = $3
        AND NOT metadata ? 'pointer' AND (metadata->>'askedAt')::timestamptz <= $4`,
    [link.threadItemId, link.spaceId, link.projectId, askedAt],
  );
  return (rowCount ?? 0) > 0;
}

/** `false` when none was deleted. A link no add asked for is older than any `askedNotAfter`. */
export async function deleteMailThreadLinks(
  client: PoolClient,
  filter: { threadItemId: string; spaceId?: string; projectId?: string; askedNotAfter?: string },
): Promise<boolean> {
  const { rowCount } = await client.query(
    `DELETE FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND database_key = 'threads' AND relation_key = 'project'
        AND item_a_tenant_id = tenant_id AND item_b_tenant_id <> tenant_id AND item_a = $1
        AND ($2::uuid IS NULL OR item_b_tenant_id = $2) AND ($3::uuid IS NULL OR item_b = $3)
        AND ($4::timestamptz IS NULL OR COALESCE((metadata->>'askedAt')::timestamptz, '-infinity') <= $4)`,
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
           WHEN COALESCE((EXCLUDED.metadata->>'askedAt')::timestamptz, '-infinity')
              > COALESCE((personal_space_links.metadata->>'askedAt')::timestamptz, '-infinity')
           THEN EXCLUDED.metadata ELSE personal_space_links.metadata END
         || CASE
           WHEN EXCLUDED.metadata ? 'pointer' OR personal_space_links.metadata ? 'pointer'
             OR NOT (EXCLUDED.metadata ? 'askedAt' AND personal_space_links.metadata ? 'askedAt')
           THEN '{"pointer": true}'::jsonb ELSE '{}'::jsonb END`,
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
  const values = [end.definitionId, end.sideA, end.itemId, keep];
  const others = `${POINTERS_OF_END_SQL}
    AND CASE WHEN $2::boolean THEN link.item_b ELSE link.item_a END <> ALL($4::uuid[])`;
  // Read first: a DELETE takes a table lock even with no row, and every edge write of a space would take it too.
  const found = await client.query(
    `SELECT 1 FROM personal_space_links link, relation_definitions rd, properties a, databases d
      WHERE ${others} LIMIT 1`,
    values,
  );
  if (found.rows.length === 0) return 0;
  const result = await client.query(
    `DELETE FROM personal_space_links link USING relation_definitions rd, properties a, databases d WHERE ${others}`,
    values,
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

/** `lockPointerEnd` of the parent of a shared project's root, which the pointers of `Projects.subprojects` name. */
export async function lockPointerParent(client: PoolClient, rootItemId: string): Promise<void> {
  await lockPointerEnd(client, { databaseKey: "projects", relationKey: "subprojects", side: "b", itemId: rootItemId });
}

/** Makes the pointer from a project of the tenant in scope to the root of a shared project lead from `parentId`; returns how many went. */
export async function setPointerParent(
  client: PoolClient,
  root: { spaceId: string; itemId: string },
  parentId: string | null,
): Promise<number> {
  const { rowCount } = await client.query(
    `DELETE FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND item_a_tenant_id = tenant_id AND item_b_tenant_id = $1 AND item_b = $2
        AND database_key = 'projects' AND relation_key = 'subprojects' AND item_a IS DISTINCT FROM $3::uuid`,
    [root.spaceId, root.itemId, parentId],
  );
  if (parentId === null) return rowCount ?? 0;
  await client.query(
    `INSERT INTO personal_space_links (database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b)
     VALUES ('projects', 'subprojects', app_tenant_default(), $1, $2, $3)
     ON CONFLICT (tenant_id, item_a, item_b, database_key, relation_key) DO NOTHING`,
    [parentId, root.spaceId, root.itemId],
  );
  return rowCount ?? 0;
}

/** The project of the tenant in scope that a pointer puts above the root of a shared project; `null` without one. */
export async function readPointerParent(
  client: PoolClient,
  root: { spaceId: string; itemId: string },
): Promise<string | null> {
  const { rows } = await client.query<{ item_a: string }>(
    `SELECT item_a FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND item_a_tenant_id = tenant_id AND item_b_tenant_id = $1 AND item_b = $2
        AND database_key = 'projects' AND relation_key = 'subprojects'`,
    [root.spaceId, root.itemId],
  );
  return rows[0]?.item_a ?? null;
}
