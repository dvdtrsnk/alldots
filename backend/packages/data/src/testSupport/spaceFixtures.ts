import type { Pool } from "pg";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { isSupportedLocale, type SupportedLocale } from "../auth/locales.js";
import { getUserById } from "../auth/usersStore.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { requireAffectedRows, retryingTransientConflicts, withTransaction } from "../db/pool.js";
import { enqueueTenantSearchReindex } from "../search/itemSearchFanout.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getSystemSettingsDatabaseId, getSystemSettingsItemId, getSystemTimezone } from "../systemSettings.js";
import { beginTenantDeletion } from "../tenancy/deleteAccount.js";
import { insertSpaceOwnerMembership } from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { insertSpaceProfileIfAbsent, setSpaceProject } from "../tenancy/spaceProfilesStore.js";
import { SPACE_SETTINGS_OWNER_PROCESS } from "../tenancy/spaceSettingsGuard.js";
import { createTenant, getUserTenantBinding, lockUserTenantBinding } from "../tenancy/tenantsStore.js";

// Spaces for tests: seeded, owned and named through the production stores, without sharing a project of the owner.

export interface SeededSpaceInput {
  ownerUserId: string;
  name: string;
  /** Also creates a live project named like the space and makes the space its space. */
  project?: boolean;
}

/**
 * A provisioned, active space of the owner, in the owner's locale and time zone. Without `project` its profile names no
 * project, so nothing gives its tasks the project as their root.
 */
export function createSeededSpace(
  pool: Pool,
  input: SeededSpaceInput & { project: true },
): Promise<{ spaceId: string; projectId: string }>;
export function createSeededSpace(pool: Pool, input: Omit<SeededSpaceInput, "project">): Promise<string>;
export async function createSeededSpace(
  pool: Pool,
  input: SeededSpaceInput,
): Promise<string | { spaceId: string; projectId: string }> {
  const spaceId = await retryingTransientConflicts(() =>
    runAsSystem("createSeededSpace", () => createNamedSpace(pool, input.ownerUserId, input.name)),
  );
  if (!input.project) return spaceId;
  const projectId = await runInSpace(spaceId, { userId: input.ownerUserId, role: "owner" }, async () => {
    const projects = await withTransaction(pool, (client) => getDatabaseByModuleId(client, PROJECTS_MODULE_ID));
    if (!projects) throw new Error("The space has no Projects database");
    const project = await createChokePoint(pool).createItem({
      databaseId: projects.id,
      properties: { name: input.name },
    });
    await withTransaction(pool, (client) => setSpaceProject(client, project.id));
    return project.id;
  });
  return { spaceId, projectId };
}

async function createNamedSpace(pool: Pool, ownerUserId: string, name: string): Promise<string> {
  const binding = await getUserTenantBinding(pool, ownerUserId);
  if (!binding) throw new Error("The owner has no tenant");
  const owner = await runInTenant(binding.tenantId, async () => {
    const user = await getUserById(pool, ownerUserId);
    if (!user || !isSupportedLocale(user.locale)) throw new Error("The owner is missing or has an unknown locale");
    return { locale: user.locale, timezone: await getSystemTimezone(pool) };
  });

  const spaceId = await withTransaction(pool, async (client) => {
    const locked = await lockUserTenantBinding(client, ownerUserId);
    if (locked?.status !== "active") throw new Error("The owner's account is not active");
    const id = await createTenant(client, "space", "provisioning");
    await insertSpaceOwnerMembership(client, id, ownerUserId);
    return id;
  });

  await runInTenant(spaceId, async () => {
    await withTransaction(pool, (client) => insertSpaceProfileIfAbsent(client, { name, locale: owner.locale }));
    await provisionTenant(pool, spaceId, { spaceTimezone: owner.timezone });
  });
  return spaceId;
}

/** Puts a space into another locale or time zone, or renames it, in one transaction of the space. */
export async function setSeededSpaceProfile(
  pool: Pool,
  spaceId: string,
  profile: { locale?: SupportedLocale; timezone?: string; name?: string },
): Promise<void> {
  await runInTenant(spaceId, () =>
    withTransaction(pool, async (client) => {
      requireAffectedRows(
        await client.query(
          `UPDATE space_profiles SET name = coalesce($1, name), locale = coalesce($2, locale), updated_at = now()
            WHERE tenant_id = app_tenant_default()`,
          [profile.name ?? null, profile.locale ?? null],
        ),
        "space profile update",
      );
      // The space's search documents hold option labels in its locale.
      if (profile.locale !== undefined) await enqueueTenantSearchReindex(client);
      if (profile.timezone !== undefined) {
        await updateItemWithClient(
          client,
          {
            databaseId: await getSystemSettingsDatabaseId(client),
            itemId: await getSystemSettingsItemId(client),
            propertiesPatch: { timezone: profile.timezone },
          },
          { allowedSystemKeys: ["timezone"], systemOwnerProcess: SPACE_SETTINGS_OWNER_PROCESS },
        );
      }
    }),
  );
}

/** Begins the deletion of the space, as the end of a sharing does. */
export async function endSpace(pool: Pool, spaceId: string): Promise<void> {
  await runInTenant(spaceId, () => withTransaction(pool, (client) => beginTenantDeletion(client, spaceId)));
}
