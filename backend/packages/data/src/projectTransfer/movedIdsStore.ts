// SQL for `moved_ids`: what a returned space called something that its owner's personal tenant calls otherwise.
import type { PoolClient } from "pg";
import { assertKnownValue } from "../dbRowValidation.js";

export const MOVED_ID_KINDS = [
  "database",
  "property",
  "relationDefinition",
  "item",
  "file",
  "document",
  "blob",
  "optionKey",
  "propertyKey",
] as const;
export type MovedIdKind = (typeof MOVED_ID_KINDS)[number];

export interface MovedId {
  kind: MovedIdKind;
  /** `""` for an id; for a key, the id in the space of the property or database that has it. */
  scope: string;
  oldId: string;
  newId: string;
}

/**
 * Keeps the rows whose old and new name differ. A row already kept stays as it is: a return that runs again for late
 * rows knows less than its first run did.
 */
export async function keepMovedIds(
  client: PoolClient,
  spaceTenantId: string,
  moved: readonly MovedId[],
): Promise<void> {
  const changed = moved.filter((row) => row.oldId !== row.newId);
  await client.query(
    `INSERT INTO moved_ids (space_tenant_id, kind, scope, old_id, new_id)
     SELECT $1, moved.kind, moved.scope, moved.old_id, moved.new_id
       FROM unnest($2::text[], $3::text[], $4::text[], $5::text[]) AS moved (kind, scope, old_id, new_id)
     ON CONFLICT (tenant_id, space_tenant_id, kind, scope, old_id) DO NOTHING`,
    [
      spaceTenantId,
      changed.map((row) => row.kind),
      changed.map((row) => row.scope),
      changed.map((row) => row.oldId),
      changed.map((row) => row.newId),
    ],
  );
}

export async function readMovedIds(client: PoolClient, spaceTenantId: string): Promise<MovedId[]> {
  const { rows } = await client.query<{ kind: string; scope: string; old_id: string; new_id: string }>(
    "SELECT kind, scope, old_id, new_id FROM moved_ids WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1",
    [spaceTenantId],
  );
  return rows.map((row) => ({
    kind: assertKnownValue(MOVED_ID_KINDS, row.kind, "moved id kind"),
    scope: row.scope,
    oldId: row.old_id,
    newId: row.new_id,
  }));
}
