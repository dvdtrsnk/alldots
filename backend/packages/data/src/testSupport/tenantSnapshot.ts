import type { Pool } from "pg";
import { z } from "zod";

/** Every row of every tenant table of one tenant, as JSON text by table; two are equal exactly when the rows are. */
export type TenantSnapshot = ReadonlyMap<string, readonly string[]>;

/** Reads the tables the catalog marks as tenant tables, so one a later change adds is in it too. */
export async function snapshotTenant(adminPool: Pool, tenantId: string): Promise<TenantSnapshot> {
  const { rows: tables } = await adminPool.query<{ name: string }>(
    `SELECT c.relname::text AS name FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
        AND obj_description(c.oid, 'pg_class') = 'alldots:tenancy=tenant' ORDER BY 1`,
  );
  if (tables.length === 0) throw new Error("The catalog has no tenant table");
  // The names come from the catalog.
  const { rows } = await adminPool.query<{ name: string; row: string }>(
    tables
      .map(({ name }) => `SELECT '${name}' AS name, to_jsonb(x)::text AS row FROM "${name}" x WHERE tenant_id = $1`)
      .join(" UNION ALL "),
    [tenantId],
  );
  const snapshot = new Map<string, string[]>();
  for (const { name, row } of rows) snapshot.set(name, [...(snapshot.get(name) ?? []), row]);
  for (const stored of snapshot.values()) stored.sort();
  return snapshot;
}

const snapshotRowSchema = z.record(z.string(), z.unknown());

export function readSnapshotRow(row: string): Record<string, unknown> {
  return snapshotRowSchema.parse(JSON.parse(row));
}

export interface TableDifference {
  removed: Record<string, unknown>[];
  added: Record<string, unknown>[];
}

/** The rows of each table that only one of the two has; a changed row is in both lists. */
export function differenceOf(before: TenantSnapshot, after: TenantSnapshot): Map<string, TableDifference> {
  const difference = new Map<string, TableDifference>();
  for (const table of new Set([...before.keys(), ...after.keys()])) {
    const old = new Set(before.get(table));
    const current = new Set(after.get(table));
    const only = (rows: ReadonlySet<string>, others: ReadonlySet<string>) =>
      [...rows].filter((row) => !others.has(row)).map(readSnapshotRow);
    const removed = only(old, current);
    const added = only(current, old);
    if (removed.length > 0 || added.length > 0) difference.set(table, { removed, added });
  }
  return difference;
}
