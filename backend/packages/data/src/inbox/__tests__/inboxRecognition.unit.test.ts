import { describe, expect, it } from "vitest";
import {
  filterRecognitionCandidates,
  validRecognitionTypes,
  clarificationTypes,
  recognitionClarificationReason,
  withoutClosedTargetTypes,
  capReason,
  RECOGNITION_CONFIDENCE_THRESHOLD,
  type RecognitionType,
} from "../inboxRecognition.js";
const catalog: RecognitionType[] = [
  { id: "task", label: "Task", emoji: "", processingMethod: "database", targetDatabaseKey: "tasks" },
  { id: "thought", label: "Thought", emoji: "", processingMethod: "pageContent", targetDatabaseKey: null },
];
describe("Inbox recognition", () => {
  it("filters invalid candidates and sorts valid candidates by confidence", () => {
    expect(
      filterRecognitionCandidates(
        [
          { typeId: "unknown", confidence: 1 },
          { targetDatabaseKey: "unknown", confidence: 1 },
          { typeId: "task", confidence: 0.5 },
          { targetDatabaseKey: "mcpServers", confidence: 0.9 },
          { typeId: "thought", confidence: 2 },
        ],
        catalog,
      ),
    ).toEqual([
      { targetDatabaseKey: "mcpServers", confidence: 0.9 },
      { typeId: "task", confidence: 0.5 },
    ]);
    expect(filterRecognitionCandidates(null, catalog)).toEqual([]);
  });
  it("excludes invalid processing configurations", () => {
    expect(validRecognitionTypes([...catalog, { ...catalog[0]!, id: "bad", targetDatabaseKey: "journal" }])).toEqual(
      catalog,
    );
  });
  it("keeps a type that targets mcpServers and offers it, while a journal type stays excluded", () => {
    const mcp: RecognitionType = { ...catalog[0]!, id: "mcp", targetDatabaseKey: "mcpServers" };
    const journal: RecognitionType = { ...catalog[0]!, id: "journal", targetDatabaseKey: "journal" };
    const types = [...catalog, mcp, journal];
    expect(validRecognitionTypes(types).map((type) => type.id)).toEqual(["task", "thought", "mcp"]);
    expect(filterRecognitionCandidates([{ typeId: "mcp", confidence: 0.9 }], types)).toEqual([
      { typeId: "mcp", confidence: 0.9 },
    ]);
    expect(filterRecognitionCandidates([{ typeId: "journal", confidence: 0.9 }], types)).toEqual([]);
    expect(clarificationTypes([{ typeId: "mcp", confidence: 0.9 }], types)[0]).toEqual({
      typeId: "mcp",
      label: "Task",
      targetDatabaseKey: "mcpServers",
    });
  });
  it("keeps a type that targets recipes, accepts recipes as a direct target and offers the type (issue gh-1974)", () => {
    const recipe: RecognitionType = { ...catalog[0]!, id: "recipe", targetDatabaseKey: "recipes" };
    const types = [...catalog, recipe];
    expect(validRecognitionTypes(types).map((type) => type.id)).toEqual(["task", "thought", "recipe"]);
    expect(
      filterRecognitionCandidates(
        [
          { typeId: "recipe", confidence: 0.8 },
          { targetDatabaseKey: "recipes", confidence: 0.9 },
        ],
        types,
      ),
    ).toEqual([
      { targetDatabaseKey: "recipes", confidence: 0.9 },
      { typeId: "recipe", confidence: 0.8 },
    ]);
    expect(clarificationTypes([{ typeId: "recipe", confidence: 0.8 }], types)[0]).toEqual({
      typeId: "recipe",
      label: "Task",
      targetDatabaseKey: "recipes",
    });
  });
  it("pads distinct type candidates without including direct targets", () => {
    expect(
      clarificationTypes(
        [
          { typeId: "task", confidence: 0.5 },
          { typeId: "task", confidence: 0.4 },
          { targetDatabaseKey: "tasks", confidence: 0.3 },
        ],
        catalog,
      ),
    ).toEqual(
      catalog.map((type) => ({ typeId: type.id, label: type.label, targetDatabaseKey: type.targetDatabaseKey })),
    );
  });
  it.each([0, 1])("offers only the %s available types", (count) => {
    expect(clarificationTypes([], catalog.slice(0, count))).toHaveLength(count);
  });
  it("caps the ranked choices at four", () => {
    const types = Array.from({ length: 5 }, (_, i) => ({ ...catalog[0]!, id: String(i) }));
    expect(
      clarificationTypes(
        types.map((type) => ({ typeId: type.id, confidence: 0.5 })),
        types,
      ),
    ).toHaveLength(4);
  });
  describe("a type whose target database belongs to a disabled app module", () => {
    // The Recipe type comes first, so a padded choice would reach it before any other type.
    const recipe: RecognitionType = { ...catalog[0]!, id: "recipe", label: "Recipe", targetDatabaseKey: "recipes" };
    const types = [recipe, ...catalog];
    it.each([
      ["a closed target is dropped", ["recipes"], ["task", "thought"]],
      ["an open target is kept", ["mcpServers"], ["recipe", "task", "thought"]],
      ["a type with no target is kept while every target is closed", ["recipes", "tasks"], ["thought"]],
      ["nothing is dropped while no target is closed", [], ["recipe", "task", "thought"]],
    ])("%s", (_name, closed, kept) => {
      expect(withoutClosedTargetTypes(types, new Set(closed)).map((type) => type.id)).toEqual(kept);
    });
    it("is neither a ranked nor a padded choice of a clarification once it is dropped", () => {
      const offered = withoutClosedTargetTypes(types, new Set(["recipes"]));
      expect(
        clarificationTypes([{ typeId: "recipe", confidence: 0.9 }], offered).map((choice) => choice.typeId),
      ).toEqual(["task", "thought"]);
      expect(clarificationTypes([], offered).map((choice) => choice.typeId)).toEqual(["task", "thought"]);
      expect(clarificationTypes([], types).map((choice) => choice.typeId)).toEqual(["recipe", "task"]);
    });
    it("is no candidate the model may pick once it is dropped", () => {
      const offered = withoutClosedTargetTypes(types, new Set(["recipes"]));
      expect(filterRecognitionCandidates([{ typeId: "recipe", confidence: 0.9 }], offered)).toEqual([]);
      expect(filterRecognitionCandidates([{ typeId: "recipe", confidence: 0.9 }], types)).toEqual([
        { typeId: "recipe", confidence: 0.9 },
      ]);
    });
  });
  it("uses localized shortage and fallback reasons", async () => {
    expect(await recognitionClarificationReason("en", 0)).toContain("Fewer than two");
    expect(await recognitionClarificationReason("cs", 1)).not.toContain("Fewer than two");
    expect(await recognitionClarificationReason("en", 2, "  Model reason  ")).toBe("Model reason");
    expect(await recognitionClarificationReason("en", 2)).toBe("Choose an item type.");
    expect(RECOGNITION_CONFIDENCE_THRESHOLD).toBe(0.7);
  });
  it("cuts a clarification reason by code point, so an emoji at the 500th position stays whole", async () => {
    const capped = await recognitionClarificationReason("en", 2, `${"x".repeat(499)}\u{1F600}\u{1F600}`);
    expect(capped).toBe(`${"x".repeat(499)}\u{1F600}`);
  });
  it("trims a reason and cuts it at 500 code points", () => {
    expect(capReason("  Model reason  ")).toBe("Model reason");
    expect(capReason(`${"x".repeat(499)}\u{1F600}\u{1F600}`)).toBe(`${"x".repeat(499)}\u{1F600}`);
  });
});
