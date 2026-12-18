import type { Queryable } from "../db/pool.js";
import type { ItemRow } from "../types.js";
import { personalDefault, scopeMemberUserId } from "./personalContext.js";
import { listMemberValues, listPersonalProperties } from "./memberPropertyValuesStore.js";

/**
 * In a space, the items as the reading member reads them: for each personal property of the item's database the
 * member's own value, else the property's default, else none, and nothing of any other member. Without a member in
 * scope the items are returned as they are, which holds no personal value in a space and an ordinary one in a
 * personal tenant.
 */
export async function projectPersonalValues<T extends Pick<ItemRow, "id" | "databaseId" | "properties">>(
  client: Queryable,
  items: T[],
): Promise<T[]> {
  const userId = scopeMemberUserId();
  if (userId === null || items.length === 0) return items;
  const properties = await listPersonalProperties(client, [...new Set(items.map((item) => item.databaseId))]);
  if (properties.length === 0) return items;
  const own = new Map(
    (
      await listMemberValues(
        client,
        userId,
        items.map((item) => item.id),
        properties.map((property) => property.id),
      )
    ).map((row) => [`${row.itemId}:${row.propertyId}`, row.value]),
  );
  return items.map((item) => {
    const mine = properties.filter((property) => property.databaseId === item.databaseId);
    if (mine.length === 0) return item;
    const values = { ...item.properties };
    for (const property of mine) {
      delete values[property.key];
      const key = `${item.id}:${property.id}`;
      if (own.has(key)) {
        values[property.key] = own.get(key);
        continue;
      }
      const fallback = personalDefault(property);
      if (fallback !== undefined) values[property.key] = fallback.value;
    }
    return { ...item, properties: values };
  });
}
