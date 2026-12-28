import type { PoolClient } from "pg";
import { requireSingleRow } from "../db/pool.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors.js";
import type { CreatedBy, ViewRow } from "../types.js";
import { assertKnownValue } from "../dbRowValidation.js";
import { itemIdOfCondition } from "../views/filterConditionItem.js";
import type { FilterNode } from "../views/filterTree.js";
import { parseViewConfig, type ViewConfig } from "../views/viewConfig.js";
import { getDatabase } from "./databasesStore.js";
import { getItemsByIds, holdItems } from "./itemsStore.js";
import { isUniqueViolation } from "./propertiesStore.js";
import {
  getViewTypeDefinition,
  isBuiltinViewType,
  isKnownViewType,
  type ViewTypeRegistry,
} from "./viewTypeRegistry.js";

const CREATED_BY_VALUES: readonly CreatedBy[] = ["user", "ai_agent", "system"];
const VIEW_COLUMNS =
  "id, database_id, type, name, config, is_default, owner_module_id, created_by, creator_project_item_id";

type ViewDbRow = {
  id: string;
  database_id: string | null;
  type: string;
  name: string;
  config: Record<string, unknown>;
  is_default: boolean;
  owner_module_id: string | null;
  created_by: string;
  creator_project_item_id: string | null;
};

function mapViewRow(row: ViewDbRow): ViewRow {
  return {
    id: row.id,
    databaseId: row.database_id,
    type: row.type,
    name: row.name,
    config: row.config,
    isDefault: row.is_default,
    ownerModuleId: row.owner_module_id,
    createdBy: assertKnownValue(CREATED_BY_VALUES, row.created_by, "view created_by"),
    creatorProjectItemId: row.creator_project_item_id,
  };
}

/** Runs a view type's registered `configSchema` and `service.validateConfig`, on both create and patch. */
async function validateViewTypeConfig(
  client: PoolClient,
  type: string,
  config: ViewConfig,
  viewTypeRegistry: ViewTypeRegistry,
): Promise<void> {
  const definition = getViewTypeDefinition(viewTypeRegistry, type);
  if (definition?.configSchema) {
    const result = definition.configSchema.safeParse(config);
    if (!result.success) {
      // `details` stays a flat record of primitives: the HTTP error contract drops anything else.
      throw new ValidationError(`Invalid config for view type '${type}': ${result.error.message}`, {
        field: "config",
      });
    }
  }
  definition?.service?.validateConfig?.(config);

  // Lookups run inside the caller's tenant, so a foreign id fails like a missing one; the message
  // names the field, never the id.
  const fields = config as Record<string, unknown>;
  for (const field of definition?.referenceFields?.databaseIds ?? []) {
    const value = fields[field];
    if (typeof value === "string" && !(await getDatabase(client, value))) {
      throw new ValidationError(
        `Invalid config for view type '${type}': '${field}' does not reference an existing database`,
        { field: `config.${field}` },
      );
    }
  }
  for (const field of definition?.referenceFields?.itemIds ?? []) {
    const value = fields[field];
    if (typeof value === "string" && (await getItemsByIds(client, [value])).length === 0) {
      throw new ValidationError(
        `Invalid config for view type '${type}': '${field}' does not reference an existing item`,
        { field: `config.${field}` },
      );
    }
  }
}

/** The items a view's filter and its type's reference fields name. */
function namedItemIds(type: string, config: ViewConfig, viewTypeRegistry: ViewTypeRegistry): Set<string> {
  const ids = new Set<string>();
  const collect = (node: FilterNode): void => {
    switch (node.type) {
      case "and":
      case "or":
        node.nodes.forEach(collect);
        break;
      case "not":
        collect(node.node);
        break;
      default: {
        const id = itemIdOfCondition(node);
        if (id !== null) ids.add(id);
      }
    }
  };
  if (config.filter) collect(config.filter);
  for (const field of getViewTypeDefinition(viewTypeRegistry, type)?.referenceFields?.itemIds ?? []) {
    const value = config[field];
    if (typeof value === "string") ids.add(value.toLowerCase());
  }
  return ids;
}

/**
 * Holds the items `config` names, which no foreign key ties to the view, and refuses one that is not there. An item
 * the stored configuration already named may be gone.
 */
async function holdNamedItems(client: PoolClient, named: Set<string>, storedNamed: Set<string>): Promise<void> {
  const held = new Set((await holdItems(client, [...named])).map((item) => item.id));
  for (const id of named) {
    if (!held.has(id) && !storedNamed.has(id)) {
      throw new ValidationError("The view names an item that does not exist", { field: "config" });
    }
  }
}

export interface CreateViewInput {
  /** Set for a linked/filtered view; omit/null for a curated view. */
  databaseId?: string | null;
  type: string;
  name: string;
  config?: Record<string, unknown>;
  isDefault?: boolean;
  ownerModuleId?: string;
  createdBy?: CreatedBy;
  /** Required exactly when `createdBy === 'ai_agent'` (enforced by the choke point, not here). */
  creatorProjectItemId?: string | null;
}

export async function createView(
  client: PoolClient,
  input: CreateViewInput,
  viewTypeRegistry: ViewTypeRegistry,
): Promise<ViewRow> {
  const createdBy = input.createdBy ?? "user";
  if (createdBy === "ai_agent" && input.isDefault) {
    throw new ForbiddenError(
      "is_default cannot be set by an agent, not even on its own view",
      { field: "isDefault" },
      "owner_violation",
    );
  }
  if (!isKnownViewType(viewTypeRegistry, input.type)) {
    throw new ValidationError(`Unknown view type '${input.type}'; register it via the view-type registry first`, {
      field: "type",
    });
  }
  if (input.ownerModuleId && isBuiltinViewType(input.type)) {
    throw new ValidationError("ownerModuleId may only be set for a custom, module-registered view type", {
      field: "ownerModuleId",
    });
  }

  const config = parseViewConfig(input.config ?? {});
  const isCurated = config.membership === "manual";
  if (isCurated && input.databaseId) {
    throw new ValidationError("A curated view (config.membership = 'manual') cannot have a databaseId", {
      field: "databaseId",
    });
  }
  if (!isCurated && !input.databaseId) {
    throw new ValidationError("A filtered/linked view requires a databaseId", { field: "databaseId" });
  }
  if (input.databaseId) {
    const database = await getDatabase(client, input.databaseId);
    if (!database) throw new NotFoundError(`Database ${input.databaseId} not found`);
  }

  await validateViewTypeConfig(client, input.type, config, viewTypeRegistry);
  await holdNamedItems(client, namedItemIds(input.type, config, viewTypeRegistry), new Set());

  try {
    const { rows } = await client.query<ViewDbRow>(
      `INSERT INTO views (database_id, type, name, config, is_default, owner_module_id, created_by, creator_project_item_id)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8)
       RETURNING ${VIEW_COLUMNS}`,
      [
        input.databaseId ?? null,
        input.type,
        input.name,
        JSON.stringify(config),
        input.isDefault ?? false,
        input.ownerModuleId ?? null,
        createdBy,
        input.creatorProjectItemId ?? null,
      ],
    );
    return mapViewRow(requireSingleRow(rows, "views row"));
  } catch (err) {
    if (isUniqueViolation(err, "views_one_default_per_db")) {
      throw new ConflictError(`Database ${input.databaseId} already has a default view`, { field: "isDefault" });
    }
    if (isUniqueViolation(err, "views_database_system_key_uq")) {
      throw new ConflictError(`Database ${input.databaseId} already has a view with this systemKey`, {
        field: "config.systemKey",
      });
    }
    throw err;
  }
}

export async function getView(client: PoolClient, id: string): Promise<ViewRow | null> {
  const { rows } = await client.query<ViewDbRow>(`SELECT ${VIEW_COLUMNS} FROM views WHERE id = $1`, [id]);
  return rows[0] ? mapViewRow(rows[0]) : null;
}

/** Holds the row lock until the caller's transaction ends, so a guard or merge decided on it cannot go stale. */
export async function getViewForUpdate(client: PoolClient, id: string): Promise<ViewRow | null> {
  const { rows } = await client.query<ViewDbRow>(`SELECT ${VIEW_COLUMNS} FROM views WHERE id = $1 FOR UPDATE`, [id]);
  return rows[0] ? mapViewRow(rows[0]) : null;
}

async function requireView(client: PoolClient, id: string): Promise<ViewRow> {
  const view = await getViewForUpdate(client, id);
  if (!view) throw new NotFoundError(`View ${id} not found`);
  return view;
}

export async function listViewsByDatabase(client: PoolClient, databaseId: string): Promise<ViewRow[]> {
  const { rows } = await client.query<ViewDbRow>(
    `SELECT ${VIEW_COLUMNS} FROM views WHERE database_id = $1 ORDER BY name, id`,
    [databaseId],
  );
  return rows.map(mapViewRow);
}

export async function listCuratedViews(client: PoolClient): Promise<ViewRow[]> {
  const { rows } = await client.query<ViewDbRow>(
    `SELECT ${VIEW_COLUMNS} FROM views WHERE database_id IS NULL ORDER BY name, id`,
  );
  return rows.map(mapViewRow);
}

export interface PatchViewInput {
  name?: string;
  config?: Record<string, unknown>;
  isDefault?: boolean;
  /** Set only by the choke point's ai_agent -> user adoption; never accepted from an API payload. */
  createdBy?: CreatedBy;
  /** Set (to `null`) only alongside `createdBy: 'user'` on that adoption. */
  creatorProjectItemId?: string | null;
}

export async function patchView(
  client: PoolClient,
  id: string,
  patch: PatchViewInput,
  viewTypeRegistry: ViewTypeRegistry,
): Promise<ViewRow> {
  const view = await requireView(client, id);

  let nextConfig: ViewConfig | undefined;
  if (patch.config !== undefined) {
    // A shallow merge, not a replace: patching just `sort` must not wipe `filter`/`propertyOrder`.
    nextConfig = parseViewConfig({ ...view.config, ...patch.config });
    const wasCurated = view.databaseId === null;
    const willBeCurated = nextConfig.membership === "manual";
    if (wasCurated !== willBeCurated) {
      throw new ValidationError("A view cannot switch between curated and filtered/linked via patch", {
        field: "config.membership",
      });
    }
    await validateViewTypeConfig(client, view.type, nextConfig, viewTypeRegistry);
    await holdNamedItems(
      client,
      namedItemIds(view.type, nextConfig, viewTypeRegistry),
      namedItemIds(view.type, parseViewConfig(view.config), viewTypeRegistry),
    );
  }

  const sets: string[] = [];
  const params: unknown[] = [];
  const set = (column: string, value: unknown, cast?: string) => {
    params.push(value);
    sets.push(`${column} = $${params.length}${cast ?? ""}`);
  };
  if (patch.name !== undefined) set("name", patch.name);
  if (nextConfig !== undefined) set("config", JSON.stringify(nextConfig), "::jsonb");
  if (patch.isDefault !== undefined) set("is_default", patch.isDefault);
  if (patch.createdBy !== undefined) set("created_by", patch.createdBy);
  if (patch.creatorProjectItemId !== undefined) set("creator_project_item_id", patch.creatorProjectItemId);
  if (sets.length === 0) return view;

  params.push(id);
  try {
    const { rows } = await client.query<ViewDbRow>(
      `UPDATE views SET ${sets.join(", ")} WHERE id = $${params.length} RETURNING ${VIEW_COLUMNS}`,
      params,
    );
    return mapViewRow(requireSingleRow(rows, "views row"));
  } catch (err) {
    if (isUniqueViolation(err, "views_one_default_per_db")) {
      throw new ConflictError(`Database ${view.databaseId} already has a default view`, { field: "isDefault" });
    }
    if (isUniqueViolation(err, "views_database_system_key_uq")) {
      throw new ConflictError(`Database ${view.databaseId} already has a view with this systemKey`, {
        field: "config.systemKey",
      });
    }
    throw err;
  }
}

/** A view deleted by a concurrent transaction since the caller read it is `NotFoundError`. */
export async function deleteView(client: PoolClient, id: string): Promise<ViewRow> {
  const { rows } = await client.query<ViewDbRow>(`DELETE FROM views WHERE id = $1 RETURNING ${VIEW_COLUMNS}`, [id]);
  if (!rows[0]) throw new NotFoundError(`View ${id} not found`);
  return mapViewRow(rows[0]);
}
