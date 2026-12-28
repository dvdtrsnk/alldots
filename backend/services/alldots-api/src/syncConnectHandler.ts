import { createHash } from "node:crypto";
import type { Pool } from "pg";
import {
  acrossUserTenants,
  ChokePointError,
  describeModuleToolFailure,
  NotFoundError,
  readSpaceSummary,
  readSyncChangesSince,
  SYNC_CURSOR_PATTERN,
  toManifestLocale,
  ValidationError,
  withTransaction,
  type ManifestLocale,
  type SchemaProjection,
  type SpaceSummary,
  type SyncChangesAnswer,
  type UserTenant,
} from "@alldots/data";
import type { RouteDefinition } from "./adapter/routeTable.js";
import { logger } from "./logger.js";
import { readSchemaBody, type ModuleRegistryOfSchema } from "./schemaBody.js";

/** What a tenant is named by in `since`, in the answer and in a batch of reads; any other name is a space id. */
export const PERSONAL_TENANT = "personal";

const SINCE_ENTRY = /^([^:]+):(.+)$/;
const SPACE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The cursor of each tenant named; a space id the caller is no member of is kept and never looked at. */
function parseSince(value: string | null): Map<string, string> {
  const cursors = new Map<string, string>();
  for (const entry of value ? value.split(",") : []) {
    const [, named, cursor] = SINCE_ENTRY.exec(entry) ?? [];
    const tenant = named?.toLowerCase();
    if (
      tenant === undefined ||
      cursor === undefined ||
      (tenant !== PERSONAL_TENANT && !SPACE_ID.test(tenant)) ||
      !SYNC_CURSOR_PATTERN.test(cursor) ||
      cursors.has(tenant)
    ) {
      throw new ValidationError("'since' must name each tenant once, with a cursor this route answered", {
        field: "since",
      });
    }
    cursors.set(tenant, cursor);
  }
  return cursors;
}

interface ConnectSchema {
  /** A hash of what `GET /api/schema` answers in the tenant, without today's date. */
  version: string;
  databases: { id: string; key: string | null; properties: { id: string; key: string }[] }[];
}

type ConnectTenant = { tenant: string; space: SpaceSummary | null } & (
  | (SyncChangesAnswer & { schema: ConnectSchema; error: null })
  | { cursor: null; reset: false; changes: null; schema: null; error: { code: string } }
);

function connectSchema(body: SchemaProjection): ConnectSchema {
  const { tenant, ...rest } = body;
  return {
    version: createHash("sha256")
      .update(JSON.stringify({ timezone: tenant.timezone, ...rest }))
      .digest("base64url"),
    databases: body.databases.map((database) => ({
      id: database.databaseId,
      key: database.key,
      properties: database.properties.map(({ id, key }) => ({ id, key })),
    })),
  };
}

function logFailedTenant(tenant: UserTenant, error: unknown, part: "space" | "changes"): void {
  logger.error(
    { ...describeModuleToolFailure(error), spaceId: tenant.spaceId, part },
    "A tenant of a connect could not be read",
  );
}

/**
 * One tenant of the answer, read in its scope; `null` for a space whose profile cannot be read, which is left out as
 * `GET /api/spaces` leaves it out. A `NotFoundError` of a space is thrown: its membership ended meanwhile.
 */
async function readTenant(
  pool: Pool,
  moduleRegistry: ModuleRegistryOfSchema,
  caller: { userId: string; locale: ManifestLocale; since: Map<string, string> },
  tenant: UserTenant,
): Promise<ConnectTenant | null> {
  const name = tenant.spaceId ?? PERSONAL_TENANT;
  let space: SpaceSummary | null = null;
  if (tenant.spaceId !== null && tenant.role !== null) {
    try {
      space = await readSpaceSummary(pool, tenant.spaceId, tenant.role);
    } catch (error) {
      if (error instanceof NotFoundError) throw error;
      logFailedTenant(tenant, error, "space");
      return null;
    }
  }
  try {
    const changes = await withTransaction(pool, (client) =>
      readSyncChangesSince(client, caller.userId, caller.since.get(name) ?? null),
    );
    const schema = connectSchema(await readSchemaBody(pool, moduleRegistry, caller.locale));
    return { tenant: name, space, ...changes, schema, error: null };
  } catch (error) {
    if (tenant.spaceId !== null && error instanceof NotFoundError) throw error;
    logFailedTenant(tenant, error, "changes");
    const code = error instanceof ChokePointError ? error.code : "internal_error";
    return { tenant: name, space, cursor: null, reset: false, changes: null, schema: null, error: { code } };
  }
}

/**
 * `GET /api/sync/connect`: everything a connect needs of the personal tenant and of every space the caller is an active
 * member of, one tenant at a time. The tenants come from the memberships read by this request; `since` only says from
 * where each of them is caught up.
 */
export function createSyncConnectRoutes(pool: Pool, moduleRegistry: ModuleRegistryOfSchema): RouteDefinition[] {
  return [
    {
      method: "GET",
      path: "/api/sync/connect",
      crossTenant: true,
      handler: async (ctx) => {
        const since = parseSince(new URL(ctx.req.url ?? "/", "http://localhost").searchParams.get("since"));
        const caller = { userId: ctx.identity.user.id, locale: toManifestLocale(ctx.identity.user.locale), since };
        const read = await acrossUserTenants(pool, caller.userId, (tenant) =>
          readTenant(pool, moduleRegistry, caller, tenant),
        );
        return { status: 200, body: { tenants: read.flatMap(({ value }) => (value === null ? [] : [value])) } };
      },
    },
  ];
}
