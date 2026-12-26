// SQL for `project_returned_values`: what the return of a project wrote into a person or company of the tenant in
// scope, and what a copy for another project therefore leaves out. A row goes once its value is no longer in the field,
// or its company no longer linked.
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { z } from "zod";
import { parseAddressListProperty } from "../mail/addressListParsing.js";
import { requireAffectedRows } from "../db/pool.js";
import { requireRowCount } from "./movedRows.js";

/** One text with several entries, which are compared and left out entry by entry. */
const ADDRESS_LIST_KEYS = new Set(["emails", "phones"]);

/** The key of the relation of a person to its companies. */
export const COMPANIES_PROPERTY_KEY = "companies";

/** What a value is made of: the entries of a list or of an address text, else the value itself. */
export function entriesOf(key: string, value: unknown): unknown[] {
  if (ADDRESS_LIST_KEYS.has(key) && typeof value === "string") return parseAddressListProperty(value);
  return Array.isArray(value) ? value : [value];
}

/** Whether the field has all of `value` already. */
export function holds(key: string, own: unknown, value: unknown): boolean {
  const mine = entriesOf(key, own);
  return entriesOf(key, value).every((entry) => mine.some((existing) => isDeepStrictEqual(existing, entry)));
}

export interface ReturnedValue {
  itemId: string;
  propertyId: string;
  /** One entry of the field, or the id of a linked company. */
  value: unknown;
}

export async function insertReturnedValues(
  client: PoolClient,
  projectId: string,
  values: readonly ReturnedValue[],
): Promise<void> {
  if (values.length === 0) return;
  const result = await client.query(
    `INSERT INTO project_returned_values (item_id, property_id, value, project_id)
     SELECT item_id, property_id, value::jsonb, $4
       FROM unnest($1::uuid[], $2::uuid[], $3::text[]) AS row (item_id, property_id, value)`,
    [
      values.map((v) => v.itemId),
      values.map((v) => v.propertyId),
      values.map((v) => JSON.stringify(v.value)),
      projectId,
    ],
  );
  requireRowCount(result, values.length, "project_returned_values insert");
}

/** What of each item a copy for one project leaves out: entries by property key. */
export type Withheld = Map<string, Map<string, unknown[]>>;

/** The caller holds the rows of the items locked, so no return and no write of them commits beside this read. */
export async function readWithheldValues(
  client: PoolClient,
  projectId: string | null,
  itemIds: readonly string[],
): Promise<Withheld> {
  const { rows } = await client.query<{ item_id: string; key: string; value: unknown }>(
    `SELECT v.item_id, p.key, v.value FROM project_returned_values v
       JOIN properties p ON p.tenant_id = v.tenant_id AND p.id = v.property_id AND p.type <> 'relation'
      WHERE v.tenant_id = app_tenant_default() AND v.item_id = ANY($1::uuid[]) AND v.project_id IS DISTINCT FROM $2`,
    [itemIds, projectId],
  );
  const withheld: Withheld = new Map();
  for (const row of rows) {
    const byKey = withheld.get(row.item_id) ?? new Map<string, unknown[]>();
    byKey.set(row.key, [...(byKey.get(row.key) ?? []), row.value]);
    withheld.set(row.item_id, byKey);
  }
  return withheld;
}

/** The properties of one item without what is withheld from them; a field with nothing left is left out. */
export function withoutWithheld(
  properties: Readonly<Record<string, unknown>>,
  withheld: ReadonlyMap<string, unknown[]> | undefined,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...properties };
  for (const [key, left] of withheld ?? []) {
    const value = result[key];
    if (value === undefined || value === null) continue;
    const entries = entriesOf(key, value);
    const kept = entries.filter((entry) => !left.some((gone) => isDeepStrictEqual(gone, entry)));
    if (kept.length === entries.length) continue;
    if (kept.length === 0) delete result[key];
    else if (Array.isArray(value)) result[key] = kept;
    else result[key] = kept.join(typeof value === "string" && value.includes("\n") ? "\n" : ", ");
  }
  return result;
}

const propertiesSchema = z.record(z.string(), z.unknown());

/** Drops the rows of the item whose value is no longer in its field, after a write of it. */
export async function pruneReturnedValues(client: PoolClient, itemId: string): Promise<void> {
  const { rows } = await client.query<{ id: string; key: string; value: unknown; properties: unknown }>(
    `SELECT v.id, p.key, v.value, i.properties FROM project_returned_values v
       JOIN properties p ON p.tenant_id = v.tenant_id AND p.id = v.property_id AND p.type <> 'relation'
       JOIN items i ON i.tenant_id = v.tenant_id AND i.id = v.item_id
      WHERE v.tenant_id = app_tenant_default() AND v.item_id = $1
        FOR UPDATE OF v`,
    [itemId],
  );
  const gone = rows.filter((row) => {
    const field = propertiesSchema.parse(row.properties)[row.key];
    return (
      field === undefined ||
      field === null ||
      !entriesOf(row.key, field).some((entry) => isDeepStrictEqual(entry, row.value))
    );
  });
  // Whether the year is known says something of one date only, so it goes with it.
  const dateGone = gone.some((row) => row.key === "birthday");
  await deleteReturnedValues(
    client,
    rows.filter((row) => gone.includes(row) || (dateGone && row.key === "birthdayYearKnown")).map((row) => row.id),
  );
}

/** Drops the rows of a company that one of the items is no longer linked to. */
export async function pruneReturnedCompanies(client: PoolClient, itemIds: readonly string[]): Promise<void> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT v.id FROM project_returned_values v
       JOIN properties p ON p.tenant_id = v.tenant_id AND p.id = v.property_id AND p.type = 'relation'
      WHERE v.tenant_id = app_tenant_default() AND v.item_id = ANY($1::uuid[])
        AND NOT EXISTS (
          SELECT 1 FROM item_relations edge
            JOIN relation_definitions rd ON rd.tenant_id = edge.tenant_id AND rd.id = edge.relation_definition_id
           WHERE edge.tenant_id = v.tenant_id AND (rd.property_id_a = v.property_id OR rd.property_id_b = v.property_id)
             AND ((edge.item_a = v.item_id AND to_jsonb(edge.item_b::text) = v.value)
               OR (edge.item_b = v.item_id AND to_jsonb(edge.item_a::text) = v.value)))
        FOR UPDATE OF v`,
    [itemIds],
  );
  await deleteReturnedValues(
    client,
    rows.map((row) => row.id),
  );
}

async function deleteReturnedValues(client: PoolClient, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  // The caller locked the rows when it read them, so none of them is gone.
  requireAffectedRows(
    await client.query(
      "DELETE FROM project_returned_values WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])",
      [ids],
    ),
    "project_returned_values delete",
  );
}

/**
 * SQL that holds for an edge of `edge` a copy for the project of parameter `projectParam` may show: not one a return of
 * another project made between a person and a company. Only constants of the caller are interpolated.
 */
export function crossingEdgeSql(edge: string, projectParam: number): string {
  return `NOT EXISTS (
    SELECT 1 FROM project_returned_values v
      JOIN relation_definitions rd ON rd.tenant_id = v.tenant_id AND v.property_id IN (rd.property_id_a, rd.property_id_b)
     WHERE v.tenant_id = ${edge}.tenant_id AND v.project_id IS DISTINCT FROM $${projectParam} AND rd.id = ${edge}.relation_definition_id
       AND ((v.item_id = ${edge}.item_a AND v.value = to_jsonb(${edge}.item_b::text))
         OR (v.item_id = ${edge}.item_b AND v.value = to_jsonb(${edge}.item_a::text))))`;
}
