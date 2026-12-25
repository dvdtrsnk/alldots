// The configuration of a view that moves with its database, without what stays and with the ids of the target.
import { isDeepStrictEqual } from "node:util";
import { parseViewConfig, type ViewConfig } from "../../views/viewConfig.js";
import { itemIdOfCondition } from "../../views/filterConditionItem.js";
import type { FilterCondition, FilterNode } from "../../views/filterTree.js";

export interface ViewCrossing {
  /** Columns of the view's database that do not cross. */
  leavingKeys: ReadonlySet<string>;
  /** Items that cross with their ids. */
  itemIds: ReadonlySet<string>;
  /** What else crosses, with its counterpart. */
  ids: ReadonlyMap<string, string>;
}

/**
 * `raw` without the conditions and columns that name a column or an item that does not cross, and with every id of
 * `ids` replaced by its counterpart; `null` when nothing changes. A filter that loses a condition shows more rows,
 * never fewer.
 */
export function adaptViewConfig(raw: Record<string, unknown>, crossing: ViewCrossing): ViewConfig | null {
  const adapted = parseViewConfig(replaceIds(withoutLeaving(parseViewConfig(raw), crossing), crossing.ids));
  return isDeepStrictEqual(adapted, raw) ? null : adapted;
}

/** `value` with every string that is an id of `ids` replaced by its counterpart, however deep it stands. */
export function replaceIds(value: unknown, ids: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string") return ids.get(value.toLowerCase()) ?? value;
  if (Array.isArray(value)) return value.map((entry) => replaceIds(entry, ids));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, replaceIds(entry, ids)]));
}

function withoutLeaving(config: ViewConfig, crossing: ViewCrossing): ViewConfig {
  const keys = crossing.leavingKeys;
  const { filter, sort, groupBy, propertyOrder, visibility, widths, ...rest } = config;
  const kept = <T>(record: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(record).filter(([key]) => !keys.has(key)));
  const keptFilter = filter && withoutLeavingConditions(filter, crossing);
  const keptSort = sort?.filter((spec) => spec.property === undefined || !keys.has(spec.property));
  return {
    ...rest,
    ...(keptFilter ? { filter: keptFilter } : {}),
    ...(keptSort ? { sort: keptSort } : {}),
    ...(groupBy !== undefined && !keys.has(groupBy) ? { groupBy } : {}),
    ...(propertyOrder ? { propertyOrder: propertyOrder.filter((key) => !keys.has(key)) } : {}),
    ...(visibility ? { visibility: kept(visibility) } : {}),
    ...(widths ? { widths: kept(widths) } : {}),
  };
}

/**
 * `node` without the conditions that leave, `null` when nothing of it can stay. What is left lets every row through that
 * `node` did, so an `or` goes as a whole with one of its branches. Under a `not` (`negated`) it is the other way round:
 * what is left lets no other row through, so there it is the `and` that goes.
 */
function withoutLeavingConditions(node: FilterNode, crossing: ViewCrossing, negated = false): FilterNode | null {
  if (node.type === "and" || node.type === "or") {
    const kept = node.nodes.map((child) => withoutLeavingConditions(child, crossing, negated));
    const nodes = kept.filter((child) => child !== null);
    const goesAsWhole = node.type === (negated ? "and" : "or") && nodes.length < kept.length;
    return goesAsWhole || nodes.length === 0 ? null : { type: node.type, nodes };
  }
  if (node.type === "not") {
    const child = withoutLeavingConditions(node.node, crossing, !negated);
    return child && { type: "not", node: child };
  }
  const itemId = itemIdOfCondition(node);
  const itemCrosses = itemId === null || crossing.itemIds.has(itemId) || crossing.ids.has(itemId);
  return itemCrosses && !keysOf(node).some((key) => crossing.leavingKeys.has(key)) ? node : null;
}

/** The columns a condition names; the second step of a path is a column of another database. */
function keysOf(condition: FilterCondition): string[] {
  if ("path" in condition) return [condition.path[0]];
  if (condition.type === "date_relative" && condition.endProperty !== undefined) {
    return [condition.property, condition.endProperty];
  }
  return [condition.property];
}
