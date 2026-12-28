import type { Pool } from "pg";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { isSupportedLocale } from "../auth/locales.js";
import { getUserById } from "../auth/usersStore.js";
import { retryingTransientConflicts, withTransaction } from "../db/pool.js";
import { NotFoundError, UnauthorizedError, ValidationError } from "../errors.js";
import { getSystemTimezone } from "../systemSettings.js";
import { insertSpaceOwnerMembership } from "./membershipsStore.js";
import { provisionTenant } from "./provisionTenant.js";
import { insertSpaceProfile, SPACE_NAME_MAX_LENGTH } from "./spaceProfilesStore.js";
import { createTenant, getUserTenantBinding, lockUserTenantBinding } from "./tenantsStore.js";

export { SPACE_NAME_MAX_LENGTH };

export interface CreateSpaceInput {
  ownerUserId: string;
  /** Checked here, before anything is written. */
  name: unknown;
}

/**
 * The trimmed name of a space: a non-blank string of at most `SPACE_NAME_MAX_LENGTH` characters. NUL is rejected
 * because Postgres `text` cannot store it.
 */
export function normalizeSpaceName(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ValidationError("'name' must be a non-blank string", { field: "name" });
  }
  const name = value.trim();
  if (name.includes("\u0000")) {
    throw new ValidationError("'name' must not contain NUL characters", { field: "name" });
  }
  if ([...name].length > SPACE_NAME_MAX_LENGTH) {
    throw new ValidationError(`'name' must be at most ${SPACE_NAME_MAX_LENGTH} characters`, { field: "name" });
  }
  return name;
}

/**
 * Creates a space owned by `ownerUserId` and returns its id. The owner's locale and time zone are read in the owner's
 * personal tenant. One system-scope transaction locks the owner's account, refuses one that is not `active`
 * (`UnauthorizedError`) and creates the tenant (`provisioning`) and the owner's active membership; then, in the
 * space's scope, the profile is written and the space is provisioned and activated.
 *
 * A failure after the first transaction leaves a `provisioning` space that `listActiveSpaceMemberships` does not list
 * and that the deploy seed completes, with the profile written and the default time zone. The deletion of the owner's
 * account deletes such a space; when it does so before the creation has activated the space, the creation fails. A
 * transaction that fails with a transient conflict is run again, so spaces created at once do not fail each other.
 */
export async function createSpace(pool: Pool, input: CreateSpaceInput): Promise<string> {
  const name = normalizeSpaceName(input.name);
  return retryingTransientConflicts(() =>
    runAsSystem("createSpace", () => createNamedSpace(pool, input.ownerUserId, name)),
  );
}

async function createNamedSpace(pool: Pool, ownerUserId: string, name: string): Promise<string> {
  const binding = await getUserTenantBinding(pool, ownerUserId);
  if (!binding) throw new NotFoundError("Not found");
  const owner = await runInTenant(binding.tenantId, async () => {
    const user = await getUserById(pool, ownerUserId);
    if (!user) throw new NotFoundError("Not found");
    if (!isSupportedLocale(user.locale)) throw new Error("Unknown value in column users.locale");
    return { locale: user.locale, timezone: await getSystemTimezone(pool) };
  });

  const spaceId = await withTransaction(pool, async (client) => {
    const locked = await lockUserTenantBinding(client, ownerUserId);
    if (locked?.status !== "active") throw new UnauthorizedError();
    const id = await createTenant(client, "space", "provisioning");
    await insertSpaceOwnerMembership(client, id, ownerUserId);
    return id;
  });

  await runInTenant(spaceId, async () => {
    await withTransaction(pool, (client) => insertSpaceProfile(client, { name, locale: owner.locale }));
    await provisionTenant(pool, spaceId, { spaceTimezone: owner.timezone });
  });
  return spaceId;
}
