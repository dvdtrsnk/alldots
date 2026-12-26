import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { GENERIC_OPERATION_BINDINGS } from "../bindings.js";
import { operationInputJsonSchema } from "../jsonSchema.js";
import { validationIssueField } from "../validationIssueField.js";
import { GENERIC_OPERATION_NAMES } from "../operationNames.js";

const objectSchema = z.record(z.string(), z.unknown());
it("advertises a nonempty strict database patch", () => {
  const root = operationInputJsonSchema("database.patch");
  const patch = objectSchema.parse(objectSchema.parse(root.properties).patch);
  expect(patch).toMatchObject({ type: "object", minProperties: 1, additionalProperties: false });
});
it("advertises overviewHidden as an optional boolean of the database patch (issue #2002)", () => {
  const root = operationInputJsonSchema("database.patch");
  const patch = objectSchema.parse(objectSchema.parse(root.properties).patch);
  expect(objectSchema.parse(patch.properties).overviewHidden).toEqual({ type: "boolean" });
  expect(z.array(z.string()).optional().parse(patch.required) ?? []).not.toContain("overviewHidden");
});
const value = "11111111-1111-4111-8111-111111111111";
const PATH_CONDITION_TYPES = ["relation_path_contains", "relation_path_in_project_subtree"] as const;
const PATH_CONDITION_CASES = PATH_CONDITION_TYPES.flatMap((type) =>
  (["database.query", "view.query"] as const).map((operation) => ({ type, operation })),
);

describe.each(PATH_CONDITION_CASES)("$operation generated $type input", ({ type, operation }) => {
  const validLeaf = { type, path: ["project", "company"], value };
  const invalidLeaves = [
    { name: "missing path and value", leaf: { type: validLeaf.type } },
    { name: "missing path", leaf: { type: validLeaf.type, value } },
    { name: "missing value", leaf: { type: validLeaf.type, path: validLeaf.path } },
    { name: "empty path", leaf: { ...validLeaf, path: [] } },
    { name: "short path", leaf: { ...validLeaf, path: ["project"] } },
    { name: "long path", leaf: { ...validLeaf, path: ["project", "company", "extra"] } },
    { name: "non-array path", leaf: { ...validLeaf, path: "project.company" } },
    { name: "empty first key", leaf: { ...validLeaf, path: ["", "company"] } },
    { name: "empty second key", leaf: { ...validLeaf, path: ["project", ""] } },
    { name: "non-string first key", leaf: { ...validLeaf, path: [0, "company"] } },
    { name: "non-string second key", leaf: { ...validLeaf, path: ["project", null] } },
    { name: "invalid UUID", leaf: { ...validLeaf, value: "not-a-uuid" } },
    { name: "non-string UUID", leaf: { ...validLeaf, value: 123 } },
    { name: "extra field", leaf: { ...validLeaf, extra: true } },
  ];
  const root = operationInputJsonSchema(operation);
  const binding = GENERIC_OPERATION_BINDINGS[operation];
  const identity = operation === "database.query" ? { databaseId: value } : { viewId: value };

  function resolve(input: unknown): Record<string, unknown> {
    const schema = objectSchema.parse(input);
    if (typeof schema.$ref !== "string") return schema;
    expect(schema.$ref).toMatch(/^#\//);
    let target: unknown = root;
    for (const key of schema.$ref.slice(2).split("/")) {
      target = objectSchema.parse(target)[key.replaceAll("~1", "/").replaceAll("~0", "~")];
    }
    return resolve(target);
  }

  function branch(input: unknown, type: string): Record<string, unknown> {
    const found = findBranch(input, type);
    if (found === undefined) throw new Error(`Missing generated filter branch: ${type}`);
    return found;
  }

  function findBranch(input: unknown, type: string): Record<string, unknown> | undefined {
    const schema = resolve(input);
    if (schema.properties !== undefined) {
      const properties = objectSchema.parse(schema.properties);
      if (properties.type !== undefined && resolve(properties.type).const === type) return schema;
    }
    for (const member of z.array(z.unknown()).parse(schema.anyOf ?? [])) {
      const found = findBranch(member, type);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  for (const groups of [[], ["and"], ["or"], ["not", "and", "or"]]) {
    describe(groups.join("/") || "leaf", () => {
      let filterSchema: unknown = objectSchema.parse(root.properties).filter;
      for (const type of groups) {
        const properties = objectSchema.parse(branch(filterSchema, type).properties);
        filterSchema = type === "not" ? properties.node : resolve(properties.nodes).items;
      }
      function wrap(leaf: unknown): unknown {
        let filter = leaf;
        for (const type of [...groups].reverse()) {
          filter = type === "not" ? { type, node: filter } : { type, nodes: [filter] };
        }
        return filter;
      }
      const leaf = branch(filterSchema, type);
      const properties = objectSchema.parse(leaf.properties);

      it("advertises a strict object requiring type, path and value", () => {
        expect(leaf.type).toBe("object");
        expect(leaf.required).toEqual(["type", "path", "value"]);
        expect(leaf.additionalProperties).toBe(false);
        expect(Object.keys(properties).sort()).toEqual(["path", "type", "value"]);
      });

      it("advertises exactly two nonempty string keys", () => {
        const path = resolve(properties.path);
        expect(path).toMatchObject({ type: "array", minItems: 2, maxItems: 2 });
        const keys = z.array(z.unknown()).parse(path.prefixItems).map(resolve);
        expect(keys).toEqual([
          { type: "string", minLength: 1 },
          { type: "string", minLength: 1 },
        ]);
      });

      it("advertises a UUID string with its validation pattern", () => {
        const uuid = resolve(properties.value);
        expect(uuid).toMatchObject({ type: "string", format: "uuid" });
        const pattern = new RegExp(z.string().parse(uuid.pattern));
        expect(pattern.test(value)).toBe(true);
        expect(pattern.test("not-a-uuid")).toBe(false);
        expect(pattern.test("11111111-1111-1111-1111-111111111111")).toBe(false);
      });

      it("accepts the advertised valid input through the real operation binding", () => {
        expect(binding.input.safeParse({ ...identity, filter: wrap(validLeaf) }).success).toBe(true);
      });

      it.each(invalidLeaves)("rejects $name on filter at the operation binding", ({ leaf }) => {
        const parsed = binding.input.safeParse({ ...identity, filter: wrap(leaf) });
        expect(parsed.success).toBe(false);
        if (parsed.success) throw new Error("Expected malformed relation path to fail");
        expect(validationIssueField(parsed.error.issues)).toBe("filter");
      });
    });
  }
});

// Hashes recorded from the shared generator. Re-record an operation's hash whenever its input schema changes, additive
// changes included.
const defaultHashes: Record<string, string> = {
  "database.list": "630c495e682d0545e7a780bc9b220ca45b18532d028f75c6c53b2e466c900c17",
  "database.get": "3bca8fcd1fd5ab15af7d23715e4203382f8f6c7ce6b639fb5eebab5d59d90660",
  "database.create": "07bdf5abcea3611b8cc33d85393052213f9bb6b4605581ba20c518cd0701a940",
  "database.patch": "988c8edbae375ea681c2ba790bbc91cde6ae7cfa941d109f7ca5af232632b650",
  "database.archive": "3bca8fcd1fd5ab15af7d23715e4203382f8f6c7ce6b639fb5eebab5d59d90660",
  "database.restore": "3bca8fcd1fd5ab15af7d23715e4203382f8f6c7ce6b639fb5eebab5d59d90660",
  "property.list": "3bca8fcd1fd5ab15af7d23715e4203382f8f6c7ce6b639fb5eebab5d59d90660",
  "property.get": "7b65d87b5a5e9560f5b3a352d02a77d28be9154139983181b0e30cf0bb0f33c2",
  "property.getByKey": "893183b79e5887dcc2fe6eb9651476355a72c4b327e25fc65102d62622083a3f",
  "property.create": "f0e4fab4e5f513e414657e6d4d6fd202a8b0494b2a9adcb56480cd1fb23f9753",
  "property.patch": "34bdb4d194a5c7bf9e07445ae2bc200c940c331fd9f4ce5d404a7fdb4485511c",
  "property.delete": "7b65d87b5a5e9560f5b3a352d02a77d28be9154139983181b0e30cf0bb0f33c2",
  "property.option.add": "9ff6aa23a33b2fd21895b45c77aab6be6fbc1bc5db0448fa000255c2585618a7",
  "property.option.update": "3ad4306a9376574784120ecbc9a218a849605a6163a07813a53a21472bdda1c2",
  "property.option.remove": "a5fb797ddf8ddc8693af7c12be3c8a5e21a719edecb7077849c14774c460a994",
  "view.list": "630c495e682d0545e7a780bc9b220ca45b18532d028f75c6c53b2e466c900c17",
  "view.get": "223c2f3e249ffafdafdbcf3459986dd6028c7b12cc5a829ed1a9adee0fc77a0a",
  "view.create": "36aa0264276a030726acb27884011fce5794ef008bd8631b0ea98c1a10a39905",
  "view.patch": "05d1d585e3f374f01df68d7655042264277595efab379ef49b7d296080dd62b9",
  "view.delete": "223c2f3e249ffafdafdbcf3459986dd6028c7b12cc5a829ed1a9adee0fc77a0a",
  "view.query": "a6ff0868f845adc7d46c28304f060f0072e2c8f17688c44a80d71c437098ecf4",
  "viewItem.add": "9f727266494e74337329132cccb07f599b19262c1f6256476d009617ef29f7e4",
  "viewItem.remove": "a8a5c7f6c2b39b0b323103486d6ea32f4242a549061e203525ef784ecf8baf85",
  "viewItem.reorder": "26cba752c82a5a843530d17720c5149188a90812c601c7e5a8ce11e00f1fe750",
  "item.get": "ea79e640b9d52fa8cf6bb1743417a3cc43bec89d3d145b6a8f810b6f74c3ef8f",
  "item.create": "3b5709109c1acd27b34270c66868e0d5756293113d9969430c3ec656d2928f5a",
  "item.patch": "de8654df00fb2a71c7e6af5a91dd86627f10016f9012b598ab1cbd21d9cb49cd",
  "item.delete": "d6c9e966fecd84b2add61a085f59ddf1d655d12d61ad36eff683abb96accb1fb",
  "item.restore": "d6c9e966fecd84b2add61a085f59ddf1d655d12d61ad36eff683abb96accb1fb",
  "database.query": "31dae412cc0f1f2899c8ac729c7232e195e2e1871b2f6b27a34b68b7ea68a1c2",
  "relation.put": "d9c7f6a16947c530e7fedab1cc22b81f5b6eb9338451d6853bd6bf5a197ecfc4",
  "relation.set": "385d493a5cd232be1f0674eb1907d83fe2bb6d77978f6b9f0e140963df7371d1",
  "relation.delete": "e6400be906c5afb1a186ebd5cf51b74fea844017c9d98308a70c1f97506a73aa",
  "relation.list": "5d7b253f36e0c095ac8989134058724e61e9ad85b4379946e3abdb9b40d1188b",
  "page.restoreVersion": "8f4d0d081a4199f72ac2e85fda15d9aaef51dc2db3973929793dcded071473e2",
  "link.unlink": "fea9b8c02ad5d53090ec11bcab522ac5fbe5d990dc04790ef343ada683da248c",
  "link.relink": "fea9b8c02ad5d53090ec11bcab522ac5fbe5d990dc04790ef343ada683da248c",
  "page.get": "f6b7a7f43962cc441e6522563dac68deb4d6f9b26c14c4a75c068dd0628edcfa",
  "page.ensure": "d6c9e966fecd84b2add61a085f59ddf1d655d12d61ad36eff683abb96accb1fb",
  "page.createSubpage": "85f4f8429f1ab1fe80dbb3d4778121edd3364846e22f58ba0de3f89705dc66cd",
  "page.insert": "d284651aff522abffd1f21dabefe7ff196fca8e5c028ef37316f3c5d51ea0ac8",
  "page.replace": "f9ebb337c6fffa32c997dbe897847a45c251a851a7ae41d3916c739dd65a9b93",
  "page.changes": "f0ff5e6ad26a100a3ab35d676dcf5541d2a7906700cd94b225623e8f7865a384",
  "item.count": "3f801a28913aa50979a8c40041fd5f8c6af2de182492184c7c4af5b5aa91fa52",
  "page.duplicate": "b3911e4713b15368a861d937191df8f16083914fbfb6da458dfd761c701c62cf",
  "page.rename": "2ab421894c86ae85089eacdf4f3eac2c75e3fbb403f7600e1496a4cf7143fb9e",
  "database.facets": "e31ed47969fb5d1b16e14ee3423e7d9c1a5e5d4fa8a75ce2ebdba6bf53769a5e",
  "page.ensureJournalPeriod": "832c35c2d97c0677e49f6587e557825083481936b880a30f73d84b81ab40d3a9",
  "page.mergeJournalDuplicates": "a34df63d5931b36d578a6e20e17f36818f9853db2266f9e253b0dc73932ae387",
  search: "03349455db3b934f325d57653966fe9e6a03ffedfe7982c6388238cd7cbe4622",
  "relation.related": "9d84388f7bc43ee6800be2259074bc530ffc0781555c46c744f2ffa252d9556c",
  "page.convertToBlock": "460090728b8b2d2a93b3501fb6fa0e8d285d2e099d92314d53d701ad609eb924",
};

it("preserves every default operation schema byte for MCP callers", () => {
  expect(Object.keys(defaultHashes).sort()).toEqual([...GENERIC_OPERATION_NAMES].sort());
  for (const operation of GENERIC_OPERATION_NAMES) {
    const hash = createHash("sha256")
      .update(JSON.stringify(operationInputJsonSchema(operation)))
      .digest("hex");
    expect(hash, operation).toBe(defaultHashes[operation]);
  }
});

/** Expects `root` to keep its definitions under `properties.<holder>` only, small, with every reference local and resolvable. */
function expectFiniteLocalReferenceGraph(root: Record<string, unknown>, holder: "filter" | "items"): void {
  const properties = objectSchema.parse(root.properties);
  const definitions = objectSchema.parse(objectSchema.parse(properties[holder]).$defs);
  expect(root.$defs).toBeUndefined();
  expect(Object.keys(definitions).length).toBeGreaterThan(0);
  expect(root.additionalProperties).toBe(false);
  expect(Buffer.byteLength(JSON.stringify(root))).toBeLessThan(20_000);
  const pending: unknown[] = [root];
  let references = 0;
  let nodes = 0;
  while (pending.length) {
    const value = pending.pop();
    if (typeof value !== "object" || value === null) continue;
    expect(++nodes).toBeLessThan(10_000);
    for (const [key, child] of Object.entries(value)) {
      if (key === "$ref") {
        const ref = z.string().parse(child);
        expect(ref.startsWith(`#/properties/${holder}/$defs/`)).toBe(true);
        expect(ref.slice(`#/properties/${holder}/$defs/`.length)).toMatch(/^(?:[^/~]|~[01])+$/);
        let target: unknown = root;
        for (const part of ref.slice(2).split("/"))
          target = objectSchema.parse(target)[part.replaceAll("~1", "/").replaceAll("~0", "~")];
        expect(objectSchema.safeParse(target).success).toBe(true);
        references += 1;
      } else if (typeof child === "object" && child !== null) pending.push(child);
    }
  }
  expect(references).toBeGreaterThan(0);
}

describe.each(["database.query", "view.query"] as const)("%s compact schema references", (operation) => {
  it("retains a finite, entirely local reference graph under the existing filter", () => {
    expectFiniteLocalReferenceGraph(operationInputJsonSchema(operation, "agent-query-compact"), "filter");
  });
});

it("does not allow compact mode for a non-query operation", () => {
  expect(() => operationInputJsonSchema("database.patch", "agent-query-compact")).toThrow();
  expect(() => operationInputJsonSchema("item.count", "agent-query-compact")).toThrow();
  expect(() => operationInputJsonSchema("database.facets", "agent-query-compact")).toThrow();
  expect(() => operationInputJsonSchema("search", "agent-query-compact")).toThrow();
});

describe("search generated input", () => {
  const root = operationInputJsonSchema("search");
  const properties = objectSchema.parse(root.properties);

  it("requires only the query and advertises the scope and limit defaults to MCP callers", () => {
    expect(root.required).toEqual(["q"]);
    expect(root.additionalProperties).toBe(false);
    expect(objectSchema.parse(properties.perGroupLimit)).toMatchObject({ default: 4, minimum: 1, maximum: 50 });
    expect(objectSchema.parse(properties.q)).toMatchObject({ minLength: 1, maxLength: 200 });
    expect(objectSchema.parse(properties.scope).default).toEqual([
      "task",
      "event",
      "project",
      "contact",
      "journal",
      "file",
      "mail",
      "chat",
    ]);
  });
});

describe("item.count generated input", () => {
  const root = operationInputJsonSchema("item.count");
  const items = objectSchema.parse(objectSchema.parse(root.properties).items);

  function resolve(input: unknown): Record<string, unknown> {
    const schema = objectSchema.parse(input);
    if (typeof schema.$ref !== "string") return schema;
    let target: unknown = root;
    for (const key of schema.$ref.slice(2).split("/")) {
      target = objectSchema.parse(target)[key.replaceAll("~1", "/").replaceAll("~0", "~")];
    }
    return resolve(target);
  }

  it("keeps a finite, entirely local reference graph under the entry list", () => {
    expectFiniteLocalReferenceGraph(root, "items");
  });

  it("advertises one to twenty strict entries that require only the database", () => {
    expect(root.required).toEqual(["items"]);
    expect(items).toMatchObject({ type: "array", minItems: 1, maxItems: 20 });
    const entry = resolve(items.items);
    expect(entry).toMatchObject({ type: "object", required: ["databaseId"], additionalProperties: false });
    const properties = objectSchema.parse(entry.properties);
    expect(Object.keys(properties).sort()).toEqual(["collection", "databaseId", "filter", "groupBy", "q"]);
    expect(resolve(properties.groupBy)).toEqual({ type: "string", minLength: 1 });
    expect(resolve(properties.q)).toEqual({ type: "string", minLength: 1, maxLength: 200 });
    expect(resolve(properties.collection)).toEqual({ type: "boolean" });
  });

  it("advertises the entry filter with its and, or and not groups", () => {
    const filter = resolve(objectSchema.parse(resolve(items.items).properties).filter);
    const groups = z
      .array(z.unknown())
      .parse(filter.anyOf)
      .map(resolve)
      .flatMap((member) => {
        const type = member.properties === undefined ? undefined : objectSchema.parse(member.properties).type;
        return type === undefined ? [] : [resolve(type).const];
      });
    expect(groups).toEqual(["and", "or", "not"]);
  });
});

describe("database.facets generated input", () => {
  const root = operationInputJsonSchema("database.facets");
  const properties = objectSchema.parse(root.properties);

  function resolve(input: unknown): Record<string, unknown> {
    const schema = objectSchema.parse(input);
    if (typeof schema.$ref !== "string") return schema;
    let target: unknown = root;
    for (const key of schema.$ref.slice(2).split("/")) {
      target = objectSchema.parse(target)[key.replaceAll("~1", "/").replaceAll("~0", "~")];
    }
    return resolve(target);
  }

  /** The `type` constants of the `and`, `or` and `not` groups a filter schema offers, in order. */
  function groupTypes(filter: Record<string, unknown>): unknown[] {
    return z
      .array(z.unknown())
      .parse(filter.anyOf)
      .map(resolve)
      .flatMap((member) => {
        const type = member.properties === undefined ? undefined : objectSchema.parse(member.properties).type;
        return type === undefined ? [] : [resolve(type).const];
      });
  }

  it("keeps a finite, entirely local reference graph under the filter", () => {
    expectFiniteLocalReferenceGraph(root, "filter");
  });

  it("requires the database and the facets, and offers the filter and the extra open filter", () => {
    expect(root.required).toEqual(["databaseId", "facets"]);
    expect(Object.keys(properties).sort()).toEqual(["databaseId", "extra", "facets", "filter"]);
  });

  it("advertises one to twenty facets, each a property key or a path of exactly two keys", () => {
    const facets = resolve(properties.facets);
    expect(facets).toMatchObject({ type: "array", minItems: 1, maxItems: 20 });
    const [key, path] = z.array(z.unknown()).parse(resolve(facets.items).anyOf).map(resolve);
    expect(key).toEqual({ type: "string", minLength: 1 });
    expect(path).toMatchObject({ type: "object", required: ["path"], additionalProperties: false });
    const keys = resolve(objectSchema.parse(path?.properties).path);
    expect(keys).toMatchObject({ type: "array", minItems: 2, maxItems: 2 });
    expect(z.array(z.unknown()).parse(keys.prefixItems).map(resolve)).toEqual([
      { type: "string", minLength: 1 },
      { type: "string", minLength: 1 },
    ]);
  });

  it("advertises the same filter tree for the filter and for the open filter of a strict extra", () => {
    const extra = resolve(properties.extra);
    expect(extra).toMatchObject({ type: "object", required: ["open"], additionalProperties: false });
    // Both name one shared definition, so neither carries a copy of the tree.
    const openReference = z.string().parse(objectSchema.parse(objectSchema.parse(extra.properties).open).$ref);
    expect(openReference).toBe(objectSchema.parse(properties.filter).$ref);
    expect(groupTypes(resolve(properties.filter))).toEqual(["and", "or", "not"]);
  });
});
