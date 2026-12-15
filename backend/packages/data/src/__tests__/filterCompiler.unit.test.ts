import { describe, expect, it } from "vitest";
import { compileFilterNode, type FilterProperties, type FilterProperty } from "../views/filterCompiler.js";
import { filterNodeSchema as sharedSchema, FILTER_CONDITION_TYPES as sharedTypes } from "@alldots/shared";
import { filterNodeSchema as dataSchema, FILTER_CONDITION_TYPES, parseFilterNode } from "../views/filterTree.js";
import { ForbiddenError, ValidationError } from "../errors.js";

function properties(entries: Array<[string, FilterProperty]>): FilterProperties {
  return new Map(entries);
}

describe("compileFilterNode", () => {
  it("compiles a scalar condition to a parameterized predicate, never inlining the value", () => {
    const props = properties([["title", { type: "text" }]]);
    const params: unknown[] = [];
    const sql = compileFilterNode(parseFilterNode({ type: "equals", property: "title", value: "Dune" }), props, params);

    expect(sql).toBe("properties ->> $1 = $2");
    expect(params).toEqual(["title", "Dune"]);
  });

  it("compiles and/or/not into nested parenthesized groups sharing one params array", () => {
    const props = properties([
      ["title", { type: "text" }],
      ["year", { type: "number" }],
    ]);
    const params: unknown[] = [];
    const node = parseFilterNode({
      type: "and",
      nodes: [
        { type: "not", node: { type: "is_empty", property: "title" } },
        {
          type: "or",
          nodes: [
            { type: "equals", property: "year", value: 1984 },
            { type: "equals", property: "year", value: 1985 },
          ],
        },
      ],
    });

    const sql = compileFilterNode(node, props, params);

    expect(sql).toBe(
      "((NOT (properties ->> $1 IS NULL OR properties ->> $1 = '')) AND (properties ->> $2 = $3 OR properties ->> $4 = $5))",
    );
    expect(params).toEqual(["title", "year", "1984", "year", "1985"]);
  });

  it("escapes LIKE metacharacters in contains/starts_with/ends_with so a value can never inject its own wildcard", () => {
    const props = properties([["title", { type: "text" }]]);
    const params: unknown[] = [];
    compileFilterNode(parseFilterNode({ type: "contains", property: "title", value: "50%_off\\" }), props, params);

    expect(params).toEqual(["title", "%50\\%\\_off\\\\%"]);
  });

  it("rejects a filter that references an unknown property", () => {
    const props = properties([["title", { type: "text" }]]);
    expect(() =>
      compileFilterNode(parseFilterNode({ type: "equals", property: "nope", value: "x" }), props, []),
    ).toThrow(ValidationError);
  });

  it("rejects relation_contains against a non-relation property, and equals against a relation property", () => {
    const props = properties([
      ["title", { type: "text" }],
      ["tasks", { type: "relation", relationDefinitionId: "rel-1", relationSide: "a" }],
    ]);

    expect(() =>
      compileFilterNode(
        parseFilterNode({
          type: "relation_contains",
          property: "title",
          value: "00000000-0000-0000-0000-000000000000",
        }),
        props,
        [],
      ),
    ).toThrow(ValidationError);

    expect(() =>
      compileFilterNode(parseFilterNode({ type: "equals", property: "tasks", value: "x" }), props, []),
    ).toThrow(ValidationError);
  });

  it("compiles relation_contains to an EXISTS check over item_relations, binding the definition id and target id, never the raw side", () => {
    const props = properties([["tasks", { type: "relation", relationDefinitionId: "rel-1", relationSide: "b" }]]);
    const params: unknown[] = [];
    const targetId = "11111111-1111-4111-8111-111111111111";

    const sql = compileFilterNode(
      parseFilterNode({ type: "relation_contains", property: "tasks", value: targetId }),
      props,
      params,
    );

    expect(sql).toBe(
      "EXISTS (SELECT 1 FROM item_relations r WHERE r.relation_definition_id = $1 AND r.item_b = items.id AND r.item_a = $2::uuid)",
    );
    expect(params).toEqual(["rel-1", targetId]);
  });

  it("compiles relation_contains for the 'a' side, flipping which column holds items.id versus the target", () => {
    const props = properties([["tasks", { type: "relation", relationDefinitionId: "rel-1", relationSide: "a" }]]);
    const params: unknown[] = [];
    const targetId = "11111111-1111-4111-8111-111111111111";

    const sql = compileFilterNode(
      parseFilterNode({ type: "relation_contains", property: "tasks", value: targetId }),
      props,
      params,
    );

    expect(sql).toBe(
      "EXISTS (SELECT 1 FROM item_relations r WHERE r.relation_definition_id = $1 AND r.item_a = items.id AND r.item_b = $2::uuid)",
    );
    expect(params).toEqual(["rel-1", targetId]);
  });

  it("is_empty/is_not_empty compile against the jsonb form for multi_select but the text form for everything else", () => {
    const props = properties([
      ["tags", { type: "multi_select" }],
      ["title", { type: "text" }],
    ]);

    const multiParams: unknown[] = [];
    const multiSql = compileFilterNode(parseFilterNode({ type: "is_empty", property: "tags" }), props, multiParams);
    expect(multiSql).toBe(
      "(properties -> $1 IS NULL OR properties -> $1 = 'null'::jsonb OR properties -> $1 = '[]'::jsonb)",
    );
    expect(multiParams).toEqual(["tags"]);

    const scalarParams: unknown[] = [];
    const scalarSql = compileFilterNode(parseFilterNode({ type: "is_empty", property: "title" }), props, scalarParams);
    expect(scalarSql).toBe("(properties ->> $1 IS NULL OR properties ->> $1 = '')");
    expect(scalarParams).toEqual(["title"]);
  });

  it("'in' compiles to an overlap check for multi_select but plain membership for a scalar", () => {
    const props = properties([
      ["tags", { type: "multi_select" }],
      ["title", { type: "text" }],
    ]);

    const multiParams: unknown[] = [];
    const multiSql = compileFilterNode(
      parseFilterNode({ type: "in", property: "tags", value: ["a", "b"] }),
      props,
      multiParams,
    );
    expect(multiSql).toBe("properties -> $1 ?| $2::text[]");
    expect(multiParams).toEqual(["tags", ["a", "b"]]);

    const scalarParams: unknown[] = [];
    const scalarSql = compileFilterNode(
      parseFilterNode({ type: "in", property: "title", value: ["a", "b"] }),
      props,
      scalarParams,
    );
    expect(scalarSql).toBe("properties ->> $1 = ANY($2::text[])");
    expect(scalarParams).toEqual(["title", ["a", "b"]]);
  });

  it("compiles `in status [monitoring]` against the option key, independent of the option's display label", () => {
    const props = properties([["status", { type: "select" }]]);
    const params: unknown[] = [];
    const sql = compileFilterNode(
      parseFilterNode({ type: "in", property: "status", value: ["monitoring"] }),
      props,
      params,
    );

    expect(sql).toBe("properties ->> $1 = ANY($2::text[])");
    expect(params).toEqual(["status", ["monitoring"]]);
  });

  it("reads a rollup property from computed and every other property from properties", () => {
    const props = properties([
      ["total", { type: "rollup" }],
      ["title", { type: "text" }],
    ]);

    const rollupParams: unknown[] = [];
    const rollupSql = compileFilterNode(
      parseFilterNode({ type: "equals", property: "total", value: 5 }),
      props,
      rollupParams,
    );
    expect(rollupSql).toBe("computed ->> $1 = $2");
    expect(rollupParams).toEqual(["total", "5"]);

    const textSql = compileFilterNode(parseFilterNode({ type: "equals", property: "title", value: "x" }), props, []);
    expect(textSql).toBe("properties ->> $1 = $2");
  });
});

describe("relation_path_contains", () => {
  const value = "11111111-1111-4111-8111-111111111111";
  const node = parseFilterNode({ type: "relation_path_contains", path: ["project", "company"], value });
  const second: FilterProperty = { type: "relation", relationDefinitionId: "second-id", relationSide: "b" };
  const first: FilterProperty = {
    type: "relation",
    relationDefinitionId: "first-id",
    relationSide: "a",
    targetDatabaseId: "22222222-2222-4222-8222-222222222222",
    targetRelationProperties: properties([["company", second]]),
  };

  it.each(["a", "b"] as const)("binds every id and prunes the live intermediate for first side %s", (side) => {
    for (const secondSide of ["a", "b"] as const) {
      const params: unknown[] = ["existing"];
      const sql = compileFilterNode(
        node,
        properties([
          [
            "project",
            {
              ...first,
              relationSide: side,
              targetRelationProperties: properties([["company", { ...second, relationSide: secondSide }]]),
            },
          ],
        ]),
        params,
      );
      expect(params).toEqual(["existing", "first-id", first.targetDatabaseId, "second-id", value]);
      for (const id of params) expect(sql).not.toContain(String(id));
      expect(sql).not.toContain("project");
      expect(sql).not.toContain("company");
      expect(sql).toContain("CROSS JOIN LATERAL");
      expect(sql).toContain("intermediate.database_id = $3::uuid");
      expect(sql).toContain("intermediate.deleted_at IS NULL");
      expect(sql).toContain("OFFSET 0");
      expect(sql).toContain(`path_first.${side === "a" ? "item_a" : "item_b"} = items.id`);
      expect(sql).toContain(`intermediate.id = path_first.${side === "a" ? "item_b" : "item_a"}`);
      expect(sql).toContain(`path_second.${secondSide === "a" ? "item_a" : "item_b"} = path_intermediate.id`);
      expect(sql).toContain(`path_second.${secondSide === "a" ? "item_b" : "item_a"} = $5::uuid`);
      expect(sql).toContain("path_first.relation_definition_id = $2");
      expect(sql).toContain("path_second.relation_definition_id = $4");
    }
  });

  const invalidProperties: Array<[string, FilterProperties]> = [
    ["unknown first key", properties([])],
    ["scalar first key", properties([["project", { type: "text" }]])],
    ["missing first definition", properties([["project", { ...first, relationDefinitionId: undefined }]])],
    ["missing first side", properties([["project", { ...first, relationSide: undefined }]])],
    ["missing target database", properties([["project", { ...first, targetDatabaseId: undefined }]])],
    ["missing target metadata", properties([["project", { ...first, targetRelationProperties: undefined }]])],
    ["unknown second key", properties([["project", { ...first, targetRelationProperties: properties([]) }]])],
    ...(
      [
        ["scalar second key", { type: "text" }],
        ["missing second definition", { ...second, relationDefinitionId: undefined }],
        ["missing second side", { ...second, relationSide: undefined }],
      ] satisfies Array<[string, FilterProperty]>
    ).map(([name, property]): [string, FilterProperties] => [
      name,
      properties([["project", { ...first, targetRelationProperties: properties([["company", property]]) }]]),
    ]),
  ];
  it.each(invalidProperties)("rejects %s on field filter without adding parameters", (_name, props) => {
    const params: unknown[] = [];
    expect(() => compileFilterNode(node, props, params)).toThrow(ValidationError);
    expect(() => compileFilterNode(node, props, params)).toThrow(
      expect.objectContaining({ status: 400, details: { field: "filter" } }),
    );
    expect(params).toEqual([]);
  });

  it("keeps the condition lists and path-condition schema acceptance identical", () => {
    expect(FILTER_CONDITION_TYPES).toEqual(sharedTypes);
    const valid = { type: "relation_path_contains", path: ["project", "company"], value };
    const cases = [
      valid,
      { type: "not", node: valid },
      ...[
        { path: [] },
        { path: ["project"] },
        { path: ["project", "company", "more"] },
        { path: ["", "company"] },
        { path: ["project", ""] },
        { path: [1, "company"] },
        { path: "project.company" },
        { value: "invalid" },
        { value: null },
        { property: "project" },
      ].map((override) => ({ ...valid, ...override })),
    ];
    for (const [index, raw] of cases.entries()) {
      const data = dataSchema.safeParse(raw);
      const shared = sharedSchema.safeParse(raw);
      expect(data.success).toBe(index < 2);
      expect(data.success).toBe(shared.success);
      if (data.success && shared.success) expect(data.data).toEqual(shared.data);
      else
        expect(() => parseFilterNode(raw)).toThrow(
          expect.objectContaining({ status: 400, details: expect.objectContaining({ field: "filter" }) }),
        );
    }
  });
});

describe("relation emptiness conditions", () => {
  const databaseId = "22222222-2222-4222-8222-222222222222";
  const relation = (side: "a" | "b"): FilterProperty => ({
    type: "relation",
    relationDefinitionId: "def-1",
    relationSide: side,
    targetDatabaseId: databaseId,
  });

  it.each([
    ["relation_is_empty", "a", true],
    ["relation_is_empty", "b", true],
    ["relation_is_not_empty", "a", false],
    ["relation_is_not_empty", "b", false],
  ] as const)("compiles %s on side %s with bound ids and a live target", (type, side, negated) => {
    const params: unknown[] = ["existing"];
    const sql = compileFilterNode(
      parseFilterNode({ type, property: "projects" }),
      properties([["projects", relation(side)]]),
      params,
    );
    expect(params).toEqual(["existing", "def-1", databaseId]);
    expect(sql.startsWith("(NOT EXISTS")).toBe(negated);
    expect(sql.startsWith("EXISTS")).toBe(!negated);
    expect(sql).toContain("r.relation_definition_id = $2");
    expect(sql).toContain("live.database_id = $3::uuid");
    expect(sql).toContain("live.deleted_at IS NULL");
    expect(sql).toContain("OFFSET 0");
    expect(sql).toContain(`r.${side === "a" ? "item_a" : "item_b"} = items.id`);
    expect(sql).toContain(`live.id = r.${side === "a" ? "item_b" : "item_a"}`);
    expect(sql).not.toContain("def-1");
    expect(sql).not.toContain(databaseId);
  });

  it.each(["relation_is_empty", "relation_is_not_empty"] as const)("rejects %s on a non-relation property", (type) => {
    const params: unknown[] = [];
    expect(() =>
      compileFilterNode(
        parseFilterNode({ type, property: "title" }),
        properties([["title", { type: "text" }]]),
        params,
      ),
    ).toThrow(expect.objectContaining({ status: 400, details: { field: "title" } }));
    expect(params).toEqual([]);
  });

  it("rejects an unresolved relation definition or target database without adding parameters", () => {
    for (const broken of [
      { ...relation("a"), relationDefinitionId: undefined },
      { ...relation("a"), relationSide: undefined },
      { ...relation("a"), targetDatabaseId: undefined },
    ]) {
      const params: unknown[] = [];
      expect(() =>
        compileFilterNode(
          parseFilterNode({ type: "relation_is_empty", property: "projects" }),
          properties([["projects", broken]]),
          params,
        ),
      ).toThrow(expect.objectContaining({ status: 400, details: { field: "projects" } }));
      expect(params).toEqual([]);
    }
  });

  it("still rejects is_empty on a relation and names the relation conditions", () => {
    expect(() =>
      compileFilterNode(
        parseFilterNode({ type: "is_empty", property: "projects" }),
        properties([["projects", relation("a")]]),
        [],
      ),
    ).toThrow(/relation_is_empty\/relation_is_not_empty/);
  });

  it("accepts and rejects the same inputs as the shared schema", () => {
    expect(FILTER_CONDITION_TYPES).toEqual(sharedTypes);
    const cases: unknown[] = [
      { type: "relation_is_empty", property: "projects" },
      { type: "not", node: { type: "relation_is_not_empty", property: "projects" } },
      { type: "relation_is_empty" },
      { type: "relation_is_empty", property: "" },
      { type: "relation_is_empty", property: 1 },
      { type: "relation_is_not_empty", property: "projects", value: "x" },
      { type: "relation_is_not_empty", property: "projects", value: "11111111-1111-4111-8111-111111111111" },
    ];
    for (const raw of cases) {
      expect(dataSchema.safeParse(raw).success).toBe(sharedSchema.safeParse(raw).success);
    }
    expect(cases.map((raw) => dataSchema.safeParse(raw).success)).toEqual([
      true,
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});

describe("a closed sensitive database (issue #2000)", () => {
  const CLOSED = "33333333-3333-4333-8333-333333333333";
  const OPEN = "44444444-4444-4444-8444-444444444444";
  const value = "11111111-1111-4111-8111-111111111111";
  const FORBIDDEN = { status: 403, code: "forbidden" };
  const closed = new Set([CLOSED]);
  const relation = (targetDatabaseId: string | undefined): FilterProperty => ({
    type: "relation",
    relationDefinitionId: "definition-id",
    relationSide: "a",
    targetDatabaseId,
  });
  const rollup = (sourceDatabaseId: string | undefined): FilterProperty => ({
    type: "rollup",
    numericRollup: true,
    sourceDatabaseId,
  });
  const compile = (raw: unknown, props: FilterProperties, closedDatabaseIds?: ReadonlySet<string>) =>
    compileFilterNode(parseFilterNode(raw), props, [], undefined, closedDatabaseIds);

  it.each([
    { type: "relation_contains", property: "link", value },
    { type: "relation_not_contains", property: "link", value },
    { type: "relation_is_empty", property: "link" },
    { type: "relation_is_not_empty", property: "link" },
  ])("refuses $type on a relation into a closed database and compiles it into an open one", (condition) => {
    expect(() => compile(condition, properties([["link", relation(CLOSED)]]), closed)).toThrow(
      expect.objectContaining(FORBIDDEN),
    );
    expect(() => compile(condition, properties([["link", relation(OPEN)]]), closed)).not.toThrow();
  });

  it("compiles a relation into the database as before when no database is closed, and when the target is unresolved", () => {
    const condition = { type: "relation_contains", property: "link", value };
    const expected = compile(condition, properties([["link", relation(CLOSED)]]));
    expect(compile(condition, properties([["link", relation(CLOSED)]]), new Set())).toBe(expected);
    expect(() => compile(condition, properties([["link", relation(undefined)]]), closed)).not.toThrow();
  });

  it.each([
    { type: "equals", property: "total", value: 2 },
    { type: "gt", property: "total", value: 1 },
    { type: "is_empty", property: "total" },
  ])("refuses $type on a rollup that aggregates a closed database and compiles it over an open one", (condition) => {
    expect(() => compile(condition, properties([["total", rollup(CLOSED)]]), closed)).toThrow(
      expect.objectContaining(FORBIDDEN),
    );
    expect(() => compile(condition, properties([["total", rollup(OPEN)]]), closed)).not.toThrow();
    expect(() => compile(condition, properties([["total", rollup(CLOSED)]]))).not.toThrow();
    expect(() => compile(condition, properties([["total", rollup(undefined)]]), closed)).not.toThrow();
  });

  it("refuses a closed condition nested in and, or and not, naming the property and the database but no value", () => {
    const refused = { type: "relation_contains", property: "link", value };
    const props = properties([
      ["link", relation(CLOSED)],
      ["title", { type: "text" }],
    ]);
    for (const nested of [
      { type: "and", nodes: [{ type: "equals", property: "title", value: "x" }, refused] },
      { type: "or", nodes: [refused] },
      { type: "not", node: refused },
    ]) {
      expect(() => compile(nested, props, closed)).toThrow(expect.objectContaining(FORBIDDEN));
    }
    let thrown: unknown;
    try {
      compile(refused, props, closed);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(ForbiddenError);
    expect(thrown).toMatchObject({ message: expect.stringContaining(`'link'`) as unknown });
    expect(JSON.stringify(thrown, Object.getOwnPropertyNames(thrown))).not.toContain(value);
  });

  it("refuses a path whose first hop or second hop reaches a closed database, and compiles one over open databases", () => {
    const path = { type: "relation_path_contains", path: ["project", "company"], value };
    const pathProperties = (firstTarget: string, secondTarget: string) =>
      properties([
        [
          "project",
          {
            ...relation(firstTarget),
            targetRelationProperties: properties([["company", relation(secondTarget)]]),
          },
        ],
      ]);
    expect(() => compile(path, pathProperties(CLOSED, OPEN), closed)).toThrow(expect.objectContaining(FORBIDDEN));
    expect(() => compile(path, pathProperties(OPEN, CLOSED), closed)).toThrow(expect.objectContaining(FORBIDDEN));
    expect(() => compile(path, pathProperties(OPEN, OPEN), closed)).not.toThrow();
    expect(() => compile(path, pathProperties(CLOSED, CLOSED))).not.toThrow();
  });
});

describe("relation_in_project_subtree", () => {
  const projectsDatabase = "55555555-5555-4555-8555-555555555555";
  const root = "11111111-1111-4111-8111-111111111111";
  const treeRelation: FilterProperty = {
    type: "relation",
    relationDefinitionId: "tree-definition",
    relationSide: "a",
    targetDatabaseId: projectsDatabase,
  };
  const projectRelation = (side: "a" | "b", overrides: Partial<FilterProperty> = {}): FilterProperty => ({
    type: "relation",
    relationDefinitionId: "link-definition",
    relationSide: side,
    targetDatabaseId: projectsDatabase,
    targetIsProjects: true,
    targetRelationProperties: new Map([["subprojects", treeRelation]]),
    ...overrides,
  });
  const node = (property = "project") =>
    parseFilterNode({ type: "relation_in_project_subtree", property, value: root });
  const compile = (property: FilterProperty, params: unknown[] = [], hideSatellites = false) =>
    compileFilterNode(node(), properties([["project", property]]), params, undefined, undefined, hideSatellites);

  it.each([
    ["a", "item_a", "item_b"],
    ["b", "item_b", "item_a"],
  ] as const)(
    "compiles on side %s to one existence check of the subtree, binding the definitions and the root",
    (side, own, target) => {
      const params: unknown[] = ["existing"];
      const sql = compile(projectRelation(side), params);

      expect(params).toEqual(["existing", "link-definition", "tree-definition", root]);
      expect(sql.startsWith("EXISTS (SELECT 1 FROM item_relations r")).toBe(true);
      expect(sql).toContain("r.relation_definition_id = $2");
      expect(sql).toContain(`r.${own} = items.id`);
      expect(sql).toContain(`r.${target} = ANY(ARRAY(WITH RECURSIVE project_subtree`);
      expect(sql).toContain("edge.relation_definition_id = $3::uuid");
      expect(sql).toContain("SELECT $4::uuid, 1, ARRAY[$4::uuid]");
      expect(sql).not.toContain(root);
      expect(sql).not.toContain("tree-definition");
      expect(sql).not.toContain("link-definition");
    },
  );

  it("is bounded by ten levels and by the path, follows live children only, and restates the tenant on every table", () => {
    const sql = compile(projectRelation("b"));

    expect(sql).toContain("project_subtree.depth < 10");
    expect(sql).toContain("NOT child.id = ANY(project_subtree.path)");
    expect(sql).toContain("child.deleted_at IS NULL");
    expect(sql).toContain("r.tenant_id = app_tenant_default()");
    expect(sql).toContain("edge.tenant_id = app_tenant_default()");
    expect(sql).toContain("child.tenant_id = app_tenant_default()");
  });

  it("is uncorrelated: the recursive walk never names the item under test", () => {
    const sql = compile(projectRelation("a"));
    const walk = sql.slice(sql.indexOf("ARRAY(WITH RECURSIVE"));
    expect(walk).not.toContain("items.id");
    expect(walk).not.toContain("r.");
  });

  it("leaves out an edge to a satellite of a disabled app module for a reader, and no more", () => {
    const hidden = compile(projectRelation("a"), [], true);
    const open = compile(projectRelation("a"), [], false);

    expect(hidden).toContain("sat_target.tenant_id = app_tenant_default()");
    expect(hidden).toContain("sat_target.id = r.item_b");
    expect(open).not.toContain("sat_target");
  });

  it.each([
    ["a relation that does not point at Projects", projectRelation("a", { targetIsProjects: false })],
    ["a relation whose target is not known to be Projects", projectRelation("a", { targetIsProjects: undefined })],
    ["a relation without a definition", projectRelation("a", { relationDefinitionId: undefined })],
    ["a relation without a side", projectRelation("a", { relationSide: undefined })],
    ["a relation without a target database", projectRelation("a", { targetDatabaseId: undefined })],
    ["a target without the properties of its database", projectRelation("a", { targetRelationProperties: undefined })],
    [
      "a target database that has no subprojects relation",
      projectRelation("a", { targetRelationProperties: new Map() }),
    ],
    [
      "a subprojects property that is no relation",
      projectRelation("a", { targetRelationProperties: new Map([["subprojects", { type: "text" }]]) }),
    ],
    [
      "a subprojects relation without a definition",
      projectRelation("a", {
        targetRelationProperties: new Map([["subprojects", { ...treeRelation, relationDefinitionId: undefined }]]),
      }),
    ],
    [
      "a subprojects relation that is side B",
      projectRelation("a", {
        targetRelationProperties: new Map([["subprojects", { ...treeRelation, relationSide: "b" as const }]]),
      }),
    ],
    [
      "a subprojects relation to another database",
      projectRelation("a", {
        targetRelationProperties: new Map([
          ["subprojects", { ...treeRelation, targetDatabaseId: "66666666-6666-4666-8666-666666666666" }],
        ]),
      }),
    ],
  ])("refuses %s on the property, without adding a parameter", (_name, property) => {
    const params: unknown[] = [];
    expect(() => compile(property, params)).toThrow(
      expect.objectContaining({ status: 400, details: { field: "project" } }),
    );
    expect(params).toEqual([]);
  });

  it("refuses a property that is no relation, and one the database does not have", () => {
    expect(() => compile({ type: "text" })).toThrow(
      expect.objectContaining({ status: 400, details: { field: "project" } }),
    );
    expect(() => compileFilterNode(node("nothing"), properties([["project", projectRelation("a")]]), [])).toThrow(
      expect.objectContaining({ status: 400, details: { field: "nothing" } }),
    );
  });

  it("refuses a relation into a closed database and compiles it into an open one, as the other relation conditions", () => {
    const closed = new Set([projectsDatabase]);
    const compileWith = (closedDatabaseIds: ReadonlySet<string>) =>
      compileFilterNode(node(), properties([["project", projectRelation("a")]]), [], undefined, closedDatabaseIds);
    expect(() => compileWith(closed)).toThrow(expect.objectContaining({ status: 403, code: "forbidden" }));
    expect(() => compileWith(new Set())).not.toThrow();
  });

  it("accepts and rejects the same inputs as the shared schema", () => {
    const cases: unknown[] = [
      { type: "relation_in_project_subtree", property: "project", value: root },
      { type: "not", node: { type: "relation_in_project_subtree", property: "project", value: root } },
      { type: "relation_in_project_subtree", property: "project" },
      { type: "relation_in_project_subtree", property: "project", value: "not-a-uuid" },
      { type: "relation_in_project_subtree", property: "", value: root },
      { type: "relation_in_project_subtree", property: "project", value: root, extra: true },
      { type: "relation_in_project_subtree", path: ["project", "company"], value: root },
    ];
    for (const raw of cases) {
      expect(dataSchema.safeParse(raw).success).toBe(sharedSchema.safeParse(raw).success);
    }
    expect(cases.map((raw) => dataSchema.safeParse(raw).success)).toEqual([
      true,
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(FILTER_CONDITION_TYPES).toContain("relation_in_project_subtree");
    expect(sharedTypes).toContain("relation_in_project_subtree");
  });
});

describe("relation_path_in_project_subtree", () => {
  const projectsDatabase = "55555555-5555-4555-8555-555555555555";
  const intermediateDatabase = "22222222-2222-4222-8222-222222222222";
  const root = "11111111-1111-4111-8111-111111111111";
  const treeRelation: FilterProperty = {
    type: "relation",
    relationDefinitionId: "tree-definition",
    relationSide: "a",
    targetDatabaseId: projectsDatabase,
  };
  /** The second hop: a relation of the intermediate items to Projects, with the tree relation of Projects. */
  const toProjects = (side: "a" | "b", overrides: Partial<FilterProperty> = {}): FilterProperty => ({
    type: "relation",
    relationDefinitionId: "second-definition",
    relationSide: side,
    targetDatabaseId: projectsDatabase,
    targetIsProjects: true,
    targetRelationProperties: new Map([["subprojects", treeRelation]]),
    ...overrides,
  });
  /** The first hop: a relation of the item under test to the intermediate items. */
  const toIntermediate = (side: "a" | "b", second: FilterProperty, overrides: Partial<FilterProperty> = {}) =>
    properties([
      [
        "event",
        {
          type: "relation",
          relationDefinitionId: "first-definition",
          relationSide: side,
          targetDatabaseId: intermediateDatabase,
          targetRelationProperties: properties([["project", second]]),
          ...overrides,
        },
      ],
    ]);
  const node = parseFilterNode({ type: "relation_path_in_project_subtree", path: ["event", "project"], value: root });
  const compile = (
    props: FilterProperties,
    params: unknown[] = [],
    hideSatellites = false,
    closedDatabaseIds?: ReadonlySet<string>,
  ) => compileFilterNode(node, props, params, undefined, closedDatabaseIds, hideSatellites);

  it.each([
    ["a", "a"],
    ["a", "b"],
    ["b", "a"],
    ["b", "b"],
  ] as const)(
    "binds every id and compiles one existence check through the live intermediate for sides %s then %s",
    (firstSide, secondSide) => {
      const params: unknown[] = ["existing"];
      const sql = compile(toIntermediate(firstSide, toProjects(secondSide)), params);
      const own = (side: string) => (side === "a" ? "item_a" : "item_b");
      const target = (side: string) => (side === "a" ? "item_b" : "item_a");

      expect(params).toEqual([
        "existing",
        "first-definition",
        intermediateDatabase,
        "second-definition",
        "tree-definition",
        root,
      ]);
      expect(sql.startsWith("EXISTS (")).toBe(true);
      for (const id of params) expect(sql).not.toContain(String(id));
      // The relation keys are resolved to definitions: no key reaches the SQL or the parameters.
      expect(params).not.toContain("event");
      expect(params).not.toContain("project");
      expect(sql).toContain("CROSS JOIN LATERAL");
      expect(sql).toContain("intermediate.database_id = $3::uuid");
      expect(sql).toContain("intermediate.deleted_at IS NULL");
      expect(sql).toContain("OFFSET 0");
      expect(sql).toContain("path_first.relation_definition_id = $2");
      expect(sql).toContain(`path_first.${own(firstSide)} = items.id`);
      expect(sql).toContain(`intermediate.id = path_first.${target(firstSide)}`);
      expect(sql).toContain("path_second.relation_definition_id = $4");
      expect(sql).toContain(`path_second.${own(secondSide)} = path_intermediate.id`);
      expect(sql).toContain(`path_second.${target(secondSide)} = ANY(ARRAY(WITH RECURSIVE project_subtree`);
      expect(sql).toContain("edge.relation_definition_id = $5::uuid");
      expect(sql).toContain("SELECT $6::uuid, 1, ARRAY[$6::uuid]");
    },
  );

  it("ends the path in a subtree walk bounded by ten levels and the path, through live children only", () => {
    const sql = compile(toIntermediate("a", toProjects("a")));

    expect(sql).toContain("project_subtree.depth < 10");
    expect(sql).toContain("NOT child.id = ANY(project_subtree.path)");
    expect(sql).toContain("child.deleted_at IS NULL");
  });

  it("restates the tenant on every table it reads", () => {
    const sql = compile(toIntermediate("a", toProjects("a")));

    for (const alias of ["path_first", "intermediate", "path_second", "edge", "child"]) {
      expect(sql, alias).toContain(`${alias}.tenant_id = app_tenant_default()`);
    }
  });

  it("is uncorrelated in the walk: it never names the item under test, nor an alias of the path", () => {
    const sql = compile(toIntermediate("b", toProjects("b")));
    const walk = sql.slice(sql.indexOf("ARRAY(WITH RECURSIVE"));

    expect(walk).not.toContain("items.id");
    expect(walk).not.toContain("path_");
    expect(walk).not.toContain("intermediate");
  });

  it("leaves out a satellite of a disabled app module at the intermediate item and at the project for a reader, and no more", () => {
    const hidden = compile(toIntermediate("a", toProjects("a")), [], true);
    const open = compile(toIntermediate("a", toProjects("a")), [], false);

    // The project the second hop ends on, and the intermediate item the first hop reaches, are each checked.
    expect(hidden).toContain("path_end.tenant_id = app_tenant_default() AND path_end.id = path_second.item_b");
    expect(hidden).toContain("path_end.database_id");
    expect(hidden).toContain("AND NOT (");
    expect(hidden.match(/intermediate\.database_id/g)?.length).toBeGreaterThan(
      open.match(/intermediate\.database_id/g)?.length ?? 0,
    );
    expect(open).not.toContain("path_end");
    expect(open).not.toContain("AND NOT (");
  });

  it.each([
    ["a second hop that does not point at Projects", toProjects("a", { targetIsProjects: false })],
    ["a second hop whose target is not known to be Projects", toProjects("a", { targetIsProjects: undefined })],
    [
      "a second hop without the properties of the Projects database",
      toProjects("a", { targetRelationProperties: undefined }),
    ],
    ["a Projects database that has no subprojects relation", toProjects("a", { targetRelationProperties: new Map() })],
    [
      "a subprojects property that is no relation",
      toProjects("a", { targetRelationProperties: new Map([["subprojects", { type: "text" }]]) }),
    ],
    [
      "a subprojects relation without a definition",
      toProjects("a", {
        targetRelationProperties: new Map([["subprojects", { ...treeRelation, relationDefinitionId: undefined }]]),
      }),
    ],
    [
      "a subprojects relation that is side B",
      toProjects("a", {
        targetRelationProperties: new Map([["subprojects", { ...treeRelation, relationSide: "b" as const }]]),
      }),
    ],
    [
      "a subprojects relation to another database",
      toProjects("a", {
        targetRelationProperties: new Map([
          ["subprojects", { ...treeRelation, targetDatabaseId: "66666666-6666-4666-8666-666666666666" }],
        ]),
      }),
    ],
  ])("refuses %s on field filter, without adding a parameter", (_name, second) => {
    const params: unknown[] = [];
    expect(() => compile(toIntermediate("a", second), params)).toThrow(ValidationError);
    expect(() => compile(toIntermediate("a", second), params)).toThrow(
      expect.objectContaining({ status: 400, details: { field: "filter" } }),
    );
    expect(params).toEqual([]);
  });

  it.each([
    ["an unknown first key", properties([])],
    ["a scalar first key", properties([["event", { type: "text" }]])],
    ["a first hop without a definition", toIntermediate("a", toProjects("a"), { relationDefinitionId: undefined })],
    ["a first hop without a side", toIntermediate("a", toProjects("a"), { relationSide: undefined })],
    ["a first hop without a target database", toIntermediate("a", toProjects("a"), { targetDatabaseId: undefined })],
    [
      "a first hop without the target's properties",
      toIntermediate("a", toProjects("a"), { targetRelationProperties: undefined }),
    ],
    ["an unknown second key", toIntermediate("a", toProjects("a"), { targetRelationProperties: properties([]) })],
    ["a scalar second key", toIntermediate("a", { type: "text" })],
    ["a second hop without a definition", toIntermediate("a", toProjects("a", { relationDefinitionId: undefined }))],
    ["a second hop without a side", toIntermediate("a", toProjects("a", { relationSide: undefined }))],
  ] satisfies Array<[string, FilterProperties]>)(
    "refuses %s on field filter, without adding a parameter",
    (_name, props) => {
      const params: unknown[] = [];
      expect(() => compile(props, params)).toThrow(
        expect.objectContaining({ status: 400, details: { field: "filter" } }),
      );
      expect(params).toEqual([]);
    },
  );

  it("refuses a path whose first or second hop reaches a closed database, and compiles one over open databases", () => {
    const CLOSED = "99999999-9999-4999-8999-999999999999";
    const closed = new Set([CLOSED]);
    const forbidden = { status: 403, code: "forbidden" };

    expect(() =>
      compile(toIntermediate("a", toProjects("a"), { targetDatabaseId: CLOSED }), [], false, closed),
    ).toThrow(expect.objectContaining(forbidden));
    expect(() =>
      compile(toIntermediate("a", toProjects("a", { targetDatabaseId: CLOSED })), [], false, closed),
    ).toThrow(expect.objectContaining(forbidden));
    expect(() => compile(toIntermediate("a", toProjects("a")), [], false, closed)).not.toThrow();
    expect(() =>
      compile(toIntermediate("a", toProjects("a"), { targetDatabaseId: CLOSED }), [], false, new Set()),
    ).not.toThrow();
  });

  it("accepts and rejects the same inputs as the shared schema, naming filter for a malformed one", () => {
    const valid = { type: "relation_path_in_project_subtree", path: ["event", "project"], value: root };
    const cases: unknown[] = [
      valid,
      { type: "not", node: valid },
      { ...valid, path: [] },
      { ...valid, path: ["event"] },
      { ...valid, path: ["event", "project", "company"] },
      { ...valid, path: ["", "project"] },
      { ...valid, path: [1, "project"] },
      { ...valid, path: "event.project" },
      { ...valid, value: "not-a-uuid" },
      { ...valid, value: null },
      { ...valid, property: "project" },
      { ...valid, extra: true },
    ];
    for (const [index, raw] of cases.entries()) {
      const data = dataSchema.safeParse(raw);
      expect(data.success, JSON.stringify(raw)).toBe(sharedSchema.safeParse(raw).success);
      expect(data.success, JSON.stringify(raw)).toBe(index < 2);
      if (!data.success) {
        expect(() => parseFilterNode(raw)).toThrow(
          expect.objectContaining({ status: 400, details: expect.objectContaining({ field: "filter" }) }),
        );
      }
    }
    expect(FILTER_CONDITION_TYPES).toContain("relation_path_in_project_subtree");
    expect(sharedTypes).toContain("relation_path_in_project_subtree");
  });
});
