import { describe, expect, it } from "vitest";
import { containsUnstorableText } from "../reviseInputChecks.js";

describe("containsUnstorableText", () => {
  it.each([
    ["a NUL character in a string", "a\u0000b"],
    ["a lone high surrogate", "a\ud83d"],
    ["a lone low surrogate", "\udc8ab"],
    ["a high surrogate followed by a non-surrogate", "\ud83dx"],
    ["a NUL character in an object value", { name: "a\u0000b" }],
    ["a lone surrogate in an object value", { name: "a\ud800" }],
    ["a NUL character in a key", { "na\u0000me": "x" }],
    ["a lone surrogate in a key", { "na\udc00me": "x" }],
    ["a lone surrogate in a nested array and object", { tags: [["ok"], { deep: ["\ud83d"] }] }],
  ])("finds %s", (_label, value) => {
    expect(containsUnstorableText(value)).toBe(true);
  });

  it.each([
    ["plain text", "Buy milk"],
    ["a surrogate pair", "Take a 💊"],
    ["a key and a nested value with surrogate pairs", { "💊": [{ deep: "💊" }] }],
    ["numbers, booleans and null", { count: 1, done: false, none: null }],
  ])("accepts %s", (_label, value) => {
    expect(containsUnstorableText(value)).toBe(false);
  });

  it("walks a deeply nested value without exhausting the stack", () => {
    let nested: unknown = "a\ud83d";
    for (let depth = 0; depth < 100_000; depth += 1) nested = [nested];

    expect(containsUnstorableText(nested)).toBe(true);
  });
});
