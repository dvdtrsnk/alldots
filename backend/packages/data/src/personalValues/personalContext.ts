import { currentTenantScope } from "@alldots/shared";
import { getTenantKind } from "../auth/usersStore.js";
import type { Queryable } from "../db/pool.js";
import type { PropertyRow } from "../types.js";

/**
 * The member a space request runs for, from its scope; `null` for work with no member (a queue job, a heartbeat, an
 * agent run) and in a personal tenant, whose scope carries the session user as an acting user, never as a member.
 */
export function scopeMemberUserId(): string | null {
  const scope = currentTenantScope();
  return scope?.kind === "tenant" ? (scope.member?.userId ?? null) : null;
}

/** Whether the tenant in scope is a space, for work that may carry no member. */
export async function isSpaceTenant(client: Queryable): Promise<boolean> {
  return scopeMemberUserId() !== null || (await getTenantKind(client)) === "space";
}

/** The default a read of a member who set no value returns; `undefined` when the property declares none. */
export function personalDefault(property: Pick<PropertyRow, "config">): { value: unknown } | undefined {
  return Object.hasOwn(property.config, "default") ? { value: property.config.default } : undefined;
}
