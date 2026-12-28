import { appModuleSatelliteHiddenSql } from "../appModules/closedAppModuleDatabases.js";
import type { Queryable } from "../db/pool.js";
import { ValidationError } from "../errors.js";
import { PROJECT_SUBPROJECTS_KEY, projectSubtreeIdsSql } from "../projects/projectTree.js";
import { closedDatabaseRefusal } from "./closedDatabaseRefusal.js";
import { getSystemTimezone } from "../systemSettings.js";
import type { PropertyType } from "../types.js";
import type { FilterCondition, FilterNode } from "./filterTree.js";
import { resolveDayRange, type FilterCompileContext } from "./relativeDates.js";
import { guardedDateTime } from "./storedValueGuards.js";
import { jsonSqlAsText, personalJsonSql, type PersonalValueSource } from "../personalValues/personalValueSql.js";

export type { FilterCompileContext } from "./relativeDates.js";

const DATE_ONLY_PATTERN = "^\\d{4}-\\d{2}-\\d{2}$";

/** A relation property also carries its definition and side, since its value is an `item_relations` edge. */
export interface FilterProperty {
  type: PropertyType;
  relationDefinitionId?: string;
  relationSide?: "a" | "b";
  targetDatabaseId?: string;
  /** The relation's target database is the system Projects database. */
  targetIsProjects?: boolean;
  targetRelationProperties?: FilterProperties;
  /** A rollup whose value is a number (any aggregation but `earliest`/`latest`). */
  numericRollup?: boolean;
  /** A rollup's source database (`rollup_dependencies.source_database_id`). */
  sourceDatabaseId?: string;
  /** A personal property of a space: its value is the reading member's row, not `items.properties`. */
  personalSource?: PersonalValueSource;
  /** The value is withheld from the reader, so every item reads as one without it. */
  withheld?: boolean;
}

export type FilterProperties = Map<string, FilterProperty>;

type RelationCondition = Extract<FilterCondition, { type: "relation_contains" | "relation_not_contains" }>;
type RelationEmptinessCondition = Extract<FilterCondition, { type: "relation_is_empty" | "relation_is_not_empty" }>;
type ProjectSubtreeCondition = Extract<FilterCondition, { type: "relation_in_project_subtree" }>;
type PathCondition = Extract<FilterCondition, { type: "relation_path_contains" | "relation_path_in_project_subtree" }>;

function isRelationCondition(
  node: FilterCondition,
): node is RelationCondition | RelationEmptinessCondition | ProjectSubtreeCondition {
  return (
    node.type === "relation_contains" ||
    node.type === "relation_not_contains" ||
    node.type === "relation_is_empty" ||
    node.type === "relation_is_not_empty" ||
    node.type === "relation_in_project_subtree"
  );
}

/**
 * Refuses any condition on a relation into, or rollup over, a closed database: it would reveal which items link to
 * that database's records, or how many, without returning one.
 */
function assertPropertyNotClosed(
  key: string,
  property: FilterProperty,
  closedDatabaseIds: ReadonlySet<string> | undefined,
): void {
  const reached = property.type === "relation" ? property.targetDatabaseId : property.sourceDatabaseId;
  if (reached !== undefined && closedDatabaseIds?.has(reached)) {
    throw closedDatabaseRefusal(key, reached, closedDatabaseIds);
  }
}

function isRelationEmptinessCondition(node: FilterCondition): node is RelationEmptinessCondition {
  return node.type === "relation_is_empty" || node.type === "relation_is_not_empty";
}

/**
 * `AND NOT <the item `ref` is a satellite of a disabled app module>`, or nothing when the filter is not a reader's. A
 * reader reads an edge to a satellite as one that does not exist, so a relation condition must not match it either: it
 * would tell which items link to the hidden item, or that any does.
 */
function notSatellite(hideSatellites: boolean, ref: { itemId: string; databaseId: string }): string {
  return hideSatellites ? `AND NOT ${appModuleSatelliteHiddenSql(ref)}` : "";
}

/**
 * An edge counts only when its other end is a live item of the target database, and for a reader not a satellite of a
 * disabled app module. Only the `a`/`b` side names from the registered definition are interpolated; `OFFSET 0` keeps
 * the lateral lookup a per-edge probe of the target database.
 */
function compileRelationEmptinessCondition(
  node: RelationEmptinessCondition,
  property: FilterProperty,
  params: unknown[],
  hideSatellites: boolean,
): string {
  if (!property.relationDefinitionId || !property.relationSide || !property.targetDatabaseId) {
    throw new ValidationError(`Relation property '${node.property}' has no resolvable relation definition`, {
      field: node.property,
    });
  }
  const ownSide = property.relationSide === "a" ? "item_a" : "item_b";
  const targetSide = property.relationSide === "a" ? "item_b" : "item_a";
  params.push(property.relationDefinitionId);
  const definitionParam = params.length;
  params.push(property.targetDatabaseId);
  const databaseParam = params.length;
  const visibleOnly = notSatellite(hideSatellites, { itemId: "live.id", databaseId: "live.database_id" });
  const exists = `EXISTS (
    SELECT 1 FROM item_relations r
    CROSS JOIN LATERAL (
      SELECT live.id FROM items live
      WHERE live.database_id = $${databaseParam}::uuid
        AND live.id = r.${targetSide}
        AND live.deleted_at IS NULL
        ${visibleOnly}
      OFFSET 0
    ) live_target
    WHERE r.relation_definition_id = $${definitionParam}
      AND r.${ownSide} = items.id
  )`;
  return node.type === "relation_is_not_empty" ? exists : `(NOT ${exists})`;
}

/**
 * An existence check over `item_relations` with bound ids; only the `a`/`b` side from the property's registered
 * definition (never from the filter node) is interpolated. For a reader the edge does not exist when its target is a
 * satellite of a disabled app module.
 */
function compileRelationCondition(
  node: RelationCondition,
  property: FilterProperty,
  params: unknown[],
  hideSatellites: boolean,
): string {
  if (!property.relationDefinitionId || !property.relationSide) {
    throw new ValidationError(`Relation property '${node.property}' has no relation definition`, {
      field: node.property,
    });
  }
  const ownSide = property.relationSide === "a" ? "item_a" : "item_b";
  const targetSide = property.relationSide === "a" ? "item_b" : "item_a";
  params.push(property.relationDefinitionId);
  const definitionParam = params.length;
  params.push(node.value);
  const targetParam = params.length;
  const exists = hideSatellites
    ? `EXISTS (SELECT 1 FROM item_relations r JOIN items sat_target ON sat_target.id = r.${targetSide}
         WHERE r.relation_definition_id = $${definitionParam} AND r.${ownSide} = items.id AND r.${targetSide} = $${targetParam}::uuid
           ${notSatellite(true, { itemId: "sat_target.id", databaseId: "sat_target.database_id" })})`
    : `EXISTS (SELECT 1 FROM item_relations r WHERE r.relation_definition_id = $${definitionParam} AND r.${ownSide} = items.id AND r.${targetSide} = $${targetParam}::uuid)`;
  return node.type === "relation_contains" ? exists : `(NOT ${exists})`;
}

/**
 * The id of the `Projects.subprojects` relation definition that the relation property `property` leads to. The property
 * must be a registered relation to Projects whose `targetRelationProperties` hold that relation on side A, else
 * `ValidationError` naming `field`; `description` says what was meant to point at Projects.
 */
function projectTreeDefinitionOf(property: FilterProperty, field: string, description: string): string {
  const tree = property.targetRelationProperties?.get(PROJECT_SUBPROJECTS_KEY);
  if (
    !property.relationDefinitionId ||
    !property.relationSide ||
    !property.targetDatabaseId ||
    property.targetIsProjects !== true ||
    tree?.type !== "relation" ||
    !tree.relationDefinitionId ||
    tree.relationSide !== "a" ||
    tree.targetDatabaseId !== property.targetDatabaseId
  ) {
    throw new ValidationError(`${description} is not a relation to projects`, { field });
  }
  return tree.relationDefinitionId;
}

/**
 * An existence check over `item_relations`: the item's relation holds the project `node.value` or a live project below
 * it. The subtree is one uncorrelated `ARRAY(...)`, so Postgres evaluates it once per statement, from the
 * `subprojects` relation of the Projects database that the property points at (`targetRelationProperties`). The
 * property must point at Projects, else `validation_failed` on it. Only the `a`/`b` sides from the registered
 * definitions are interpolated. For a reader the edge does not exist when its target is a satellite of a disabled app
 * module.
 */
function compileProjectSubtreeCondition(
  node: ProjectSubtreeCondition,
  property: FilterProperty,
  params: unknown[],
  hideSatellites: boolean,
): string {
  const treeDefinitionId = projectTreeDefinitionOf(property, node.property, `Property '${node.property}'`);
  const ownSide = property.relationSide === "a" ? "item_a" : "item_b";
  const targetSide = property.relationSide === "a" ? "item_b" : "item_a";
  params.push(property.relationDefinitionId);
  const definitionParam = params.length;
  params.push(treeDefinitionId);
  const treeParam = params.length;
  params.push(node.value);
  const rootParam = params.length;
  const visibleOnly = hideSatellites
    ? `AND EXISTS (SELECT 1 FROM items sat_target
         WHERE sat_target.tenant_id = app_tenant_default() AND sat_target.id = r.${targetSide}
         ${notSatellite(true, { itemId: "sat_target.id", databaseId: "sat_target.database_id" })})`
    : "";
  return `EXISTS (SELECT 1 FROM item_relations r
    WHERE r.tenant_id = app_tenant_default() AND r.relation_definition_id = $${definitionParam}
      AND r.${ownSide} = items.id
      AND r.${targetSide} = ANY(ARRAY(${projectSubtreeIdsSql(treeParam, rootParam)}))
      ${visibleOnly})`;
}

/** The two relations of a path, resolved from the registered definitions; nothing here comes from the filter node. */
interface ResolvedRelationPath {
  /** The second hop, which the caller may check further. */
  second: FilterProperty;
  firstDefinitionId: string;
  /** The database of the intermediate items: where the first relation ends and the second begins. */
  intermediateDatabaseId: string;
  secondDefinitionId: string;
  firstOwn: "item_a" | "item_b";
  firstTarget: "item_a" | "item_b";
  secondOwn: "item_a" | "item_b";
  secondTarget: "item_a" | "item_b";
}

/**
 * The two registered relations of `node.path`, else `ValidationError` on `filter`. Either hop can reach a closed
 * database (the intermediate items, or the item the second hop ends on), which is refused for an agent that may not
 * read it.
 */
function resolveRelationPath(
  node: PathCondition,
  properties: FilterProperties,
  closedDatabaseIds: ReadonlySet<string> | undefined,
): ResolvedRelationPath {
  const first = properties.get(node.path[0]);
  const second = first?.targetRelationProperties?.get(node.path[1]);
  if (
    first?.type !== "relation" ||
    !first.relationDefinitionId ||
    !first.relationSide ||
    !first.targetDatabaseId ||
    second?.type !== "relation" ||
    !second.relationDefinitionId ||
    !second.relationSide
  ) {
    throw new ValidationError("Filter requires a resolvable two-relation path", { field: "filter" });
  }
  assertPropertyNotClosed(node.path[0], first, closedDatabaseIds);
  assertPropertyNotClosed(node.path[1], second, closedDatabaseIds);
  return {
    second,
    firstDefinitionId: first.relationDefinitionId,
    intermediateDatabaseId: first.targetDatabaseId,
    secondDefinitionId: second.relationDefinitionId,
    firstOwn: first.relationSide === "a" ? "item_a" : "item_b",
    firstTarget: first.relationSide === "a" ? "item_b" : "item_a",
    secondOwn: second.relationSide === "a" ? "item_a" : "item_b",
    secondTarget: second.relationSide === "a" ? "item_b" : "item_a",
  };
}

/**
 * Two registered relations with a live intermediate item of its own database. For a reader neither the intermediate
 * item nor the item the second relation ends on may be a satellite of a disabled app module.
 */
function compileRelationPathCondition(
  node: Extract<FilterCondition, { type: "relation_path_contains" }>,
  properties: FilterProperties,
  params: unknown[],
  closedDatabaseIds: ReadonlySet<string> | undefined,
  hideSatellites: boolean,
): string {
  const path = resolveRelationPath(node, properties, closedDatabaseIds);
  params.push(path.firstDefinitionId);
  const firstParam = params.length;
  params.push(path.intermediateDatabaseId);
  const databaseParam = params.length;
  params.push(path.secondDefinitionId);
  const secondParam = params.length;
  params.push(node.value);
  const valueParam = params.length;
  const visibleIntermediate = notSatellite(hideSatellites, {
    itemId: "intermediate.id",
    databaseId: "intermediate.database_id",
  });
  const visibleEnd = hideSatellites
    ? `AND EXISTS (SELECT 1 FROM items path_end WHERE path_end.id = path_second.${path.secondTarget}
         ${notSatellite(true, { itemId: "path_end.id", databaseId: "path_end.database_id" })})`
    : "";
  return `EXISTS (
    SELECT 1 FROM item_relations path_first
    CROSS JOIN LATERAL (
      SELECT intermediate.id FROM items intermediate
      WHERE intermediate.database_id = $${databaseParam}::uuid
        AND intermediate.id = path_first.${path.firstTarget}
        AND intermediate.deleted_at IS NULL
        ${visibleIntermediate}
      OFFSET 0
    ) path_intermediate
    WHERE path_first.relation_definition_id = $${firstParam}
      AND path_first.${path.firstOwn} = items.id
      AND EXISTS (
        SELECT 1 FROM item_relations path_second
        WHERE path_second.relation_definition_id = $${secondParam}
          AND path_second.${path.secondOwn} = path_intermediate.id
          AND path_second.${path.secondTarget} = $${valueParam}::uuid
          ${visibleEnd}
      )
  )`;
}

/**
 * `compileRelationPathCondition` with the end of the path widened to a project subtree: the item's first relation
 * reaches a live intermediate item whose second relation holds the project `node.value` or a live project below it.
 * The second relation must point at Projects, else `validation_failed` on `filter`. The subtree is one uncorrelated
 * `ARRAY(...)`, evaluated once per statement. The tenant is restated on the relation and item tables of the path and of
 * the walk, next to row-level security. An intermediate item related to several projects of the subtree matches once,
 * since the match is an `EXISTS` on the item.
 */
function compileRelationPathSubtreeCondition(
  node: Extract<FilterCondition, { type: "relation_path_in_project_subtree" }>,
  properties: FilterProperties,
  params: unknown[],
  closedDatabaseIds: ReadonlySet<string> | undefined,
  hideSatellites: boolean,
): string {
  const path = resolveRelationPath(node, properties, closedDatabaseIds);
  const treeDefinitionId = projectTreeDefinitionOf(
    path.second,
    "filter",
    `The second relation of the path ('${node.path[1]}')`,
  );
  params.push(path.firstDefinitionId);
  const firstParam = params.length;
  params.push(path.intermediateDatabaseId);
  const databaseParam = params.length;
  params.push(path.secondDefinitionId);
  const secondParam = params.length;
  params.push(treeDefinitionId);
  const treeParam = params.length;
  params.push(node.value);
  const rootParam = params.length;
  const visibleIntermediate = notSatellite(hideSatellites, {
    itemId: "intermediate.id",
    databaseId: "intermediate.database_id",
  });
  const visibleEnd = hideSatellites
    ? `AND EXISTS (SELECT 1 FROM items path_end
         WHERE path_end.tenant_id = app_tenant_default() AND path_end.id = path_second.${path.secondTarget}
         ${notSatellite(true, { itemId: "path_end.id", databaseId: "path_end.database_id" })})`
    : "";
  return `EXISTS (
    SELECT 1 FROM item_relations path_first
    CROSS JOIN LATERAL (
      SELECT intermediate.id FROM items intermediate
      WHERE intermediate.tenant_id = app_tenant_default()
        AND intermediate.database_id = $${databaseParam}::uuid
        AND intermediate.id = path_first.${path.firstTarget}
        AND intermediate.deleted_at IS NULL
        ${visibleIntermediate}
      OFFSET 0
    ) path_intermediate
    WHERE path_first.tenant_id = app_tenant_default()
      AND path_first.relation_definition_id = $${firstParam}
      AND path_first.${path.firstOwn} = items.id
      AND EXISTS (
        SELECT 1 FROM item_relations path_second
        WHERE path_second.tenant_id = app_tenant_default()
          AND path_second.relation_definition_id = $${secondParam}
          AND path_second.${path.secondOwn} = path_intermediate.id
          AND path_second.${path.secondTarget} = ANY(ARRAY(${projectSubtreeIdsSql(treeParam, rootParam)}))
          ${visibleEnd}
      )
  )`;
}

/** `::date` when every operand is date-only, so the comparison never depends on a time zone; else `::timestamptz`. */
function dateComparisonCast(operands: string[]): "::date" | "::timestamptz" {
  return operands.every((operand) => new RegExp(DATE_ONLY_PATTERN).test(operand)) ? "::date" : "::timestamptz";
}

/** The stored text read as the comparison's type; a value that is not a date reads as NULL and never matches. */
function guardedStoredDate(textField: string, cast: ReturnType<typeof dateComparisonCast>): string {
  return guardedDateTime(textField, cast === "::date" ? "date" : "timestamptz");
}

/** A date-only string as written, a timestamp via AT TIME ZONE; a value that is not a date reads as NULL. */
function dayExpression(field: string, zoneParam: number): string {
  return `(CASE WHEN ${field} ~ '${DATE_ONLY_PATTERN}' THEN ${guardedDateTime(field, "date")} ELSE (${guardedDateTime(field, "timestamptz")} AT TIME ZONE $${zoneParam}::text)::date END)`;
}

/**
 * Bounds come from the compile context and are bound, so no clock call appears in the SQL. Null never matches.
 * With `endProperty` the interval [property, endProperty or property] must intersect the range.
 */
function compileDateRelative(
  node: Extract<FilterCondition, { type: "date_relative" }>,
  properties: FilterProperties,
  params: unknown[],
  context: FilterCompileContext | undefined,
): string {
  if (!context) {
    throw new ValidationError("A relative date filter needs the tenant time zone and clock", { field: node.property });
  }
  for (const key of node.endProperty ? [node.property, node.endProperty] : [node.property]) {
    const property = properties.get(key);
    if (!property) throw new ValidationError(`Filter references unknown property '${key}'`, { field: key });
    if (property.type !== "date") {
      throw new ValidationError(
        `Condition 'date_relative' requires a date property, but '${key}' is '${property.type}'`,
        { field: key },
      );
    }
  }
  params.push(context.zone);
  const zoneParam = params.length;
  const field = (key: string): string => {
    params.push(key);
    return `properties ->> $${params.length}`;
  };
  const startField = field(node.property);
  const start = dayExpression(startField, zoneParam);
  const range = resolveDayRange(node.preset, context);
  const clauses: string[] = [`${start} IS NOT NULL`];
  if (node.preset === "beforeNow") {
    // A timestamp is compared as an instant, a date-only value as day < D.
    params.push(context.now.toISOString());
    const nowParam = params.length;
    params.push(range.to);
    const toParam = params.length;
    clauses.push(
      `(CASE WHEN ${startField} ~ '${DATE_ONLY_PATTERN}' THEN ${guardedDateTime(startField, "date")} <= $${toParam}::date ELSE ${guardedDateTime(startField, "timestamptz")} < $${nowParam}::timestamptz END)`,
    );
    return `(${clauses.join(" AND ")})`;
  }
  if (range.from !== undefined) {
    const end = node.endProperty ? `COALESCE(${dayExpression(field(node.endProperty), zoneParam)}, ${start})` : start;
    params.push(range.from);
    clauses.push(`${end} >= $${params.length}::date`);
  }
  if (range.to !== undefined) {
    params.push(range.to);
    clauses.push(`${start} <= $${params.length}::date`);
  }
  return `(${clauses.join(" AND ")})`;
}

/** Paired with `ESCAPE '\'` in the compiled SQL. */
function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** The SQL of a property's value as text and as `jsonb`; a personal property of a space reads the member's row. */
function valueFields(
  key: string,
  property: FilterProperty,
  params: unknown[],
): { textField: string; jsonField: string } {
  if (property.withheld) return { textField: "NULL::text", jsonField: "NULL::jsonb" };
  if (property.personalSource !== undefined) {
    const jsonField = personalJsonSql(property.personalSource, params);
    return { textField: jsonSqlAsText(jsonField), jsonField: `(${jsonField})` };
  }
  params.push(key);
  const column = property.type === "rollup" ? "computed" : "properties";
  return { textField: `${column} ->> $${params.length}`, jsonField: `${column} -> $${params.length}` };
}

/**
 * Every value, the property key included, is a bound `$N`; nothing from the node is concatenated into SQL. That
 * plus the closed condition set of filterTree.ts makes a filter incapable of SQL injection.
 */
function compileCondition(
  node: FilterCondition,
  properties: FilterProperties,
  params: unknown[],
  context: FilterCompileContext | undefined,
  closedDatabaseIds: ReadonlySet<string> | undefined,
  hideSatellites: boolean,
): string {
  if (node.type === "date_relative") return compileDateRelative(node, properties, params, context);
  if (node.type === "relation_path_contains") {
    return compileRelationPathCondition(node, properties, params, closedDatabaseIds, hideSatellites);
  }
  if (node.type === "relation_path_in_project_subtree") {
    return compileRelationPathSubtreeCondition(node, properties, params, closedDatabaseIds, hideSatellites);
  }
  const property = properties.get(node.property);
  if (!property) {
    throw new ValidationError(`Filter references unknown property '${node.property}'`, { field: node.property });
  }
  assertPropertyNotClosed(node.property, property, closedDatabaseIds);
  if (isRelationCondition(node) !== (property.type === "relation")) {
    throw new ValidationError(
      isRelationCondition(node)
        ? `Condition '${node.type}' requires a relation property, but '${node.property}' is '${property.type}'`
        : `Property '${node.property}' is a relation; filter it with relation_contains/relation_not_contains or relation_is_empty/relation_is_not_empty`,
      { field: node.property },
    );
  }
  if (isRelationEmptinessCondition(node)) {
    return compileRelationEmptinessCondition(node, property, params, hideSatellites);
  }
  if (node.type === "relation_in_project_subtree") {
    return compileProjectSubtreeCondition(node, property, params, hideSatellites);
  }
  if (isRelationCondition(node)) return compileRelationCondition(node, property, params, hideSatellites);

  if (property.type === "member" && node.type !== "in" && node.type !== "is_empty" && node.type !== "is_not_empty") {
    throw new ValidationError(
      `Condition '${node.type}' is not supported on the member property '${node.property}'; use in, is_empty or is_not_empty`,
      { field: node.property },
    );
  }

  // A rollup's value is written by the recompute worker into `items.computed`, never `properties`.
  const { textField, jsonField } = valueFields(node.property, property, params);
  // A multi_select and a member property store a jsonb array of strings.
  const isMultiSelect = property.type === "multi_select" || property.type === "member";

  switch (node.type) {
    case "equals":
      params.push(String(node.value));
      return `${textField} = $${params.length}`;
    case "not_equals":
      params.push(String(node.value));
      return `(${textField} IS DISTINCT FROM $${params.length})`;
    case "contains":
      params.push(`%${escapeLikePattern(node.value)}%`);
      return `${textField} ILIKE $${params.length} ESCAPE '\\'`;
    case "not_contains":
      params.push(`%${escapeLikePattern(node.value)}%`);
      return `(${textField} IS NULL OR ${textField} NOT ILIKE $${params.length} ESCAPE '\\')`;
    case "starts_with":
      params.push(`${escapeLikePattern(node.value)}%`);
      return `${textField} ILIKE $${params.length} ESCAPE '\\'`;
    case "ends_with":
      params.push(`%${escapeLikePattern(node.value)}`);
      return `${textField} ILIKE $${params.length} ESCAPE '\\'`;
    case "is_empty":
      // `properties ->> key` on a multi_select array renders "[]", never NULL or '', so check the jsonb form.
      return isMultiSelect
        ? `(${jsonField} IS NULL OR ${jsonField} = 'null'::jsonb OR ${jsonField} = '[]'::jsonb)`
        : `(${textField} IS NULL OR ${textField} = '')`;
    case "is_not_empty":
      return isMultiSelect
        ? `(${jsonField} IS NOT NULL AND ${jsonField} != 'null'::jsonb AND ${jsonField} != '[]'::jsonb)`
        : `(${textField} IS NOT NULL AND ${textField} != '')`;
    case "before": {
      params.push(node.value);
      const cast = dateComparisonCast([node.value]);
      return `${guardedStoredDate(textField, cast)} < $${params.length}${cast}`;
    }
    case "after": {
      params.push(node.value);
      const cast = dateComparisonCast([node.value]);
      return `${guardedStoredDate(textField, cast)} > $${params.length}${cast}`;
    }
    case "on_or_before": {
      params.push(node.value);
      const cast = dateComparisonCast([node.value]);
      return `${guardedStoredDate(textField, cast)} <= $${params.length}${cast}`;
    }
    case "on_or_after": {
      params.push(node.value);
      const cast = dateComparisonCast([node.value]);
      return `${guardedStoredDate(textField, cast)} >= $${params.length}${cast}`;
    }
    case "date_range": {
      params.push(node.value.from);
      const from = params.length;
      params.push(node.value.to);
      const to = params.length;
      const cast = dateComparisonCast([node.value.from, node.value.to]);
      return `${guardedStoredDate(textField, cast)} BETWEEN $${from}${cast} AND $${to}${cast}`;
    }
    case "lt":
    case "lte":
    case "gt":
    case "gte": {
      if (!(property.type === "number" || (property.type === "rollup" && property.numericRollup))) {
        throw new ValidationError(
          `Condition '${node.type}' requires a number or numeric rollup property, but '${node.property}' is '${property.type}'`,
          { field: node.property },
        );
      }
      params.push(node.value);
      const operator = { lt: "<", lte: "<=", gt: ">", gte: ">=" }[node.type];
      // CASE (unlike AND) guarantees a stored non-number never reaches the cast.
      return `(CASE WHEN jsonb_typeof(${jsonField}) = 'number' THEN (${textField})::numeric ${operator} $${params.length}::numeric ELSE false END)`;
    }
    case "in": {
      params.push(node.value);
      // An array-valued property stores a jsonb array, so `in` means overlap; other types use plain membership.
      return isMultiSelect
        ? `${jsonField} ?| $${params.length}::text[]`
        : `${textField} = ANY($${params.length}::text[])`;
    }
  }
}

/**
 * `context` (tenant zone and clock) is needed only for `date_relative`. A condition reaching a `closedDatabaseIds`
 * database is refused with `ForbiddenError`; absent for no reader. `hideSatellites` (a reader) makes a relation
 * condition ignore every edge to a satellite of a disabled app module, as the reader's relation reads do.
 */
export function compileFilterNode(
  node: FilterNode,
  properties: FilterProperties,
  params: unknown[],
  context?: FilterCompileContext,
  closedDatabaseIds?: ReadonlySet<string>,
  hideSatellites = false,
): string {
  const compile = (child: FilterNode): string =>
    compileFilterNode(child, properties, params, context, closedDatabaseIds, hideSatellites);
  switch (node.type) {
    case "and":
      return `(${node.nodes.map(compile).join(" AND ")})`;
    case "or":
      return `(${node.nodes.map(compile).join(" OR ")})`;
    case "not":
      return `(NOT ${compile(node.node)})`;
    default:
      return compileCondition(node, properties, params, context, closedDatabaseIds, hideSatellites);
  }
}

function filterUsesClock(node: FilterNode): boolean {
  switch (node.type) {
    case "and":
    case "or":
      return node.nodes.some(filterUsesClock);
    case "not":
      return filterUsesClock(node.node);
    default:
      return node.type === "date_relative";
  }
}

/** Reads the tenant zone only when the tree needs it. */
export async function resolveFilterCompileContext(
  client: Queryable,
  node: FilterNode,
  now?: Date,
): Promise<FilterCompileContext | undefined> {
  if (!filterUsesClock(node)) return undefined;
  return { zone: await getSystemTimezone(client), now: now ?? new Date() };
}
