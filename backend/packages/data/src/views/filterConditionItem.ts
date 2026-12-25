import type { FilterCondition } from "./filterTree.js";

/** The item a condition names; `null` for one that names none. */
export function itemIdOfCondition(condition: FilterCondition): string | null {
  switch (condition.type) {
    case "relation_contains":
    case "relation_not_contains":
    case "relation_path_contains":
    case "relation_in_project_subtree":
    case "relation_path_in_project_subtree":
      return condition.value.toLowerCase();
    default:
      return null;
  }
}
