import type { PersonalValueWriteHook } from "../chokePoint/hooks.js";
import { ValidationError } from "../errors.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import {
  deleteMemberValue,
  listMemberValues,
  listPersonalProperties,
  nextMemberPinnedOrder,
  upsertMemberValue,
} from "../personalValues/memberPropertyValuesStore.js";

/**
 * A member's own pin of a project: a finished or archived project cannot be pinned, an unpinned project holds no
 * `pinnedOrder` of the member's, and a pin without an order goes last among the member's pins.
 */
export const projectPersonalPinHook: PersonalValueWriteHook = async ({ client, database, item, userId, values }) => {
  if (!database.system || database.ownerModuleId !== PROJECTS_MODULE_ID) return;
  if (!Object.hasOwn(values, "pinned") && !Object.hasOwn(values, "pinnedOrder")) return;
  const status = item.properties.status;
  if (values.pinned === true && (status === "done" || status === "archived")) {
    throw new ValidationError("A finished or archived project cannot be pinned", { field: "pinned" });
  }
  const properties = await listPersonalProperties(client, [database.id]);
  const pinnedProperty = properties.find((property) => property.key === "pinned");
  const orderProperty = properties.find((property) => property.key === "pinnedOrder");
  if (!pinnedProperty || !orderProperty) return;
  const own = await listMemberValues(client, userId, [item.id], [pinnedProperty.id, orderProperty.id]);
  const pinned = own.find((row) => row.propertyId === pinnedProperty.id)?.value === true;
  const hasOrder = own.some((row) => row.propertyId === orderProperty.id);
  if (!pinned) {
    if (hasOrder) await deleteMemberValue(client, { userId, itemId: item.id, propertyId: orderProperty.id });
    return;
  }
  if (hasOrder) return;
  const order = await nextMemberPinnedOrder(client, {
    userId,
    databaseId: database.id,
    pinnedPropertyId: pinnedProperty.id,
    pinnedOrderPropertyId: orderProperty.id,
  });
  await upsertMemberValue(client, { userId, itemId: item.id, propertyId: orderProperty.id, value: order });
};
