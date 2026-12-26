import type { PoolClient } from "pg";
import { requireSingleRow, type Queryable } from "../db/pool.js";
import { assertKnownValue } from "../dbRowValidation.js";
import { lockActiveMemberUserIds } from "../tenancy/membershipsStore.js";
import { PROPERTY_TYPES, type PropertyType } from "../types.js";

/** A personal property of a database: what a read or a write needs to place a member's value. */
export interface PersonalProperty {
  id: string;
  databaseId: string;
  key: string;
  type: PropertyType;
  config: Record<string, unknown>;
}

export interface MemberPropertyValue {
  itemId: string;
  propertyId: string;
  value: unknown;
}

type PersonalPropertyDbRow = {
  id: string;
  database_id: string;
  key: string;
  type: string;
  config: Record<string, unknown>;
};

export async function listPersonalProperties(
  client: Queryable,
  databaseIds: readonly string[],
): Promise<PersonalProperty[]> {
  if (databaseIds.length === 0) return [];
  const { rows } = await client.query<PersonalPropertyDbRow>(
    `SELECT id, database_id, key, type, config
       FROM properties
      WHERE database_id = ANY($1::uuid[]) AND personal
      ORDER BY database_id, key`,
    [[...databaseIds]],
  );
  return rows.map((row) => ({
    id: row.id,
    databaseId: row.database_id,
    key: row.key,
    type: assertKnownValue(PROPERTY_TYPES, row.type, "property type"),
    config: row.config,
  }));
}

type MemberValueDbRow = { item_id: string; property_id: string; value: unknown };

export async function listMemberValues(
  client: Queryable,
  userId: string,
  itemIds: readonly string[],
  propertyIds: readonly string[],
): Promise<MemberPropertyValue[]> {
  if (itemIds.length === 0 || propertyIds.length === 0) return [];
  const { rows } = await client.query<MemberValueDbRow>(
    `SELECT item_id, property_id, value
       FROM member_property_values
      WHERE user_id = $1 AND item_id = ANY($2::uuid[]) AND property_id = ANY($3::uuid[])`,
    [userId, [...itemIds], [...propertyIds]],
  );
  return rows.map((row) => ({ itemId: row.item_id, propertyId: row.property_id, value: row.value }));
}

/** `copiedFrom` is the personal Event a pairing took the value from; any other write leaves the row without one. */
export async function upsertMemberValue(
  client: PoolClient,
  input: { userId: string; itemId: string; propertyId: string; value: unknown; copiedFrom?: string | undefined },
): Promise<void> {
  await client.query(
    `INSERT INTO member_property_values (user_id, item_id, property_id, value, copied_from)
     VALUES ($1, $2, $3, $4::jsonb, $5)
     ON CONFLICT (tenant_id, user_id, item_id, property_id)
     DO UPDATE SET value = EXCLUDED.value, copied_from = EXCLUDED.copied_from, updated_at = now()`,
    [input.userId, input.itemId, input.propertyId, JSON.stringify(input.value), input.copiedFrom ?? null],
  );
}

/** Which of the member's values of the items a pairing wrote, and from which personal Event. */
export async function listCopiedMemberValues(
  client: PoolClient,
  userId: string,
  itemIds: readonly string[],
): Promise<{ itemId: string; propertyId: string; copiedFrom: string }[]> {
  const { rows } = await client.query<{ item_id: string; property_id: string; copied_from: string }>(
    `SELECT item_id, property_id, copied_from
       FROM member_property_values
      WHERE user_id = $1 AND item_id = ANY($2::uuid[]) AND copied_from IS NOT NULL`,
    [userId, [...itemIds]],
  );
  return rows.map((row) => ({ itemId: row.item_id, propertyId: row.property_id, copiedFrom: row.copied_from }));
}

/** Whether the member had a row to delete. */
export async function deleteMemberValue(
  client: PoolClient,
  input: { userId: string; itemId: string; propertyId: string },
): Promise<boolean> {
  const result = await client.query(
    "DELETE FROM member_property_values WHERE user_id = $1 AND item_id = $2 AND property_id = $3",
    [input.userId, input.itemId, input.propertyId],
  );
  return (result.rowCount ?? 0) > 0;
}

/** Every member's rows of the item for the personal properties of its database with these keys; returns how many. */
export async function deleteItemMemberValuesByKeys(
  client: PoolClient,
  input: { databaseId: string; itemId: string; keys: readonly string[] },
): Promise<number> {
  const result = await client.query(
    `DELETE FROM member_property_values m
      USING properties p
      WHERE m.item_id = $2 AND m.property_id = p.id AND p.database_id = $1 AND p.personal AND p.key = ANY($3::text[])`,
    [input.databaseId, input.itemId, [...input.keys]],
  );
  return result.rowCount ?? 0;
}

/**
 * Holds the memberships of the active members with values on the item, whose rows `copyItemMemberValues` references. A
 * membership change holds a membership when it waits for the member's calendar bindings, so a transaction that locks a
 * binding or a series and copies values afterwards calls this before those locks.
 */
export async function lockMembersWithValues(client: PoolClient, itemId: string): Promise<void> {
  const { rows } = await client.query<{ user_id: string }>(
    "SELECT DISTINCT user_id FROM member_property_values WHERE item_id = $1",
    [itemId],
  );
  if (rows.length === 0) return;
  await lockActiveMemberUserIds(
    client,
    rows.map((row) => row.user_id),
  );
}

/**
 * Every member's rows of one item copied to another, except those of the properties `exceptKeys` names; a row the
 * member already has on the target is kept.
 */
export async function copyItemMemberValues(
  client: PoolClient,
  input: { fromItemId: string; toItemId: string; exceptKeys?: readonly string[] },
): Promise<void> {
  await client.query(
    `INSERT INTO member_property_values (user_id, item_id, property_id, value)
     SELECT m.user_id, $2, m.property_id, m.value FROM member_property_values m
       JOIN properties p ON p.id = m.property_id
      WHERE m.item_id = $1 AND p.key <> ALL($3::text[])
     ON CONFLICT (tenant_id, user_id, item_id, property_id) DO NOTHING`,
    [input.fromItemId, input.toItemId, [...(input.exceptKeys ?? [])]],
  );
}

/**
 * For each member and personal property whose value differs between the two items: every item of `itemIds` where the
 * member's value still reads as the one of `fromItemId` takes the one of `toItemId`. A member without a row reads the
 * property's default. Call holding the items, so no member is writing a value of theirs, and after
 * `copyItemMemberValues` between the two, which leaves the member a row on `toItemId` wherever the values differ.
 * Returns each member and item where a value changed, once. Only tasks' values are carried, whose rows have no
 * `copied_from`.
 */
export async function carryChangedMemberValues(
  client: PoolClient,
  input: { fromItemId: string; toItemId: string; itemIds: readonly string[] },
): Promise<{ userId: string; itemId: string }[]> {
  const { rows } = await client.query<{ user_id: string; item_id: string }>(
    `WITH changed AS (
       SELECT new.user_id, new.property_id, new.value, p.config->'default' AS default_value,
              COALESCE(old.value, p.config->'default', 'null'::jsonb) AS old_value
         FROM member_property_values new
         JOIN properties p ON p.id = new.property_id AND p.personal
         LEFT JOIN member_property_values old
           ON old.user_id = new.user_id AND old.property_id = new.property_id AND old.item_id = $1
        WHERE new.item_id = $2 AND new.value <> COALESCE(old.value, p.config->'default', 'null'::jsonb)
     ), written AS (
       INSERT INTO member_property_values (user_id, item_id, property_id, value)
       SELECT c.user_id, i.id, c.property_id, c.value
         FROM changed c
        CROSS JOIN unnest($3::uuid[]) AS i(id)
         LEFT JOIN member_property_values own
           ON own.user_id = c.user_id AND own.property_id = c.property_id AND own.item_id = i.id
        WHERE COALESCE(own.value, c.default_value, 'null'::jsonb) = c.old_value
       ON CONFLICT (tenant_id, user_id, item_id, property_id)
       DO UPDATE SET value = EXCLUDED.value, updated_at = now()
       RETURNING user_id, item_id
     )
     SELECT DISTINCT user_id, item_id FROM written ORDER BY item_id, user_id`,
    [input.fromItemId, input.toItemId, [...input.itemIds]],
  );
  return rows.map((row) => ({ userId: row.user_id, itemId: row.item_id }));
}

/** Every row of the user in the tenant in scope; returns how many were deleted. */
export async function deleteUserMemberValues(client: PoolClient, userId: string): Promise<number> {
  const result = await client.query("DELETE FROM member_property_values WHERE user_id = $1", [userId]);
  return result.rowCount ?? 0;
}

/**
 * The next `pinnedOrder` among the member's own pins of one database: the highest order of the pins whose item is
 * live, plus one. The member's pins of the database are serialized by an advisory lock held until the transaction
 * ends, so two pins by one member never take the same order.
 */
export async function nextMemberPinnedOrder(
  client: PoolClient,
  input: { userId: string; databaseId: string; pinnedPropertyId: string; pinnedOrderPropertyId: string },
): Promise<number> {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('member-pinned-order:' || $1::text || ':' || $2::text, 0))",
    [input.databaseId, input.userId],
  );
  const { rows } = await client.query<{ next_order: number }>(
    `SELECT COALESCE(MAX(CASE WHEN jsonb_typeof(o.value) = 'number' THEN (o.value #>> '{}')::double precision END), 0) + 1
              AS next_order
       FROM member_property_values pin
       JOIN items i ON i.id = pin.item_id AND i.database_id = $2 AND i.deleted_at IS NULL
       LEFT JOIN member_property_values o
         ON o.user_id = pin.user_id AND o.item_id = pin.item_id AND o.property_id = $4
      WHERE pin.user_id = $1 AND pin.property_id = $3 AND pin.value = 'true'::jsonb`,
    [input.userId, input.databaseId, input.pinnedPropertyId, input.pinnedOrderPropertyId],
  );
  return requireSingleRow(rows, "next member pinned order").next_order;
}
