// Where an item a session user names lives now: in their personal tenant or in a space they are an active member of.
// Each tenant is read in its own scope, and nothing outside those tenants is ever asked, so an id of anybody else's
// tenant answers like a random one.
import type { Pool } from "pg";
import { runAsSystem, runInSpace, runInTenant, type SpaceMember } from "@alldots/shared";
import { appModuleSatelliteHiddenSql, databaseClosedSql } from "../appModules/closedAppModuleDatabases.js";
import { withTransaction } from "../db/pool.js";
import { listActiveSpaceMemberships } from "../tenancy/membershipsStore.js";
import { readMovedIds } from "./movedIdsStore.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The user whose tenants are searched. */
export interface MovedItemUser {
  readonly userId: string;
  readonly personalTenantId: string;
}

/** A tenant of the user and, for a space, the member they are in it. */
export interface TenantPlace {
  readonly tenantId: string;
  readonly member: SpaceMember | null;
}

export function personalPlace(user: MovedItemUser): TenantPlace {
  return { tenantId: user.personalTenantId, member: null };
}

export function inPlace<T>(user: MovedItemUser, place: TenantPlace, work: () => T): T {
  return place.member === null
    ? runInTenant(place.tenantId, work, user.userId)
    : runInSpace(place.tenantId, place.member, work);
}

/** The user's personal tenant and spaces, first those the user's transfers name. */
export async function listPlaces(pool: Pool, user: MovedItemUser): Promise<TenantPlace[]> {
  const { memberships, transferred } = await runAsSystem("movedItems", async () => {
    const { rows } = await pool.query<{ space_tenant_id: string }>(
      "SELECT DISTINCT space_tenant_id FROM project_transfers WHERE owner_user_id = $1",
      [user.userId],
    );
    return {
      memberships: await listActiveSpaceMemberships(pool, user.userId),
      transferred: new Set(rows.map((row) => row.space_tenant_id)),
    };
  });
  const spaces = memberships.map(({ tenantId, role }) => ({ tenantId, member: { userId: user.userId, role } }));
  const known = spaces.filter((place) => transferred.has(place.tenantId));
  const others = spaces.filter((place) => !transferred.has(place.tenantId));
  return [...known, personalPlace(user), ...others];
}

/**
 * Of `ids`, the items and task series the tenant holds, trashed ones included, and with `schema` its databases,
 * properties and views. What a disabled app module hides there is left out, as no read finds it.
 */
export async function itemsHeldIn(
  pool: Pool,
  user: MovedItemUser,
  place: TenantPlace,
  ids: readonly string[],
  schema = false,
): Promise<Set<string>> {
  // A request body names whatever it was sent with, and only a uuid can name a row.
  const named = ids.filter((id) => UUID.test(id));
  if (named.length === 0) return new Set();
  return inPlace(user, place, () =>
    withTransaction(pool, async (client) => {
      // The interpolated fragments are built from the column names written here; values are bound as parameters.
      const { rows } = await client.query<{ id: string }>(
        `SELECT i.id FROM items i
           JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id
          WHERE i.tenant_id = app_tenant_default() AND i.id = ANY($1::uuid[]) AND NOT ${databaseClosedSql("d", "")}
            AND NOT ${appModuleSatelliteHiddenSql({ itemId: "i.id", databaseId: "i.database_id" })}
          UNION SELECT series_id FROM task_recurrence
                 WHERE tenant_id = app_tenant_default() AND series_id = ANY($1::uuid[])
          UNION SELECT d.id FROM databases d
                 WHERE $2 AND d.tenant_id = app_tenant_default() AND d.id = ANY($1::uuid[])
                   AND NOT ${databaseClosedSql("d", "")}
          UNION SELECT p.id FROM properties p
                  JOIN databases d ON d.tenant_id = p.tenant_id AND d.id = p.database_id
                 WHERE $2 AND p.tenant_id = app_tenant_default() AND p.id = ANY($1::uuid[])
                   AND NOT ${databaseClosedSql("d", "")}
          UNION SELECT v.id FROM views v
                  JOIN databases d ON d.tenant_id = v.tenant_id AND d.id = v.database_id
                 WHERE $2 AND v.tenant_id = app_tenant_default() AND v.id = ANY($1::uuid[])
                   AND NOT ${databaseClosedSql("d", "")}`,
        [named, schema],
      );
      return new Set(rows.map((row) => row.id));
    }),
  );
}

/** The item a document of the tenant belongs to or belonged to before its item left. */
export async function itemOfDocument(
  pool: Pool,
  user: MovedItemUser,
  place: TenantPlace,
  docId: string,
): Promise<string | null> {
  return inPlace(user, place, () =>
    withTransaction(pool, async (client) => {
      const { rows } = await client.query<{ item_id: string }>(
        `SELECT coalesce(item_id, detached_item_id) AS item_id FROM docs
          WHERE tenant_id = app_tenant_default() AND id = $1`,
        [docId],
      );
      return rows[0]?.item_id ?? null;
    }),
  );
}

/**
 * The tenant other than `requestedTenantId` that holds each of the `itemIds` the requested one does not hold. An id no
 * tenant of the user holds is missing from the answer.
 */
export async function locateMovedItems(
  pool: Pool,
  user: MovedItemUser,
  requestedTenantId: string | null,
  itemIds: readonly string[],
  schema = false,
): Promise<Map<string, TenantPlace>> {
  const found = new Map<string, TenantPlace>();
  const places = await listPlaces(pool, user);
  const requested = places.find((place) => place.tenantId === requestedTenantId);
  const held = requested ? await itemsHeldIn(pool, user, requested, itemIds, schema) : new Set<string>();
  let missing = [...new Set(itemIds)].filter((id) => !held.has(id));
  for (const place of places) {
    if (missing.length === 0) break;
    if (place === requested) continue;
    const here = await itemsHeldIn(pool, user, place, missing, schema);
    for (const id of here) found.set(id, place);
    missing = missing.filter((id) => !here.has(id));
  }
  return found;
}

/** Whether `spaceId` was the space of a project of the user that has come back to them. */
export async function isEndedProjectSpace(pool: Pool, userId: string, spaceId: string): Promise<boolean> {
  const { rowCount } = await runAsSystem("movedItems", () =>
    pool.query(
      `SELECT 1 FROM project_transfers
        WHERE owner_user_id = $1 AND space_tenant_id = $2 AND direction = 'return' AND state IN ('settling', 'done')`,
      [userId, spaceId],
    ),
  );
  return (rowCount ?? 0) > 0;
}

/**
 * Where the page of `docId` lives now, for a socket that still uses it in `spaceId` (`null`: the personal tenant):
 * its item and the other tenant of the user that holds it, or `null` when nothing of the user's explains its absence.
 */
export async function locateMovedDocument(
  pool: Pool,
  user: MovedItemUser,
  spaceId: string | null,
  docId: string,
): Promise<{ itemId: string; movedTo: string | null } | null> {
  const places = await listPlaces(pool, user);
  const requested = places.find((place) => place.tenantId === (spaceId ?? user.personalTenantId));
  let itemId: string | null = null;
  if (requested) {
    itemId = await itemOfDocument(pool, user, requested, docId);
  } else if (spaceId !== null && (await isEndedProjectSpace(pool, user.userId, spaceId))) {
    const moved = await inPlace(user, personalPlace(user), () =>
      withTransaction(pool, (client) => readMovedIds(client, spaceId)),
    );
    itemId = moved.find((row) => row.kind === "document" && row.oldId === docId)?.newId ?? null;
  }
  if (itemId === null) return null;
  for (const place of places) {
    if (place !== requested && (await itemsHeldIn(pool, user, place, [itemId])).has(itemId)) {
      return { itemId, movedTo: place.member ? place.tenantId : null };
    }
  }
  return null;
}
