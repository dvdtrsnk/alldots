import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { isSupportedLocale, type SupportedLocale } from "../auth/locales.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { withTransaction } from "../db/pool.js";
import { ConflictError, ValidationError } from "../errors.js";
import { enqueueTenantSearchReindex } from "../search/itemSearchFanout.js";
import { getSystemSettingsDatabaseId, getSystemSettingsItemId } from "../systemSettings.js";
import { assertValidTimezone } from "../timezone.js";
import { normalizeSpaceName } from "./createSpace.js";
import { lockSpaceForMembershipChange, lockSpaceMemberships, requireSpaceOwner } from "./membershipsStore.js";
import { getSpaceProject, updateSpaceProfile } from "./spaceProfilesStore.js";
import { SPACE_SETTINGS_OWNER_PROCESS } from "./spaceSettingsGuard.js";

const COLOR_PATTERN = /^#[0-9A-F]{6}$/;
const ICON_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;

/** The fields of a space the owner may change; a field that is absent stays as it is. */
export interface SpaceUpdate {
  name?: string;
  locale?: SupportedLocale;
  color?: string | null;
  icon?: string | null;
  /** An IANA zone name, stored in the space's System settings. */
  timezone?: string;
}

function nullableString(value: unknown, field: "color" | "icon", pattern: RegExp): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new ValidationError(`'${field}' must be null or match ${pattern.source}`, { field });
  }
  return value;
}

/** Checks every field of a request body; an unknown field or an empty update is refused. */
export function parseSpaceUpdate(body: Readonly<Record<string, unknown>>): SpaceUpdate {
  const update: SpaceUpdate = {};
  for (const [field, value] of Object.entries(body)) {
    switch (field) {
      case "name":
        update.name = normalizeSpaceName(value);
        break;
      case "locale":
        if (!isSupportedLocale(value)) throw new ValidationError("'locale' must be a supported locale", { field });
        update.locale = value;
        break;
      case "color":
        update.color = nullableString(value, field, COLOR_PATTERN);
        break;
      case "icon":
        update.icon = nullableString(value, field, ICON_PATTERN);
        break;
      case "timezone":
        if (typeof value !== "string") throw new ValidationError("'timezone' must be a string", { field });
        assertValidTimezone(value);
        update.timezone = value;
        break;
      default:
        throw new ValidationError(`'${field}' is not a field of a space`, { field });
    }
  }
  if (Object.keys(update).length === 0) throw new ValidationError("The request names no field to change");
  return update;
}

/** The space of a shared project is named by the project (`projectSpaceNameUpdateHook`). */
async function refuseRenameOfProjectSpace(client: PoolClient): Promise<void> {
  const project = await getSpaceProject(client);
  if (project) {
    throw new ConflictError("The shared project is renamed as a project", { projectId: project.id }, "project_shared");
  }
}

/**
 * Changes the profile and the time zone of a space for its owner, in one transaction in the space's scope. The space
 * id is a claim until the transaction has locked the `active` space and the actor's owner membership, which happens
 * before any row of the space is read. A changed locale queues the rebuild of the space's search documents, which hold
 * option labels in it.
 */
export async function updateSpace(
  pool: Pool,
  input: { spaceId: string; actorUserId: string; update: SpaceUpdate },
): Promise<void> {
  const { timezone, ...profile } = input.update;
  await runInTenant(input.spaceId, () =>
    withTransaction(pool, async (client) => {
      await lockSpaceForMembershipChange(client, input.spaceId);
      requireSpaceOwner(await lockSpaceMemberships(client, input.spaceId, [input.actorUserId]), input.actorUserId);
      if (profile.name !== undefined) await refuseRenameOfProjectSpace(client);
      if (Object.keys(profile).length > 0) {
        const { localeChanged } = await updateSpaceProfile(client, profile);
        if (localeChanged) await enqueueTenantSearchReindex(client);
      }
      if (timezone !== undefined) {
        await updateItemWithClient(
          client,
          {
            databaseId: await getSystemSettingsDatabaseId(client),
            itemId: await getSystemSettingsItemId(client),
            propertiesPatch: { timezone },
          },
          {
            actingUserId: input.actorUserId,
            allowedSystemKeys: ["timezone"],
            systemOwnerProcess: SPACE_SETTINGS_OWNER_PROCESS,
          },
        );
      }
    }),
  );
}
