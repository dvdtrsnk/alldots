import type { PoolClient } from "pg";
import { ForbiddenError, NotFoundError } from "../errors.js";
import type { WriterIdentity } from "../chokePoint/writerKind.js";
import { parseAgentDatabaseAccess, type AgentDatabaseAccess } from "./agentDatabaseGrantsStore.js";
import { isItemAllowed } from "./agentRunReadAllowancesStore.js";
import { sensitivePageSql, sensitiveSourceDatabaseIds } from "./inheritedSensitivity.js";
import { PAGES_MODULE_ID } from "../seed/pagesModuleKey.js";
import { SENSITIVITY_INHERITING_MODULE_IDS } from "../seed/sensitiveDatabaseKeys.js";
import {
  appModuleSatelliteHiddenSql,
  databaseClosedSql,
  lockAppModuleSwitchesOfDatabase,
  type AppModuleSwitchLock,
} from "../appModules/closedAppModuleDatabases.js";

// Per-database access check for an agent.
// It runs in the transaction of the read or write it guards; a gateway pre-check followed by a separate write
// would leave a gap.

/** What a read or a write needs; `write` includes `read`. */
export type RequiredAgentDatabaseAccess = "read" | "write";

/**
 * An external AI client on `/mcp` with the user's own token: no project, so sensitive and closed databases are
 * refused.
 */
export interface ExternalClientReader {
  externalClient: true;
}

/**
 * The signed-in person on a REST session, and the reader an agent run carries for the property and view operations, the
 * writes of a database and the membership writes of a curated view (`schemaReaderOf` in the application layer). Only
 * closed databases are refused to it: sensitivity, grants, inherited sensitivity and read allowances do not apply.
 */
export interface PersonReader {
  person: true;
}

export const PERSON_READER: PersonReader = { person: true };

export function isPersonReader(reader: DatabaseReader): reader is PersonReader {
  return typeof reader === "object" && "person" in reader;
}

/** An agent run's Projects item id, the external client or the signed-in person. The system is passed as `undefined`. */
export type DatabaseReader = string | ExternalClientReader | PersonReader;

const ACCESS_RANK: Readonly<Record<AgentDatabaseAccess, number>> = { none: 0, read: 1, write: 2 };

/**
 * The project's access (bind parameter `project`) to the database aliased `d`, as one SQL expression so the point
 * check and the listings cannot disagree. A closed database (`databaseClosedSql`) is `none` before anything else.
 * Otherwise a non-sensitive system database is always open and the stored decision wins, defaulting to `none` for
 * sensitive and `write` for user-created. `lock` also locks the switch row of an app module. Both arguments are module
 * constants, never values.
 */
function effectiveAccessSql(lock: AppModuleSwitchLock, project = "$1"): string {
  return `CASE WHEN ${databaseClosedSql("d", lock)} THEN 'none'
    WHEN d.system AND NOT d.sensitive THEN 'write'
    ELSE COALESCE(
      (SELECT g.access FROM agent_database_grants g WHERE g.project_item_id = ${project} AND g.database_id = d.id${lock}),
      CASE WHEN d.sensitive THEN 'none' ELSE 'write' END)
    END`;
}

/**
 * The access of an external client to the database aliased `d`: a closed database and a sensitive database are `none`,
 * any other `write`.
 */
function externalClientAccessSql(lock: AppModuleSwitchLock): string {
  return `CASE WHEN ${databaseClosedSql("d", lock)} THEN 'none' WHEN d.sensitive THEN 'none' ELSE 'write' END`;
}

/** The access of the person to the database aliased `d`: `none` for a closed database, otherwise `write`. */
function personAccessSql(lock: AppModuleSwitchLock): string {
  return `CASE WHEN ${databaseClosedSql("d", lock)} THEN 'none' ELSE 'write' END`;
}

/** The access expression of `reader` and the values it binds from `$1` on, so a caller binds the database id next. */
function readerAccess(reader: DatabaseReader, lock: AppModuleSwitchLock): { sql: string; params: unknown[] } {
  if (typeof reader === "string") return { sql: effectiveAccessSql(lock), params: [reader] };
  return { sql: "externalClient" in reader ? externalClientAccessSql(lock) : personAccessSql(lock), params: [] };
}

/**
 * The default when no decision is stored, mirroring the `CASE` in `effectiveAccessSql`. The PATCH route removes the
 * stored decision rather than storing this value.
 */
export function defaultAgentDatabaseAccess(database: { sensitive: boolean }): AgentDatabaseAccess {
  return database.sensitive ? "none" : "write";
}

interface EffectiveAccessRow {
  effective_access: string;
  app_module_closed: boolean;
}

interface DatabaseIdRow {
  id: string;
}

interface DatabaseAccessRow {
  id: string;
  effective_access: string;
}

/**
 * True when the item named by `ref` (caller's column expressions, never values) belongs to a sensitivity-inheriting
 * database and is linked to a sensitive database the project may not read, so a list leaves it out. Same links as
 * `sensitiveSourceDatabaseIds`; binds its values into `params`. Not locked: it filters listings, the point check
 * guards the item.
 */
export function inheritedSensitivityDeniedSql(
  params: unknown[],
  ref: { itemId: string; databaseId: string },
  agentProjectItemId: string,
): string {
  params.push(agentProjectItemId);
  const project = `$${params.length}`;
  params.push(SENSITIVITY_INHERITING_MODULE_IDS);
  const modules = `$${params.length}`;
  params.push(PAGES_MODULE_ID);
  const pages = `$${params.length}`;
  return `(${sensitivePageSql(ref.itemId, pages, `${effectiveAccessSql("", project)} = 'none'`)}
    OR EXISTS (SELECT 1 FROM databases self_db
    JOIN item_relations e ON e.item_a = ${ref.itemId} OR e.item_b = ${ref.itemId}
    JOIN items o ON o.id = CASE WHEN e.item_a = ${ref.itemId} THEN e.item_b ELSE e.item_a END AND o.deleted_at IS NULL
    JOIN databases d ON d.id = o.database_id AND d.sensitive
    WHERE self_db.id = ${ref.databaseId} AND self_db.system AND self_db.owner_module_id = ANY(${modules}::text[])
      AND ${effectiveAccessSql("", project)} = 'none'))`;
}

export interface AssertAgentDatabaseAccessInput {
  /** From the run credential, never from a request. */
  agentProjectItemId: string;
  databaseId: string;
  access: RequiredAgentDatabaseAccess;
  /** A refused `read` still passes when the run holds a per-turn allowance for this item. Ignored for `write`. */
  readAllowance?: { agentRunId: string; itemId: string };
  /**
   * For an item of a sensitivity-inheriting database (Files, Transcripts, Inbox), access is also required on each
   * sensitive database it is linked to. Without it only the database is decided.
   */
  itemId?: string;
}

/**
 * Throws `ForbiddenError` when the project lacks `access`, `NotFoundError` when the database does not exist. The
 * stored decision row and the switch rows of the tenant's app modules (all of them when an app module owns the
 * database or it is an inline database, in `module_key` order) are locked `FOR SHARE`, so a revoke or a `PATCH`
 * disabling the app module waits for the transaction that passed the check (a not-yet-existing decision cannot be
 * locked). Messages name no item content.
 *
 * A `readAllowance` is looked up (and locked) only after the project's access refused, and opens one item for
 * reading only; it never opens an item of a closed database. With an `itemId`, inherited sensitivity is
 * checked as well (`assertInheritedSensitivityAccess`).
 */
export async function assertAgentDatabaseAccess(
  client: PoolClient,
  input: AssertAgentDatabaseAccessInput,
): Promise<void> {
  await assertReaderDatabaseAccess(
    client,
    input.agentProjectItemId,
    input.databaseId,
    input.access,
    input.readAllowance,
    input.itemId,
  );
}

/**
 * Wraps `buildFilterSql` to drop items `inheritedSensitivityDeniedSql` denies, so a page, its cursor and its count
 * cover readable items only. Names the table `items` unaliased, as `listItems` and `countItems` query it.
 */
export function excludeInheritedSensitiveItems(
  buildFilterSql: ((params: unknown[]) => string | undefined) | undefined,
  agentProjectItemId: string,
): (params: unknown[]) => string | undefined {
  return (params) => {
    const base = buildFilterSql?.(params);
    const visible = `NOT ${inheritedSensitivityDeniedSql(params, { itemId: "items.id", databaseId: "items.database_id" }, agentProjectItemId)}`;
    return base ? `(${base}) AND ${visible}` : visible;
  };
}

/**
 * Wraps `buildFilterSql` to drop the satellites of a disabled app module and the Pages subpages under what it hides
 * (`appModuleSatelliteHiddenSql`), so a page, its cursor and its count cover visible items only. For every reader, the
 * person and an external client included. Names the table `items` unaliased, as `listItems` and `countItems` query it.
 */
export function excludeAppModuleSatellites(
  buildFilterSql: ((params: unknown[]) => string | undefined) | undefined,
): (params: unknown[]) => string | undefined {
  return (params) => {
    const base = buildFilterSql?.(params);
    const visible = `NOT ${appModuleSatelliteHiddenSql({ itemId: "items.id", databaseId: "items.database_id" })}`;
    return base ? `(${base}) AND ${visible}` : visible;
  };
}

/**
 * `assertAgentDatabaseAccess` for any reader. An external client is refused closed app-module databases and sensitive
 * databases and allowed every other: no decision row, no read allowance (that belongs to a run), and `itemId` is
 * ignored. The person is refused closed app-module databases only, and as `NotFoundError`: a closed database does not
 * exist for the person. The refusal is the not-found `asMissing` builds for the object the request named (a property,
 * a view), else the one of the `itemId`, else the one of the database. Only the person's refusal uses `asMissing`.
 */
export async function assertReaderDatabaseAccess(
  client: PoolClient,
  reader: DatabaseReader,
  databaseId: string,
  access: RequiredAgentDatabaseAccess,
  readAllowance?: AssertAgentDatabaseAccessInput["readAllowance"],
  itemId?: string,
  asMissing?: () => NotFoundError,
): Promise<void> {
  // First, in one fixed order, so checks of the databases of several app modules cannot deadlock with a PATCH.
  await lockAppModuleSwitchesOfDatabase(client, databaseId);
  const { sql, params } = readerAccess(reader, " FOR SHARE");
  const { rows } = await client.query<EffectiveAccessRow>(
    `SELECT ${sql} AS effective_access, ${databaseClosedSql("d", " FOR SHARE")} AS app_module_closed
       FROM databases d WHERE d.id = $${params.length + 1}`,
    [...params, databaseId],
  );
  const row = rows[0];
  if (!row) {
    throw new NotFoundError(`Database ${databaseId} not found`, { resource: "database", databaseId });
  }
  if (ACCESS_RANK[parseAgentDatabaseAccess(row.effective_access)] < ACCESS_RANK[access]) {
    if (isPersonReader(reader)) {
      if (asMissing !== undefined) throw asMissing();
      throw itemId === undefined
        ? new NotFoundError(`Database ${databaseId} not found`, { resource: "database", databaseId })
        : new NotFoundError(`Item ${itemId} not found`, { resource: "item", itemId });
    }
    if (!row.app_module_closed && (await allowanceOpens(client, reader, access, readAllowance))) return;
    throw new ForbiddenError(
      typeof reader === "string"
        ? `The agent's project has no ${access} access to database ${databaseId}`
        : `An external client has no ${access} access to database ${databaseId}`,
      { resource: "database", databaseId, access },
    );
  }
  if (typeof reader === "string" && itemId !== undefined) {
    await assertInheritedSensitivityAccess(client, reader, itemId, access, readAllowance);
  }
}

/** Whether the run's per-turn read allowance opens the one item of a refused `read`. */
async function allowanceOpens(
  client: PoolClient,
  reader: DatabaseReader,
  access: RequiredAgentDatabaseAccess,
  readAllowance: AssertAgentDatabaseAccessInput["readAllowance"],
): Promise<boolean> {
  return (
    access === "read" &&
    typeof reader === "string" &&
    readAllowance !== undefined &&
    (await isItemAllowed(client, readAllowance.agentRunId, readAllowance.itemId))
  );
}

/**
 * Refuses when the item is linked to a sensitive database the project lacks `access` on. Decision rows are locked
 * `FOR SHARE` as in the point check. The message names the item, not the linked database, so the refusal does not
 * reveal the link. A `readAllowance` opens a `read`.
 */
async function assertInheritedSensitivityAccess(
  client: PoolClient,
  agentProjectItemId: string,
  itemId: string,
  access: RequiredAgentDatabaseAccess,
  readAllowance: AssertAgentDatabaseAccessInput["readAllowance"],
): Promise<void> {
  const sourceDatabaseIds = await sensitiveSourceDatabaseIds(client, itemId);
  if (sourceDatabaseIds.length === 0) return;
  const { rows } = await client.query<DatabaseAccessRow>(
    `SELECT d.id, ${effectiveAccessSql(" FOR SHARE")} AS effective_access FROM databases d WHERE d.id = ANY($2::uuid[])`,
    [agentProjectItemId, sourceDatabaseIds],
  );
  const refused = rows.some((row) => ACCESS_RANK[parseAgentDatabaseAccess(row.effective_access)] < ACCESS_RANK[access]);
  if (!refused) return;
  if (await allowanceOpens(client, agentProjectItemId, access, readAllowance)) return;
  throw new ForbiddenError(`The agent's project has no ${access} access to item ${itemId}`, {
    resource: "item",
    itemId,
    access,
  });
}

/**
 * The project for an agent writer (including a replayed approved request), the external-client reader for an `/mcp`
 * call on a human token, otherwise `undefined` (a person or the system is not checked).
 */
export function readerOfWriter(
  writer: Pick<WriterIdentity, "agentProjectItemId" | "externalClient"> | undefined,
): DatabaseReader | undefined {
  if (writer?.agentProjectItemId !== undefined) return writer.agentProjectItemId;
  return writer?.externalClient === true ? { externalClient: true } : undefined;
}

/** Runs `assertReaderDatabaseAccess` only for a writer `readerOfWriter` maps to a reader. */
export async function assertWriterDatabaseAccess(
  client: PoolClient,
  writer: Pick<WriterIdentity, "agentProjectItemId" | "externalClient"> | undefined,
  databaseId: string,
  access: RequiredAgentDatabaseAccess,
  itemId?: string,
): Promise<void> {
  const reader = readerOfWriter(writer);
  if (reader === undefined) return;
  await assertReaderDatabaseAccess(client, reader, databaseId, access, undefined, itemId);
}

/**
 * Databases the reader may not read, closed app-module databases included; for the person those alone. Not locked: it
 * filters listings, the point check guards the data.
 */
export async function listUnreadableDatabaseIds(client: PoolClient, reader: DatabaseReader): Promise<Set<string>> {
  const { sql, params } = readerAccess(reader, "");
  const { rows } = await client.query<DatabaseIdRow>(`SELECT d.id FROM databases d WHERE ${sql} = 'none'`, params);
  return new Set(rows.map((row) => row.id));
}

/**
 * Sensitive databases the project may not read. A filter, sort or rollup reaching one would answer questions about
 * its records, so `closedSensitiveAggregationAccess.ts` closes them. Not locked, as above.
 */
export async function listClosedSensitiveDatabaseIds(
  client: PoolClient,
  agentProjectItemId: string,
): Promise<ReadonlySet<string>> {
  const { rows } = await client.query<DatabaseIdRow>(
    `SELECT d.id FROM databases d WHERE d.sensitive AND ${effectiveAccessSql("")} = 'none'`,
    [agentProjectItemId],
  );
  return new Set(rows.map((row) => row.id));
}

/** One database a grant can matter for, with the access the project currently has to it. */
export interface ProjectDatabaseAccessRow {
  databaseId: string;
  key: string | null;
  /** The stored name; `null` for a system database whose label comes from the module catalog. */
  name: string | null;
  sensitive: boolean;
  system: boolean;
  access: AgentDatabaseAccess;
}

interface ProjectDatabaseAccessDbRow {
  id: string;
  key: string | null;
  name: string | null;
  sensitive: boolean;
  system: boolean;
  effective_access: string;
}

/**
 * Every database a grant can matter for (sensitive or user-created; non-sensitive system ones are always open)
 * with the project's effective access, minus the closed databases (`databaseClosedSql`): a database a disabled app
 * module owns and an inline database under an item it hides are no database for the person who reads the list, and
 * its name and key are not told. Sensitive first (system before user-created), then by name. Not locked: a read model.
 */
export async function listProjectDatabaseAccess(
  client: PoolClient,
  projectItemId: string,
): Promise<ProjectDatabaseAccessRow[]> {
  const { rows } = await client.query<ProjectDatabaseAccessDbRow>(
    `SELECT d.id, d.key, d.name, d.sensitive, d.system, ${effectiveAccessSql("")} AS effective_access
       FROM databases d
      WHERE (d.sensitive OR NOT d.system) AND NOT ${databaseClosedSql("d", "")}
      ORDER BY d.sensitive DESC, d.system DESC, d.key, d.name, d.id`,
    [projectItemId],
  );
  return rows.map((row) => ({
    databaseId: row.id,
    key: row.key,
    name: row.name,
    sensitive: row.sensitive,
    system: row.system,
    access: parseAgentDatabaseAccess(row.effective_access),
  }));
}
