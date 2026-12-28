import type { Pool, PoolClient } from "pg";
import { errorName, runInTenant } from "@alldots/shared";
import { isSupportedLocale, type SupportedLocale } from "../auth/locales.js";
import { requireAffectedRows, requireSingleRow, withTransaction } from "../db/pool.js";
import { getSystemTimezone } from "../systemSettings.js";
import { logger } from "./logger.js";
import { listActiveSpaceMemberships, type MembershipRole } from "./membershipsStore.js";

export interface SpaceProfile {
  name: string;
  locale: SupportedLocale;
  color: string | null;
  icon: string | null;
}

export const SPACE_NAME_MAX_LENGTH = 120;

/** The name the space of a shared project takes from its project; the empty string for a project without one. */
export function spaceNameOfProject(projectName: unknown): string {
  const trimmed = typeof projectName === "string" ? projectName.trim() : "";
  return [...trimmed].slice(0, SPACE_NAME_MAX_LENGTH).join("").trimEnd();
}

/** A space as its members see it: the profile, the System settings time zone and the caller's role. */
export interface SpaceSummary extends SpaceProfile {
  id: string;
  role: MembershipRole;
  timezone: string;
  project: SpaceProject | null;
}

interface SpaceProfileDbRow {
  name: string;
  locale: unknown;
  color: string | null;
  icon: string | null;
}

function toProfile(row: SpaceProfileDbRow): SpaceProfile {
  if (!isSupportedLocale(row.locale)) throw new Error("Unknown value in column space_profiles.locale");
  return { name: row.name, locale: row.locale, color: row.color, icon: row.icon };
}

/** The profile of the space in scope; `null` while none was written. */
export async function getSpaceProfile(client: Pool | PoolClient): Promise<SpaceProfile | null> {
  const { rows } = await client.query<SpaceProfileDbRow>("SELECT name, locale, color, icon FROM space_profiles");
  const row = rows[0];
  return row ? toProfile(row) : null;
}

/** The project the space in scope is the space of, `null` for any other. */
export async function getSpaceProjectItemId(client: Pool | PoolClient): Promise<string | null> {
  const { rows } = await client.query<{ project_item_id: string | null }>(
    "SELECT project_item_id FROM space_profiles WHERE tenant_id = app_tenant_default()",
  );
  return rows[0]?.project_item_id ?? null;
}

/** The project of a space as its members are told of it; `null` for a space made by hand. */
export interface SpaceProject {
  id: string;
  name: string;
}

/** The project the space in scope is the space of, with the name the space keeps of it. */
export async function getSpaceProject(client: Pool | PoolClient): Promise<SpaceProject | null> {
  const { rows } = await client.query<{ project_item_id: string | null; name: string }>(
    "SELECT project_item_id, name FROM space_profiles WHERE tenant_id = app_tenant_default()",
  );
  const row = rows[0];
  return row?.project_item_id ? { id: row.project_item_id, name: row.name } : null;
}

/**
 * Keeps the copy of the project's name in step with it; a space made by hand or of another project is left alone.
 * Returns whether the space was renamed.
 */
export async function renameSpaceOfProject(client: PoolClient, projectItemId: string, name: string): Promise<boolean> {
  const { rowCount } = await client.query(
    `UPDATE space_profiles SET name = $2, updated_at = now()
      WHERE tenant_id = app_tenant_default() AND project_item_id = $1 AND name <> $2`,
    [projectItemId, name],
  );
  return rowCount === 1;
}

/** Writes the profile of the space in scope; a space has exactly one. */
export async function insertSpaceProfile(
  client: PoolClient,
  profile: { name: string; locale: SupportedLocale },
): Promise<void> {
  await client.query("INSERT INTO space_profiles (name, locale) VALUES ($1, $2)", [profile.name, profile.locale]);
}

/** `insertSpaceProfile` that leaves a profile that is already there as it is. */
export async function insertSpaceProfileIfAbsent(
  client: PoolClient,
  profile: { name: string; locale: SupportedLocale },
): Promise<void> {
  await client.query("INSERT INTO space_profiles (name, locale) VALUES ($1, $2) ON CONFLICT (tenant_id) DO NOTHING", [
    profile.name,
    profile.locale,
  ]);
}

/** Names the project the space in scope is the space of, in the transaction the project moves in. */
export async function setSpaceProject(client: PoolClient, projectItemId: string): Promise<void> {
  // The space takes the name the project has now: it may have been renamed since the share began.
  const { rows } = await client.query<{ name: string | null }>(
    "SELECT properties ->> 'name' AS name FROM items WHERE tenant_id = app_tenant_default() AND id = $1",
    [projectItemId],
  );
  requireAffectedRows(
    await client.query(
      `UPDATE space_profiles SET project_item_id = $1, updated_at = now(), name = coalesce(nullif($2, ''), name)
        WHERE tenant_id = app_tenant_default() AND project_item_id IS NULL`,
      [projectItemId, spaceNameOfProject(rows[0]?.name)],
    ),
    "space_profiles project",
  );
}

/**
 * Rewrites the profile of the space in scope with the fields of `update` that are present. Reports whether the stored
 * locale changed, judged under the row's lock.
 */
export async function updateSpaceProfile(
  client: PoolClient,
  update: { name?: string; locale?: SupportedLocale; color?: string | null; icon?: string | null },
): Promise<{ localeChanged: boolean }> {
  const { rows } = await client.query<SpaceProfileDbRow>(
    "SELECT name, locale, color, icon FROM space_profiles FOR UPDATE",
  );
  const current = toProfile(requireSingleRow(rows, "space_profiles row"));
  const next = {
    name: update.name ?? current.name,
    locale: update.locale ?? current.locale,
    color: update.color === undefined ? current.color : update.color,
    icon: update.icon === undefined ? current.icon : update.icon,
  };
  requireAffectedRows(
    await client.query("UPDATE space_profiles SET name = $1, locale = $2, color = $3, icon = $4, updated_at = now()", [
      next.name,
      next.locale,
      next.color,
      next.icon,
    ]),
    "space profile update",
  );
  return { localeChanged: next.locale !== current.locale };
}

/**
 * Reads the space in its own scope with two statements; the caller may be in a system scope, none, or the space's own,
 * whose member the transaction then re-reads.
 */
export async function readSpaceSummary(pool: Pool, spaceId: string, role: MembershipRole): Promise<SpaceSummary> {
  return runInTenant(spaceId, () =>
    withTransaction(pool, async (client) => {
      const { rows } = await client.query<SpaceProfileDbRow & { project_item_id: string | null }>(
        "SELECT name, locale, color, icon, project_item_id FROM space_profiles",
      );
      const row = requireSingleRow(rows, "space_profiles row");
      const profile = toProfile(row);
      return {
        id: spaceId,
        role,
        timezone: await getSystemTimezone(client),
        project: row.project_item_id ? { id: row.project_item_id, name: profile.name } : null,
        ...profile,
      };
    }),
  );
}

/**
 * The active spaces the user is an active member of, ordered by name. Each profile is read in that space's own scope,
 * so no query reads two tenants. A space that cannot be read is logged by id and error class and left out, so it
 * does not hide the user's other spaces. The caller runs in a system scope.
 */
export async function listUserSpaces(pool: Pool, userId: string): Promise<SpaceSummary[]> {
  const memberships = await listActiveSpaceMemberships(pool, userId);
  const spaces: SpaceSummary[] = [];
  for (const membership of memberships) {
    try {
      spaces.push(await readSpaceSummary(pool, membership.tenantId, membership.role));
    } catch (err) {
      logger.error({ errorName: errorName(err), spaceId: membership.tenantId }, "Space summary unreadable");
    }
  }
  return spaces.sort(
    (a, b) =>
      compareText(a.name.toLowerCase(), b.name.toLowerCase()) || compareText(a.name, b.name) || compareText(a.id, b.id),
  );
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
