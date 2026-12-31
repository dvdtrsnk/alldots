import { describe, expect, it } from "vitest";
import { plainMentions } from "../chatMentions.js";

const ITEM = "alldots://items/11111111-1111-4111-8111-111111111111";

describe("plainMentions", () => {
  it.each([
    [`Finish [@Report](${ITEM}) and [@Plan v2](${ITEM})`, "Finish @Report and @Plan v2"],
    [`[@[@[@Report](${ITEM})`, "[@[@@Report"],
    ["[@Docs](https://example.test) stays", "[@Docs](https://example.test) stays"],
  ])("reads %s as %s", (text, expected) => {
    expect(plainMentions(text)).toBe(expected);
  });
});
