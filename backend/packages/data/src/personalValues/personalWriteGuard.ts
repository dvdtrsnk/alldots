import { ValidationError } from "../errors.js";
import type { Queryable } from "../db/pool.js";
import type { PropertyRow } from "../types.js";
import { isSpaceTenant } from "./personalContext.js";
import { listPersonalProperties } from "./memberPropertyValuesStore.js";

/**
 * The keys of `properties` that hold one value per member: those marked personal when the tenant in scope is a space,
 * none in a personal tenant, where they are ordinary values. Asks the tenant's kind only when a personal property
 * exists.
 */
export async function spacePersonalKeys(client: Queryable, properties: readonly PropertyRow[]): Promise<Set<string>> {
  const personal = properties.filter((property) => property.personal);
  if (personal.length === 0 || !(await isSpaceTenant(client))) return new Set();
  return new Set(personal.map((property) => property.key));
}

/** An item write in a space may name no personal property; each member sets their own through the personal route. */
export function assertNoPersonalValueWrite(personalKeys: ReadonlySet<string>, named: Iterable<string>): void {
  for (const key of named) {
    if (personalKeys.has(key)) {
      throw new ValidationError(
        `Property '${key}' is personal to each member and is written through the personal route`,
        {
          field: key,
        },
      );
    }
  }
}

/**
 * `properties` without the personal properties of the database when the tenant in scope is a space, for a system
 * write that copies values from a template (a series' next occurrence) and so must not write a member's value.
 */
export async function withoutSpacePersonalValues(
  client: Queryable,
  databaseId: string,
  properties: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const personal = await listPersonalProperties(client, [databaseId]);
  if (personal.length === 0 || !(await isSpaceTenant(client))) return properties;
  const keys = new Set(personal.map((property) => property.key));
  return Object.fromEntries(Object.entries(properties).filter(([key]) => !keys.has(key)));
}
