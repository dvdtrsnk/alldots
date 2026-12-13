import { describe, expect, it } from "vitest";
import { storableMailText } from "../mail/storableMailText.js";

describe("storableMailText", () => {
  it.each([
    { name: "replaces U+0000 with a space", value: "a\u0000b", expected: "a b" },
    { name: "replaces an unpaired high surrogate with U+FFFD", value: "a\ud800b", expected: "a�b" },
    { name: "replaces an unpaired low surrogate with U+FFFD", value: "a\udc00b", expected: "a�b" },
    { name: "keeps a valid surrogate pair", value: "a😀b", expected: "a😀b" },
    { name: "keeps ordinary text", value: "Příliš žluťoučký kůň", expected: "Příliš žluťoučký kůň" },
  ])("$name", ({ value, expected }) => {
    expect(storableMailText(value)).toBe(expected);
  });
});
