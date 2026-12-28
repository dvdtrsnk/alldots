import { describe, expect, it } from "vitest";
import { readApiPoolSize } from "../apiPoolSize.js";

describe("the size of the API's pool", () => {
  it.each([
    [undefined, 10],
    ["", 10],
    ["5", 5],
    ["100", 100],
  ])("reads %s as %i", (value, size) => {
    expect(readApiPoolSize(value)).toBe(size);
  });

  it.each(["4", "101", "ten", "7.5", "-8", " 8"])("refuses %j", (value) => {
    expect(() => readApiPoolSize(value)).toThrow("ALLDOTS_API_POOL_SIZE");
  });
});
