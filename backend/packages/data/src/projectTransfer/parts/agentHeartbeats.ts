// A heartbeat row as a move reads and writes it.
import type { PoolClient } from "pg";
import { z } from "zod";
import { insertRows } from "../movedRows.js";

const json = z.record(z.string(), z.unknown());

/** The columns a move reads or changes; the others cross as they are. */
export const heartbeatRowSchema = z.looseObject({
  id: z.uuid(),
  project_item_id: z.uuid(),
  name: z.string(),
  rule: json,
  action_id: z.string(),
  action_config: json,
  enabled: z.boolean(),
  next_fire_at: z.string().nullable(),
  last_fired_at: z.string().nullable(),
  updated_by: z.uuid().nullable(),
  review_required: z.boolean(),
});

export type MovedHeartbeat = z.infer<typeof heartbeatRowSchema>;

/** The heartbeats of the named projects that no earlier move took away, locked. */
export async function lockHeartbeats(client: PoolClient, projectItemIds: readonly string[]): Promise<MovedHeartbeat[]> {
  const { rows } = await client.query<{ row: string }>(
    `SELECT to_jsonb(h)::text AS row FROM project_heartbeats h
      WHERE h.tenant_id = app_tenant_default() AND h.project_item_id = ANY($1::uuid[]) AND h.transferred_to IS NULL
      ORDER BY h.id FOR UPDATE`,
    [projectItemIds],
  );
  return rows.map((row) => heartbeatRowSchema.parse(JSON.parse(row.row)));
}

export async function insertHeartbeats(client: PoolClient, rows: readonly MovedHeartbeat[]): Promise<void> {
  await insertRows(
    client,
    "project_heartbeats",
    rows.map((row) => JSON.stringify(row)),
  );
}
