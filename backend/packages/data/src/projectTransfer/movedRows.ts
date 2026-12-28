// How whole rows leave one tenant and come to another: taken with `DELETE ... RETURNING` as JSON text, which keeps ids,
// versions and times to the microsecond, and inserted from it. The callers name tables and columns of this file's lists
// only; every value is a parameter.
import type { PoolClient } from "pg";

/** The tables whose rows cross as they are. */
export type MovedTable =
  | "databases"
  | "properties"
  | "relation_definitions"
  | "rollup_dependencies"
  | "items"
  | "views"
  | "task_recurrence"
  | "task_habits"
  | "project_kept_dates"
  | "idempotency_keys"
  | "value_links"
  | "value_link_sources"
  | "agent_database_grants"
  | "item_search_index"
  | "view_items"
  | "item_origins"
  | "project_mail_signals"
  | "idempotent_responses"
  | "project_heartbeats"
  | "shared_mail_sources"
  | "shared_mail_messages"
  | "docs"
  | "doc_snapshots"
  | "doc_updates"
  | "doc_history_updates"
  | "doc_snapshot_history"
  | "recording_requests"
  | "transcript_action_item_states"
  | "item_automation"
  | "mail_threads"
  | "mail_message_meta"
  | "mail_attachments"
  | "mail_thread_aliases";

const MAX_BATCH_ROWS = 1_000;
const MAX_BATCH_CHARACTERS = 8_000_000;

/** Deletes the rows of the tenant in scope that `where` finds and returns each as JSON text. */
export async function takeRows(
  client: PoolClient,
  table: MovedTable,
  where: string,
  params: readonly unknown[],
): Promise<string[]> {
  const { rows } = await client.query<{ row: string }>(
    `DELETE FROM ${table} x WHERE x.tenant_id = app_tenant_default() AND (${where}) RETURNING to_jsonb(x)::text AS row`,
    [...params],
  );
  return rows.map((row) => row.row);
}

/**
 * Inserts rows of `takeRows` into the tenant in scope. `columns` holds the SQL of each column that is not taken over:
 * it reads the old row as `x` and its parameters from `$2` on. Throws when not every row was inserted.
 */
export async function insertRows(
  client: PoolClient,
  table: MovedTable,
  rows: readonly string[],
  columns: Readonly<Record<string, string>> = {},
  params: readonly unknown[] = [],
  /** `skip`: a row whose key the target has already stays as the target has it. */
  onConflict: "throw" | "skip" = "throw",
): Promise<void> {
  if (rows.length === 0) return;
  const { rows: catalog } = await client.query<{ name: string }>(
    `SELECT attname::text AS name FROM pg_attribute
      WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped AND attname <> 'tenant_id' ORDER BY attnum`,
    [table],
  );
  const names = catalog.map((column) => column.name);
  const sql = `INSERT INTO ${table} (${names.map((name) => `"${name}"`).join(", ")})
     SELECT ${names.map((name) => columns[name] ?? `x."${name}"`).join(", ")}
       FROM jsonb_populate_recordset(null::${table}, $1::jsonb) x
     ${onConflict === "skip" ? "ON CONFLICT DO NOTHING" : ""}`;
  let inserted = 0;
  for (const batch of batches(rows)) {
    inserted += (await client.query(sql, [`[${batch.join(",")}]`, ...params])).rowCount ?? 0;
  }
  if (onConflict === "throw") requireRowCount({ rowCount: inserted }, rows.length, `the insert of moved ${table}`);
}

function* batches(rows: readonly string[]): Generator<readonly string[]> {
  let start = 0;
  let characters = 0;
  for (const [index, row] of rows.entries()) {
    if (index > start && (index - start === MAX_BATCH_ROWS || characters + row.length > MAX_BATCH_CHARACTERS)) {
      yield rows.slice(start, index);
      start = index;
      characters = 0;
    }
    characters += row.length;
  }
  yield rows.slice(start);
}

/** Throws unless a statement affected exactly the rows it was made for. */
export function requireRowCount(result: { rowCount: number | null }, expected: number, context: string): void {
  if (result.rowCount !== expected) {
    throw new Error(`Expected ${context} to affect ${expected} rows, got ${result.rowCount ?? "null"}`);
  }
}

/**
 * Throws when a row of the tenant in scope still refers to one of `ids` by a foreign key, whatever the key does on a
 * delete: such a row would go with the parent, lose its reference or refuse the delete. Called right before the parents
 * are deleted, in a statement of its own, so it sees what was committed until then.
 */
export async function assertUnreferenced(
  client: PoolClient,
  parent: "items" | "databases" | "properties" | "relation_definitions" | "views" | "value_links",
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  const { rows: keys } = await client.query<{ child: string; column_name: string }>(
    `SELECT DISTINCT child.relname::text AS child, col.attname::text AS column_name
       FROM pg_constraint key
       JOIN pg_class child ON child.oid = key.conrelid
       JOIN pg_attribute col ON col.attrelid = key.conrelid AND col.attnum = ANY(key.conkey) AND col.attname <> 'tenant_id'
      WHERE key.contype = 'f' AND key.confrelid = $1::regclass
      ORDER BY 1, 2`,
    [parent],
  );
  if (keys.length === 0) return;
  // The names come from the catalog.
  const checks = keys.map(
    ({ child, column_name: column }) =>
      `SELECT '${child}.${column}' AS found
        WHERE EXISTS (SELECT 1 FROM "${child}" WHERE tenant_id = app_tenant_default() AND "${column}" = ANY($1::uuid[]))`,
  );
  const { rows } = await client.query<{ found: string }>(checks.join(" UNION ALL "), [ids]);
  if (rows.length > 0) {
    throw new Error(`Rows would be lost with the moved ${parent}: ${rows.map((row) => row.found).join(", ")}`);
  }
}
