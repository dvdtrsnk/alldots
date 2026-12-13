import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { compileResponseSchema, InvalidResponseSchemaError } from "./schemaValidation.js";

/**
 * Copy of the schema owned by `services/alldots-transcribe/src/transcriptSummary.ts`, which cannot be
 * imported here; identity is checked by digest, asserted on both sides.
 */
const MEETING_NOTES_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    summary: { type: "string" },
    shortSummary: { type: "string" },
    decisions: { type: "array", items: { type: "string" } },
    actionItems: {
      type: "array",
      items: {
        type: "object",
        properties: {
          text: { type: "string" },
          ownerSpeaker: { type: ["string", "null"] },
          due: { type: ["string", "null"] },
          startsAt: { type: ["number", "null"] },
        },
        required: ["text", "ownerSpeaker", "due", "startsAt"],
        additionalProperties: false,
      },
    },
  },
  required: ["title", "summary", "shortSummary", "decisions", "actionItems"],
  additionalProperties: false,
};

const MEETING_NOTES_SCHEMA_SHA256 = "481e33795b2172342979a4ed0ceb3fdc008043895bb4bdbde8595bee0f9bb6dc";

const NOTES = { title: "Launch", summary: "Shipped.", shortSummary: "Ship.", decisions: ["Ship"] };

describe("compileResponseSchema accepts the meetingNotes schema (issue #1695)", () => {
  it("compiles the exact schema bytes the transcribe request builder sends", () => {
    expect(createHash("sha256").update(JSON.stringify(MEETING_NOTES_RESPONSE_SCHEMA)).digest("hex")).toBe(
      MEETING_NOTES_SCHEMA_SHA256,
    );
    expect(() => compileResponseSchema(MEETING_NOTES_RESPONSE_SCHEMA)).not.toThrow();
  });

  it("accepts null and populated owner, due and start, and an empty action list", () => {
    const validate = compileResponseSchema(MEETING_NOTES_RESPONSE_SCHEMA);
    for (const content of [
      { ...NOTES, actionItems: [] },
      { ...NOTES, actionItems: [{ text: "Send", ownerSpeaker: null, due: null, startsAt: null }] },
      { ...NOTES, actionItems: [{ text: "Send", ownerSpeaker: "SPEAKER_01", due: "2026-10-17", startsAt: 12.5 }] },
    ]) {
      expect(validate(content), JSON.stringify(validate.errors)).toBe(true);
    }
  });

  it.each([
    ["a wrong owner type", { ...NOTES, actionItems: [{ text: "Send", ownerSpeaker: 1, due: null, startsAt: null }] }],
    [
      "a wrong start type",
      { ...NOTES, actionItems: [{ text: "Send", ownerSpeaker: null, due: null, startsAt: "12" }] },
    ],
    ["a missing nullable field", { ...NOTES, actionItems: [{ text: "Send", ownerSpeaker: null, due: null }] }],
    ["a missing top-level field", { title: "Launch", summary: "", decisions: [], actionItems: [] }],
    ["an extra field", { ...NOTES, actionItems: [], extra: true }],
    ["a non-array of decisions", { ...NOTES, decisions: "Ship", actionItems: [] }],
  ])("rejects %s", (_label, content) => {
    expect(compileResponseSchema(MEETING_NOTES_RESPONSE_SCHEMA)(content)).toBe(false);
  });
});

describe("compileResponseSchema compiles each request's schema on its own", () => {
  it("accepts the same schema with an $id on every request", () => {
    const text = JSON.stringify({ $id: "https://example.test/answer.json", type: "object" });
    expect(() => compileResponseSchema(JSON.parse(text))).not.toThrow();
    expect(() => compileResponseSchema(JSON.parse(text))).not.toThrow();
  });
});

describe("compileResponseSchema nesting depth", () => {
  function nested(depth: number, wrap: (inner: unknown) => unknown): unknown {
    let node: unknown = { type: "string" };
    for (let level = 0; level < depth; level += 1) node = wrap(node);
    return node;
  }

  it.each([
    ["array nesting", (inner: unknown) => [inner]],
    ["object nesting", (inner: unknown) => ({ a: inner })],
  ])("rejects %s deeper than the limit as an invalid schema, not a stack overflow", (_label, wrap) => {
    const schema = { type: "object", properties: { deep: nested(5000, wrap) } };
    expect(() => compileResponseSchema(schema)).toThrow(InvalidResponseSchemaError);
    expect(() => compileResponseSchema(schema)).toThrow(/nested too deeply/);
  });

  it("compiles a schema nested about ten levels", () => {
    const schema = nested(10, (inner) => ({ type: "object", properties: { child: inner } }));
    const validate = compileResponseSchema(schema);
    expect(validate({ child: { child: {} } })).toBe(true);
    expect(validate({ child: { child: "x" } })).toBe(false);
  });
});
