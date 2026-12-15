import { z } from "zod";
import { ValidationError } from "../errors.js";

/** Closed condition set; keep identical to shared/genericOperations/filterSort.ts. */
export const FILTER_CONDITION_TYPES = [
  "equals",
  "not_equals",
  "contains",
  "not_contains",
  "starts_with",
  "ends_with",
  "is_empty",
  "is_not_empty",
  "before",
  "after",
  "on_or_before",
  "on_or_after",
  "date_range",
  "date_relative",
  "lt",
  "lte",
  "gt",
  "gte",
  "in",
  // Relation values live in `item_relations`, not `properties`, so they need their own condition types.
  "relation_contains",
  "relation_not_contains",
  "relation_path_contains",
  "relation_is_empty",
  "relation_is_not_empty",
  "relation_in_project_subtree",
  "relation_path_in_project_subtree",
] as const;
export type FilterConditionType = (typeof FILTER_CONDITION_TYPES)[number];

export const DATE_RELATIVE_PRESETS = [
  "today",
  "tomorrow",
  "thisWeek",
  "nextWeek",
  "thisMonth",
  "upcoming",
  "past",
  "onOrBeforeToday",
  "last7",
  "last30",
  "thisYear",
  "olderThan30",
  "beforeNow",
] as const;
export type DateRelativePresetName = (typeof DATE_RELATIVE_PRESETS)[number];
/** Inclusive; negative is the past; no `toDays` means no upper bound. */
export type DateRelativeRange = { fromDays: number; toDays?: number };
export type DateRelativePreset = DateRelativePresetName | DateRelativeRange;

export type FilterCondition =
  | { type: "equals" | "not_equals"; property: string; value: string | number | boolean }
  | { type: "contains" | "not_contains" | "starts_with" | "ends_with"; property: string; value: string }
  | { type: "is_empty" | "is_not_empty"; property: string }
  | { type: "before" | "after" | "on_or_before" | "on_or_after"; property: string; value: string }
  | { type: "date_range"; property: string; value: { from: string; to: string } }
  | { type: "date_relative"; property: string; endProperty?: string; preset: DateRelativePreset }
  | { type: "lt" | "lte" | "gt" | "gte"; property: string; value: number }
  | { type: "in"; property: string; value: string[] }
  | { type: "relation_contains" | "relation_not_contains"; property: string; value: string }
  | { type: "relation_path_contains"; path: [string, string]; value: string }
  | { type: "relation_is_empty" | "relation_is_not_empty"; property: string }
  /** `property` is a relation to Projects; matches an item related to the project `value` or to any live project below it. */
  | { type: "relation_in_project_subtree"; property: string; value: string }
  /**
   * `path[0]` is a relation of the item to an intermediate item, `path[1]` a relation of the intermediate item to
   * Projects; matches an item whose intermediate item is related to the project `value` or to any live project below it.
   */
  | { type: "relation_path_in_project_subtree"; path: [string, string]; value: string };

export type FilterNode =
  | FilterCondition
  | { type: "and"; nodes: FilterNode[] }
  | { type: "or"; nodes: FilterNode[] }
  | { type: "not"; node: FilterNode };

const property = z.string().min(1);
const scalarValue = z.union([z.string(), z.number(), z.boolean()]);

const RELATIVE_DAYS_LIMIT = 36500;
const relativeDays = z.number().int().min(-RELATIVE_DAYS_LIMIT).max(RELATIVE_DAYS_LIMIT);
const dateRelativePreset = z.union([
  z.enum(DATE_RELATIVE_PRESETS),
  z
    .object({ fromDays: relativeDays, toDays: relativeDays.optional() })
    .strict()
    .refine((range) => range.toDays === undefined || range.fromDays <= range.toDays, {
      message: "fromDays must not exceed toDays",
    }),
]);

const filterConditionSchema = z.union([
  z.object({ type: z.enum(["equals", "not_equals"]), property, value: scalarValue }),
  z.object({ type: z.enum(["contains", "not_contains", "starts_with", "ends_with"]), property, value: z.string() }),
  z.object({ type: z.enum(["is_empty", "is_not_empty"]), property }),
  z.object({ type: z.enum(["before", "after", "on_or_before", "on_or_after"]), property, value: z.string() }),
  z.object({ type: z.literal("date_range"), property, value: z.object({ from: z.string(), to: z.string() }) }),
  z
    .object({
      type: z.literal("date_relative"),
      property,
      endProperty: property.optional(),
      preset: dateRelativePreset,
    })
    .strict(),
  z.object({ type: z.enum(["lt", "lte", "gt", "gte"]), property, value: z.number().finite() }),
  z.object({ type: z.literal("in"), property, value: z.array(z.string()).min(1) }),
  // Validated as a uuid here so a malformed id is a ValidationError, not a raw Postgres cast error.
  z.object({ type: z.enum(["relation_contains", "relation_not_contains"]), property, value: z.uuid() }),
  z
    .object({ type: z.literal("relation_path_contains"), path: z.tuple([property, property]), value: z.uuid() })
    .strict(),
  z.object({ type: z.enum(["relation_is_empty", "relation_is_not_empty"]), property }).strict(),
  z.object({ type: z.literal("relation_in_project_subtree"), property, value: z.uuid() }).strict(),
  z
    .object({
      type: z.literal("relation_path_in_project_subtree"),
      path: z.tuple([property, property]),
      value: z.uuid(),
    })
    .strict(),
]);

/**
 * Unrolled into `MAX_FILTER_DEPTH` levels instead of a `z.lazy` self-reference, which has no depth bound: a few
 * thousand nested `not`/`and`/`or` levels overflow the stack. A deeper tree fails validation (400); `nodes` is capped
 * to bound fan-out per level.
 */
const MAX_FILTER_DEPTH = 8;
const MAX_FILTER_NODES_PER_LEVEL = 20;

function buildFilterNodeSchema(remainingDepth: number): z.ZodType<FilterNode> {
  if (remainingDepth <= 0) return filterConditionSchema;
  const child = buildFilterNodeSchema(remainingDepth - 1);
  return z.union([
    filterConditionSchema,
    z.object({ type: z.literal("and"), nodes: z.array(child).min(1).max(MAX_FILTER_NODES_PER_LEVEL) }),
    z.object({ type: z.literal("or"), nodes: z.array(child).min(1).max(MAX_FILTER_NODES_PER_LEVEL) }),
    z.object({ type: z.literal("not"), node: child }),
  ]);
}

export const filterNodeSchema: z.ZodType<FilterNode> = buildFilterNodeSchema(MAX_FILTER_DEPTH);

export function parseFilterNode(raw: unknown): FilterNode {
  const result = filterNodeSchema.safeParse(raw);
  if (!result.success) {
    throw new ValidationError(`Invalid filter tree: ${result.error.message}`, {
      field: "filter",
      issues: result.error.issues,
    });
  }
  return result.data;
}
