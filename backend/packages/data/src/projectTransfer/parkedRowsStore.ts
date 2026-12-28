// SQL for `project_transfer_parked_rows`: what a moved project had in its owner's tenant and cannot have in a space. The
// rows stay with the owner, tied to the space, until the project comes back. A closed list of tables, each with the
// shape its rows are read in.
import type { PoolClient } from "pg";
import { z } from "zod";
import { requireRowCount } from "./movedRows.js";

const id = z.uuid();
const json = z.record(z.string(), z.unknown());

const PARKED_ROWS = {
  /**
   * What the values of an item lost: the `tags` of a project, and the trail of a task that names events that stay; and
   * the `computed` keys of a transcription that quote other items of the owner.
   */
  items: z.object({ id, properties: json.default({}), computed: json.optional() }),
  item_origins: z.object({
    item_id: id,
    proposal_id: id,
    inbox_item_id: id.nullable(),
    source_transcript_id: id.nullable(),
    captured_at: z.string().nullable(),
    capture_channel: z.string(),
    capture_time_basis: z.string(),
  }),
  project_mail_signals: z.object({
    project_item_id: id,
    domains: z.array(z.string()),
    addresses: z.array(z.string()),
    keywords: z.array(z.string()),
  }),
  value_links: z.object({
    id,
    item_id: id,
    property_key: z.string(),
    rule_key: z.string(),
    state: z.string(),
    broken_by: z.string().nullable(),
    broken_at: z.string().nullable(),
  }),
  value_link_sources: z.object({
    id,
    link_id: id,
    source_kind: z.string(),
    source_item_id: id.nullable(),
    source_property_key: z.string(),
    domain: z.string().nullable(),
  }),
  /** A column of an inline database that points to a database that stays, and a rollup over such a column. */
  properties: z.object({
    id,
    database_id: id,
    key: z.string(),
    name: z.string().nullable(),
    type: z.string(),
    config: json,
    locked: z.boolean(),
    owner: z.string(),
    owner_process: z.string().nullable(),
    initial_position: z.number().nullable(),
  }),
  relation_definitions: z.object({
    id,
    property_id_a: id,
    property_id_b: id.nullable(),
    cardinality: z.string(),
  }),
  rollup_dependencies: z.object({
    rollup_property_id: id,
    relation_definition_id: id,
    source_database_id: id,
    source_property_key: z.string().nullable(),
  }),
  /** An edge of a relation that left while both its ends stay. */
  item_relations: z.object({ id, relation_definition_id: id, item_a: id, item_b: id, metadata: json }),
  /** The owner's private note of an item that came back, kept until the item is shared again. */
  private_notes: z.object({ item_id: id, value: z.unknown() }),
  agent_database_grants: z.object({ project_item_id: id, database_id: id, access: z.string() }),
  /**
   * A view that stays and lost its creator, or one that moved and lost a creator, or what its columns or filters named:
   * `config` as it was and `adapted` as the space got it.
   */
  views: z.object({ id, config: json.optional(), adapted: json.optional(), creator_project_item_id: id.optional() }),
  view_items: z.object({ view_id: id, item_id: id, position: z.number() }),
  /**
   * The reminders in the template of a series that moved, which are its owner's own, and the days a series that stays
   * skips because their tasks moved.
   */
  task_recurrence: z.union([
    z.object({ item_id: id, template: json }),
    z.object({ series_id: id, skipped_dates: z.array(z.string()) }),
  ]),
  /** What an action item of a transcript named and cannot name while the project is shared: its task or its person. */
  transcript_action_item_states: z.object({
    transcript_item_id: id,
    action_item_id: z.number(),
    task_item_id: id.nullable().optional(),
    owner_person_id: id.nullable().optional(),
  }),
  /** A recording request that loses the project or the Event it names, which stays on the other side. */
  recording_requests: z.object({ file_item_id: id, project_item_id: id.nullable(), event_item_id: id.nullable() }),
  /** The instructions of a project as they were when it was shared, and a proposed text its owner has not answered. */
  project_agent_guidance: z.object({
    project_item_id: id,
    markdown: z.string(),
    proposed_markdown: z.string().nullable(),
    proposed_by_name: z.string().nullable(),
  }),
  /** By the id of the space's copy: the heartbeat as the move made it, and whether the original was switched on. */
  project_heartbeats: z.object({ id, project_item_id: id, enabled: z.boolean(), made: json }),
  project_mcp_grants: z.object({
    project_item_id: id,
    mcp_tool_registration_id: id,
    granted: z.boolean(),
    created_at: z.string(),
  }),
} as const;

export type ParkedTable = keyof typeof PARKED_ROWS;
export const PARKED_TABLES: readonly string[] = Object.keys(PARKED_ROWS);
export type ParkedRow<T extends ParkedTable> = z.infer<(typeof PARKED_ROWS)[T]>;

/** Parks rows given as JSON text; `itemId` is the moved item a row belongs to, or `null`. */
export async function insertParkedRows(
  client: PoolClient,
  spaceTenantId: string,
  table: ParkedTable,
  rows: readonly { itemId: string | null; row: string }[],
): Promise<void> {
  if (rows.length === 0) return;
  const result = await client.query(
    `INSERT INTO project_transfer_parked_rows (space_tenant_id, table_name, item_id, parked_row)
     SELECT $1, $2, item_id, parked::jsonb - 'tenant_id' FROM unnest($3::uuid[], $4::text[]) AS row (item_id, parked)`,
    [spaceTenantId, table, rows.map((row) => row.itemId), rows.map((row) => row.row)],
  );
  requireRowCount(result, rows.length, "project_transfer_parked_rows insert");
}

/**
 * Deletes the rows of `table` that `where` finds and parks them in the same statement; returns how many. `itemColumn`
 * names the moved item of a row. `table` and `itemColumn` are interpolated: their types are closed lists, and `where` is
 * a constant of the caller.
 */
export async function parkTakenRows(
  client: PoolClient,
  spaceTenantId: string,
  table: Exclude<ParkedTable, "items" | "views" | "private_notes">,
  itemColumn: "item_id" | "project_item_id" | "source_item_id" | null,
  where: string,
  params: readonly unknown[],
): Promise<number> {
  const result = await client.query(
    `WITH taken AS (
       DELETE FROM ${table} x WHERE x.tenant_id = app_tenant_default() AND (${where}) RETURNING x.*
     )
     INSERT INTO project_transfer_parked_rows (space_tenant_id, table_name, item_id, parked_row)
     SELECT $${params.length + 1}, $${params.length + 2}, ${itemColumn === null ? "NULL::uuid" : `taken.${itemColumn}`},
            to_jsonb(taken) - 'tenant_id'
       FROM taken`,
    [...params, spaceTenantId, table],
  );
  return result.rowCount ?? 0;
}

/** Writes anew what is parked for the heartbeat of a space that was `id`. */
export async function replaceParkedHeartbeat(
  client: PoolClient,
  spaceTenantId: string,
  id: string,
  row: ParkedRow<"project_heartbeats">,
): Promise<void> {
  const result = await client.query(
    `UPDATE project_transfer_parked_rows SET parked_row = $3::jsonb
      WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND table_name = 'project_heartbeats'
        AND parked_row ->> 'id' = $2`,
    [spaceTenantId, id, JSON.stringify(row)],
  );
  requireRowCount({ rowCount: result.rowCount }, 1, "project_transfer_parked_rows heartbeat");
}

/** The parked rows of a table that belong to the space of a project, oldest first. */
export async function listParkedRows<T extends ParkedTable>(
  client: PoolClient,
  spaceTenantId: string,
  table: T,
): Promise<ParkedRow<T>[]> {
  const { rows } = await client.query<{ parked_row: unknown }>(
    `SELECT parked_row FROM project_transfer_parked_rows
      WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND table_name = $2 ORDER BY created_at, id`,
    [spaceTenantId, table],
  );
  const shape: z.ZodType<ParkedRow<T>> = PARKED_ROWS[table] as unknown as z.ZodType<ParkedRow<T>>;
  return rows.map((row) => shape.parse(row.parked_row));
}

/** Reads the rows of one table that are parked for the space a move leaves. */
export type ReadParked = <T extends ParkedTable>(table: T) => Promise<ParkedRow<T>[]>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function namedIds(value: unknown): string[] {
  return typeof value === "string" && UUID.test(value) ? [value] : [];
}

/** Of a parked row, the columns that decide whether it can come back: ids of the rows it hangs on. */
const REFERENCES: Readonly<Record<ParkedTable, readonly string[]>> = {
  items: ["id"],
  item_origins: ["item_id"],
  project_mail_signals: ["project_item_id"],
  value_links: ["item_id"],
  value_link_sources: ["link_id", "source_item_id"],
  properties: ["database_id"],
  relation_definitions: ["property_id_a", "property_id_b"],
  rollup_dependencies: ["rollup_property_id", "source_database_id"],
  item_relations: ["item_a", "item_b"],
  private_notes: ["item_id"],
  agent_database_grants: ["project_item_id", "database_id"],
  views: ["id", "creator_project_item_id"],
  view_items: ["view_id", "item_id"],
  task_recurrence: ["item_id", "series_id"],
  transcript_action_item_states: ["transcript_item_id", "task_item_id", "owner_person_id"],
  recording_requests: ["file_item_id", "project_item_id", "event_item_id"],
  project_agent_guidance: ["project_item_id"],
  project_heartbeats: ["project_item_id"],
  project_mcp_grants: ["project_item_id"],
};

/**
 * The parked rows of a space that a few items leaving it bring along: those that name one of `moved` and nothing that
 * is still away. `isHere` says whether an id is that of a row of the tenant in scope. Every other row stays parked.
 * `read` answers the same rows however often a table is asked for, and `deleteRead` removes them.
 */
export function movedParkedRows(
  client: PoolClient,
  spaceTenantId: string,
  moved: ReadonlySet<string>,
  isHere: (ids: readonly string[]) => Promise<ReadonlySet<string>>,
): { read: ReadParked; deleteRead: () => Promise<void> } {
  const known = new Set(moved);
  const readIds: string[] = [];
  const cache = new Map<ParkedTable, unknown[]>();
  const read: ReadParked = async <T extends ParkedTable>(table: T): Promise<ParkedRow<T>[]> => {
    const cached = cache.get(table);
    if (cached) return cached as ParkedRow<T>[];
    const { rows } = await client.query<{ id: string; parked_row: unknown }>(
      `SELECT id, parked_row FROM project_transfer_parked_rows
        WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND table_name = $2 ORDER BY created_at, id`,
      [spaceTenantId, table],
    );
    const shape: z.ZodType<ParkedRow<T>> = PARKED_ROWS[table] as unknown as z.ZodType<ParkedRow<T>>;
    const taken: ParkedRow<T>[] = [];
    for (const row of rows) {
      const parsed = shape.parse(row.parked_row);
      const named = REFERENCES[table].flatMap((column) => namedIds((parsed as Record<string, unknown>)[column]));
      if (!named.some((id) => known.has(id))) continue;
      const away = named.filter((id) => !known.has(id));
      if (away.length > 0 && (await isHere(away)).size < new Set(away).size) continue;
      // What a row brings back is there for the rows read after it.
      const own = (parsed as { id?: unknown }).id;
      if (typeof own === "string") known.add(own);
      readIds.push(row.id);
      taken.push(parsed);
    }
    cache.set(table, taken);
    return taken;
  };
  const deleteRead = async (): Promise<void> => {
    const result = await client.query(
      "DELETE FROM project_transfer_parked_rows WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])",
      [readIds],
    );
    if (result.rowCount !== readIds.length) {
      throw new Error(`Expected to delete ${readIds.length} parked rows, deleted ${result.rowCount ?? "none"}`);
    }
  };
  return { read, deleteRead };
}

/** Removes what was parked for the space of a project, but the private notes, which wait for the next sharing. */
export async function deleteParkedRows(client: PoolClient, spaceTenantId: string): Promise<void> {
  await client.query(
    `DELETE FROM project_transfer_parked_rows
      WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND table_name <> 'private_notes'`,
    [spaceTenantId],
  );
}

/** Takes the private notes of the named items, whichever space they came from. */
export async function takePrivateNotes(
  client: PoolClient,
  itemIds: readonly string[],
): Promise<ParkedRow<"private_notes">[]> {
  const { rows } = await client.query<{ parked_row: unknown }>(
    `DELETE FROM project_transfer_parked_rows
      WHERE tenant_id = app_tenant_default() AND table_name = 'private_notes' AND item_id = ANY($1::uuid[])
      RETURNING parked_row`,
    [itemIds],
  );
  return rows.map((row) => PARKED_ROWS.private_notes.parse(row.parked_row));
}

/**
 * Ties the rows parked for one space that name one of `ids`, or a row that is tied for naming one, to another space: a
 * source names the link it belongs to, and a relation the parked column it is of.
 */
export async function rekeyParkedRows(
  client: PoolClient,
  fromSpaceId: string,
  toSpaceId: string,
  ids: ReadonlySet<string>,
): Promise<void> {
  const { rows } = await client.query<{ id: string; table_name: string; parked_row: Record<string, unknown> }>(
    `SELECT id, table_name, parked_row FROM project_transfer_parked_rows
      WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1`,
    [fromSpaceId],
  );
  const known = new Set(ids);
  const named: string[] = [];
  // The tables are listed before those whose rows name theirs.
  for (const table of PARKED_TABLES.map((name) => parkedTableSchema.parse(name))) {
    for (const row of rows.filter((parked) => parked.table_name === table)) {
      if (!REFERENCES[table].some((column) => namedIds(row.parked_row[column]).some((id) => known.has(id)))) continue;
      for (const own of namedIds(row.parked_row.id)) known.add(own);
      named.push(row.id);
    }
  }
  const result = await client.query(
    `UPDATE project_transfer_parked_rows SET space_tenant_id = $2
      WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])`,
    [named, toSpaceId],
  );
  requireRowCount({ rowCount: result.rowCount }, named.length, "the move of parked rows to another space");
}

const parkedTableSchema = z.enum(Object.keys(PARKED_ROWS) as [ParkedTable, ...ParkedTable[]]);
