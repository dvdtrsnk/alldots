import { describe, expect, it } from "vitest";
import { isCalendarDate } from "../eventValidationHook.js";

describe("isCalendarDate", () => {
  it.each(["2026-10-16", "2028-02-29", "0000-02-29", "0099-12-31", "9999-12-31"])("accepts the day %s", (value) => {
    expect(isCalendarDate(value)).toBe(true);
  });

  it.each([
    "2027-02-29",
    "2026-02-30",
    "2026-04-31",
    "2026-13-01",
    "2026-00-10",
    "2026-01-00",
    "2026-1-1",
    "",
    null,
    20261016,
  ])("refuses %j", (value) => {
    expect(isCalendarDate(value)).toBe(false);
  });

  it("refuses a day that carries a time", () => {
    expect(isCalendarDate("2026-10-16T10:00")).toBe(false);
  });
});
