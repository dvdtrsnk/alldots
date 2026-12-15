import { describe, expect, it } from "vitest";
import { ValidationError } from "../../errors.js";
import { parseIncludeSubprojectsParam } from "../includeSubprojectsParam.js";

describe("parseIncludeSubprojectsParam", () => {
  it("is true when the parameter is absent, also next to other parameters", () => {
    expect(parseIncludeSubprojectsParam(new URLSearchParams())).toBe(true);
    expect(parseIncludeSubprojectsParam(new URLSearchParams("projectId=1&unread=true"))).toBe(true);
  });

  it.each([
    ["true", true],
    ["false", false],
  ])("reads %s", (raw, value) => {
    expect(parseIncludeSubprojectsParam(new URLSearchParams(`includeSubprojects=${raw}`))).toBe(value);
    expect(parseIncludeSubprojectsParam(new URLSearchParams(`projectId=1&includeSubprojects=${raw}`))).toBe(value);
  });

  it.each([
    ["a number", "includeSubprojects=1"],
    ["upper case", "includeSubprojects=TRUE"],
    ["capitalised", "includeSubprojects=False"],
    ["a word", "includeSubprojects=yes"],
    ["an empty value", "includeSubprojects="],
    ["a parameter without a value", "includeSubprojects"],
    ["a value padded with a space", "includeSubprojects=%20true"],
    ["a repeated parameter with different values", "includeSubprojects=true&includeSubprojects=false"],
    ["a repeated parameter with the same value", "includeSubprojects=true&includeSubprojects=true"],
    ["a repeated parameter whose second value is not a boolean", "includeSubprojects=true&includeSubprojects=1"],
  ])("refuses %s with a 400 naming the field", (_case, query) => {
    let thrown: unknown;
    try {
      parseIncludeSubprojectsParam(new URLSearchParams(query));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ValidationError);
    expect(thrown).toMatchObject({ details: { field: "includeSubprojects" } });
  });
});
