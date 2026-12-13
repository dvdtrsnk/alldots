import { describe, expect, it } from "vitest";
import { requireStringPayloadField } from "../index.js";

describe("requireStringPayloadField", () => {
  it("returns a string field of the payload", () => {
    expect(requireStringPayloadField({ itemId: "item-1" }, "itemId")).toBe("item-1");
  });

  it.each([
    ["a missing field", {}],
    ["a numeric field", { itemId: 7 }],
    ["a null payload", null],
    ["no payload", undefined],
  ])("rejects %s and names the field", (_name, payload) => {
    expect(() => requireStringPayloadField(payload, "itemId")).toThrow("Job payload missing string field 'itemId'");
  });
});
