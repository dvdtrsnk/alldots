// SQL for `shared_project_places`: where a shared project stands in one person's own list. The rows are in the person's
// personal tenant; `space_tenant_id` and the two project ids are no foreign keys.
import type { PoolClient } from "pg";
import { z } from "zod";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { requireAffectedRows } from "../db/pool.js";
import { ValidationError } from "../errors.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";

export interface SharedProjectPlace {
  spaceId: string;
  projectId: string;
  areas: string[];
  parentProjectId: string | null;
}

const placeRow = z.object({
  space_tenant_id: z.uuid(),
  project_item_id: z.uuid(),
  areas: z.array(z.string()),
  parent_project_id: z.uuid().nullable(),
});

const toPlace = (raw: unknown): SharedProjectPlace => {
  const row = placeRow.parse(raw);
  return {
    spaceId: row.space_tenant_id,
    projectId: row.project_item_id,
    areas: row.areas,
    parentProjectId: row.parent_project_id,
  };
};

const COLUMNS = "space_tenant_id, project_item_id, areas, parent_project_id";

/** Every row of the tenant in scope, or those of `spaceId`, in the order of space and project. */
export async function listSharedProjectPlaces(client: PoolClient, spaceId?: string): Promise<SharedProjectPlace[]> {
  const { rows } = await client.query(
    `SELECT ${COLUMNS} FROM shared_project_places
      WHERE tenant_id = app_tenant_default() AND ($1::uuid IS NULL OR space_tenant_id = $1)
      ORDER BY space_tenant_id, project_item_id`,
    [spaceId ?? null],
  );
  return rows.map(toPlace);
}

/** Writes the row of each place; an earlier row of its project is replaced. */
export async function saveSharedProjectPlaces(
  client: PoolClient,
  places: readonly SharedProjectPlace[],
): Promise<void> {
  for (const place of places) {
    requireAffectedRows(
      await client.query(
        `INSERT INTO shared_project_places (space_tenant_id, project_item_id, areas, parent_project_id)
         VALUES ($1, $2, $3::text[], $4)
         ON CONFLICT (tenant_id, project_item_id) DO UPDATE
            SET space_tenant_id = EXCLUDED.space_tenant_id, areas = EXCLUDED.areas,
                parent_project_id = EXCLUDED.parent_project_id, updated_at = now()`,
        [place.spaceId, place.projectId, place.areas, place.parentProjectId],
      ),
      "shared_project_places write",
    );
  }
}

/** Takes away the rows that name the space. */
export async function deleteSharedProjectPlacesOfSpace(client: PoolClient, spaceId: string): Promise<number> {
  const result = await client.query(
    "DELETE FROM shared_project_places WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1",
    [spaceId],
  );
  return result.rowCount ?? 0;
}

/** Takes away the row of one project. */
export async function deleteSharedProjectPlace(client: PoolClient, projectId: string): Promise<number> {
  const result = await client.query(
    "DELETE FROM shared_project_places WHERE tenant_id = app_tenant_default() AND project_item_id = $1",
    [projectId],
  );
  return result.rowCount ?? 0;
}

/** Takes the parent out of the row of one project, for a pointer that says where it stands; no row is made. */
export async function clearSharedProjectParent(client: PoolClient, projectId: string): Promise<number> {
  const result = await client.query(
    `UPDATE shared_project_places SET parent_project_id = NULL, updated_at = now()
      WHERE tenant_id = app_tenant_default() AND project_item_id = $1 AND parent_project_id IS NOT NULL`,
    [projectId],
  );
  return result.rowCount ?? 0;
}

/** Takes the option key out of the areas of every row. */
export async function removeSharedProjectArea(client: PoolClient, optionKey: string): Promise<number> {
  const result = await client.query(
    `UPDATE shared_project_places SET areas = array_remove(areas, $1), updated_at = now()
      WHERE tenant_id = app_tenant_default() AND areas @> ARRAY[$1::text]`,
    [optionKey],
  );
  return result.rowCount ?? 0;
}

export interface PlaceUpsert {
  spaceId: string;
  projectId: string;
  /** Absent keeps what the row has; a new row takes `inheritedAreas`. */
  areas?: readonly string[];
  inheritedAreas: readonly string[];
  /** Absent keeps what the row has, `null` clears it. */
  parentProjectId?: string | null;
}

/** Writes the row of one project and returns it. */
export async function upsertSharedProjectPlace(client: PoolClient, place: PlaceUpsert): Promise<SharedProjectPlace> {
  const { rows } = await client.query(
    `INSERT INTO shared_project_places (space_tenant_id, project_item_id, areas, parent_project_id)
     VALUES ($1, $2, coalesce($3::text[], $4::text[]), $5)
     ON CONFLICT (tenant_id, project_item_id) DO UPDATE
        SET space_tenant_id = EXCLUDED.space_tenant_id,
            areas = coalesce($3::text[], shared_project_places.areas),
            parent_project_id = CASE WHEN $6 THEN EXCLUDED.parent_project_id
                                     ELSE shared_project_places.parent_project_id END,
            updated_at = now()
     RETURNING ${COLUMNS}`,
    [
      place.spaceId,
      place.projectId,
      place.areas ?? null,
      place.inheritedAreas,
      place.parentProjectId ?? null,
      place.parentProjectId !== undefined,
    ],
  );
  return toPlace(rows[0]);
}

/** The area options of the person's own projects, their column held so an option cannot be removed meanwhile. */
export async function lockOwnAreaOptions(client: PoolClient): Promise<Set<string>> {
  const projects = await getDatabaseByModuleId(client, PROJECTS_MODULE_ID);
  const property = projects && (await getPropertyByKey(client, projects.id, "tags"));
  if (!property) throw new Error("The tenant has no areas of projects");
  const { rows } = await client.query<{ key: string }>(
    `SELECT option.value ->> 'key' AS key
       FROM (SELECT config FROM properties WHERE tenant_id = app_tenant_default() AND id = $1 FOR SHARE) locked
      CROSS JOIN LATERAL jsonb_array_elements(coalesce(locked.config -> 'options', '[]')) option`,
    [property.id],
  );
  return new Set(rows.map((row) => row.key));
}

/** Refuses areas that are not among the person's own options. */
export function assertOwnAreas(areas: readonly string[], options: ReadonlySet<string>): void {
  if (areas.some((area) => !options.has(area))) {
    throw new ValidationError("'areas' must be options of your projects' areas", { field: "areas" });
  }
}
