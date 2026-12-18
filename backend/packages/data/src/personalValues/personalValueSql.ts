import type { PropertyRow } from "../types.js";
import { personalDefault, scopeMemberUserId } from "./personalContext.js";

/**
 * Where a filter or a sort reads a personal property of a space: the reading member's own row of
 * `member_property_values`, or the property's default.
 */
export interface PersonalValueSource {
  propertyId: string;
  userId: string;
  defaultValue?: unknown;
}

/**
 * The sources of the personal properties among `properties`, by key. Empty without a member in scope: in a personal
 * tenant the property is an ordinary value, and work in a space with no member reads none, since no shared value of a
 * personal property is ever stored.
 */
export function personalValueSources(properties: readonly PropertyRow[]): Map<string, PersonalValueSource> {
  const sources = new Map<string, PersonalValueSource>();
  const userId = scopeMemberUserId();
  if (userId === null) return sources;
  for (const property of properties.filter((candidate) => candidate.personal)) {
    const fallback = personalDefault(property);
    sources.set(property.key, {
      propertyId: property.id,
      userId,
      ...(fallback === undefined ? {} : { defaultValue: fallback.value }),
    });
  }
  return sources;
}

/**
 * The `jsonb` of the property on the row of `items` in the statement, as `properties -> key` is for an ordinary one.
 * Every value is bound.
 */
export function personalJsonSql(source: PersonalValueSource, params: unknown[]): string {
  params.push(source.userId);
  const user = params.length;
  params.push(source.propertyId);
  const property = params.length;
  const own = `(SELECT m.value FROM member_property_values m WHERE m.user_id = $${user} AND m.item_id = items.id AND m.property_id = $${property})`;
  if (!Object.hasOwn(source, "defaultValue")) return own;
  params.push(JSON.stringify(source.defaultValue));
  return `COALESCE(${own}, $${params.length}::jsonb)`;
}

/** The text of a `jsonb` expression, as `properties ->> key` is for an ordinary property. */
export function jsonSqlAsText(jsonSql: string): string {
  return `(${jsonSql}) #>> '{}'`;
}
