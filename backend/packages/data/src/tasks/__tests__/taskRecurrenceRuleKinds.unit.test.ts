import { describe, expect, it } from "vitest";
import {
  firstOccurrenceAfter,
  firstStartOnOrAfter,
  latestOccurrenceOnOrBefore,
  occurrenceDatesInRange,
  startsOnRule,
} from "../nextDueDate.js";
import {
  fixedRecurrenceRuleSchema,
  floatingRecurrenceRuleSchema,
  taskFixedRecurrenceRuleSchema,
  type TaskRecurrenceRule,
} from "../taskRecurrenceRule.js";

// Saturday 5 December 2026 is the start day of every case below, as in the TickTick behaviour these mirror.
const START = "2026-12-05";

describe("task rules with an interval", () => {
  it("every 4 days lists the anchor and each fourth day after it", () => {
    const rule: TaskRecurrenceRule = { kind: "days", interval: 4 };
    expect(occurrenceDatesInRange(rule, START, START, "2027-01-02")).toEqual([
      "2026-12-05",
      "2026-12-09",
      "2026-12-13",
      "2026-12-17",
      "2026-12-21",
      "2026-12-25",
      "2026-12-29",
      "2027-01-02",
    ]);
    expect(firstOccurrenceAfter(rule, "2026-12-09", "2026-12-09", "2026-12-09", START)).toBe("2026-12-13");
  });

  it("every 4 days skipping weekends drops the weekend days instead of moving them", () => {
    const rule: TaskRecurrenceRule = { kind: "days", interval: 4, skipWeekends: true };
    expect(startsOnRule(rule, START)).toBe(false);
    expect(firstStartOnOrAfter(rule, START)).toBe("2026-12-09");
    expect(occurrenceDatesInRange(rule, "2026-12-09", "2026-12-01", "2027-01-10")).toEqual([
      "2026-12-09",
      "2026-12-17",
      "2026-12-21",
      "2026-12-25",
      "2026-12-29",
      "2027-01-06",
    ]);
    // The occurrence after the 9th is the 17th: the 13th is a Sunday.
    expect(firstOccurrenceAfter(rule, "2026-12-09", "2026-12-09", "2026-12-09", "2026-12-09")).toBe("2026-12-17");
  });

  it("every 2 weeks on Monday and Friday counts whole weeks from the anchor's week", () => {
    const rule: TaskRecurrenceRule = { kind: "weekdays", days: ["mon", "fri"], interval: 2 };
    const anchor = "2026-11-30";
    expect(firstOccurrenceAfter(rule, anchor, anchor, anchor, anchor)).toBe("2026-12-04");
    expect(firstOccurrenceAfter(rule, "2026-12-04", "2026-12-04", "2026-12-04", anchor)).toBe("2026-12-14");
    expect(occurrenceDatesInRange(rule, anchor, anchor, "2026-12-31")).toEqual([
      "2026-11-30",
      "2026-12-04",
      "2026-12-14",
      "2026-12-18",
      "2026-12-28",
    ]);
  });

  it("every 3 months on the 5th and every 2 years on a date", () => {
    expect(firstOccurrenceAfter({ kind: "monthDates", dates: [5], interval: 3 }, START, START, START, START)).toBe(
      "2027-03-05",
    );
    expect(
      firstOccurrenceAfter({ kind: "yearDates", month: 12, day: 5, interval: 2 }, START, START, START, START),
    ).toBe("2028-12-05");
  });

  it("an interval is counted from the anchor, not from a moved occurrence", () => {
    const rule: TaskRecurrenceRule = { kind: "days", interval: 3 };
    // Anchor the 1st: occurrences 1, 4, 7, 10 – the occurrence of the 4th done late on the 5th leads to the 7th.
    expect(firstOccurrenceAfter(rule, "2026-12-04", "2026-12-05", "2026-12-05", "2026-12-01")).toBe("2026-12-07");
  });
});

describe("task rules for month ends, workdays, yearly weekdays and listed dates", () => {
  it("the 15th and the last day of each month", () => {
    const rule: TaskRecurrenceRule = { kind: "monthDates", dates: [15, -1] };
    expect(occurrenceDatesInRange(rule, START, START, "2027-02-28")).toEqual([
      "2026-12-15",
      "2026-12-31",
      "2027-01-15",
      "2027-01-31",
      "2027-02-15",
      "2027-02-28",
    ]);
  });

  it("the month day rule may skip weekends", () => {
    const rule: TaskRecurrenceRule = { kind: "monthDates", dates: [5], skipWeekends: true };
    // 5 December 2026 is a Saturday, 5 January 2027 a Tuesday.
    expect(occurrenceDatesInRange(rule, "2026-11-05", "2026-11-01", "2027-01-31")).toEqual([
      "2026-11-05",
      "2027-01-05",
    ]);
  });

  it("the last Friday of the month", () => {
    const rule: TaskRecurrenceRule = { kind: "nthWeekday", n: -1, weekday: "fri", interval: 1 };
    expect(firstOccurrenceAfter(rule, START, START, START, START)).toBe("2026-12-25");
  });

  it("the first and the last workday of the month ignore weekends and start on one", () => {
    const last: TaskRecurrenceRule = { kind: "monthWorkday", n: -1 };
    const first: TaskRecurrenceRule = { kind: "monthWorkday", n: 1 };
    expect(firstStartOnOrAfter(last, START)).toBe("2026-12-31");
    expect(firstOccurrenceAfter(last, "2026-12-31", "2026-12-31", "2026-12-31", "2026-12-31")).toBe("2027-01-29");
    expect(firstStartOnOrAfter(first, START)).toBe("2027-01-01");
    expect(firstOccurrenceAfter(first, "2027-01-01", "2027-01-01", "2027-01-01", "2027-01-01")).toBe("2027-02-01");
  });

  it("the first Saturday of December every year", () => {
    const rule: TaskRecurrenceRule = { kind: "yearNthWeekday", month: 12, n: 1, weekday: "sat" };
    expect(firstOccurrenceAfter(rule, START, START, START, START)).toBe("2027-12-04");
    expect(latestOccurrenceOnOrBefore(rule, START, "2027-11-30")).toBe(START);
  });

  it("listed dates end the series after the last one", () => {
    const rule = taskFixedRecurrenceRuleSchema.parse({
      kind: "dates",
      dates: ["2026-12-24", "2026-12-05", "2026-12-10", "2026-12-17", "2026-12-10"],
    });
    expect(rule).toEqual({ kind: "dates", dates: ["2026-12-05", "2026-12-10", "2026-12-17", "2026-12-24"] });
    expect(firstOccurrenceAfter(rule, START, START, START, START)).toBe("2026-12-10");
    expect(firstOccurrenceAfter(rule, "2026-12-24", "2026-12-24", "2026-12-24", START)).toBeNull();
    expect(occurrenceDatesInRange(rule, START, "2026-12-06", "2027-12-31")).toEqual([
      "2026-12-10",
      "2026-12-17",
      "2026-12-24",
    ]);
  });
});

describe("the end of a series", () => {
  const daily: TaskRecurrenceRule = { kind: "days" };

  it("a count includes the anchor and ends after the last counted occurrence", () => {
    const rule: TaskRecurrenceRule = { ...daily, count: 5 };
    expect(occurrenceDatesInRange(rule, START, START, "2026-12-31")).toEqual([
      "2026-12-05",
      "2026-12-06",
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
    ]);
    expect(firstOccurrenceAfter(rule, "2026-12-08", "2026-12-08", "2026-12-08", START)).toBe("2026-12-09");
    expect(firstOccurrenceAfter(rule, "2026-12-09", "2026-12-09", "2026-12-09", START)).toBeNull();
    expect(latestOccurrenceOnOrBefore(rule, START, "2026-12-31")).toBe("2026-12-09");
  });

  it.each<[string, TaskRecurrenceRule, string]>([
    ["every 40 days, 999 times", { kind: "days", interval: 40, count: 999 }, "2136-03-23"],
    ["yearly on 5 December, 150 times", { kind: "yearDates", month: 12, day: 5, count: 150 }, "2175-12-05"],
    ["every 2 months on the 5th, 999 times", { kind: "monthDates", dates: [5], interval: 2, count: 999 }, "2193-04-05"],
  ])("a count ends a series %s whose last occurrence is a century or more away", (_label, rule, last) => {
    expect(latestOccurrenceOnOrBefore(rule, START, "2299-12-31")).toBe(last);
    expect(firstOccurrenceAfter(rule, last, last, last, START)).toBeNull();
  });

  it("an until date is the last day an occurrence may fall on", () => {
    const rule: TaskRecurrenceRule = { ...daily, until: "2026-12-12" };
    expect(occurrenceDatesInRange(rule, START, "2026-12-10", "2026-12-31")).toEqual([
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
    ]);
    expect(firstOccurrenceAfter(rule, "2026-12-12", "2026-12-12", "2026-12-12", START)).toBeNull();
    // A late completion past the end does not start a new occurrence either.
    expect(firstOccurrenceAfter(rule, "2026-12-10", "2026-12-20", "2026-12-20", START)).toBeNull();
    expect(latestOccurrenceOnOrBefore(rule, START, "2026-12-20")).toBe("2026-12-12");
  });

  it("a floating rule ends by date and limits its projection by count", () => {
    expect(firstOccurrenceAfter({ unit: "weeks", n: 2, until: "2026-12-10" }, START, START, START)).toBeNull();
    expect(occurrenceDatesInRange({ unit: "days", n: 1, count: 3 }, START, START, "2026-12-31")).toEqual([
      "2026-12-05",
      "2026-12-06",
      "2026-12-07",
    ]);
  });

  it("a floating rule in days moves a weekend date to the Monday after", () => {
    const rule: TaskRecurrenceRule = { unit: "days", n: 2, skipWeekends: true };
    // Completed on Friday the 4th: Sunday the 6th becomes Monday the 7th.
    expect(firstOccurrenceAfter(rule, "2026-12-04", "2026-12-04", "2026-12-04")).toBe("2026-12-07");
  });
});

describe("task rule schema", () => {
  it("refuses an end by both date and count, and skipped weekends outside days", () => {
    expect(taskFixedRecurrenceRuleSchema.safeParse({ kind: "days", until: "2026-12-31", count: 3 }).success).toBe(
      false,
    );
    expect(floatingRecurrenceRuleSchema.safeParse({ unit: "weeks", n: 1, skipWeekends: true }).success).toBe(false);
    expect(floatingRecurrenceRuleSchema.safeParse({ unit: "days", n: 1, until: "2026-12-31", count: 2 }).success).toBe(
      false,
    );
  });

  it("refuses intervals above each kind's limit, a zero month day and an impossible date", () => {
    expect(taskFixedRecurrenceRuleSchema.safeParse({ kind: "days", interval: 366 }).success).toBe(false);
    expect(taskFixedRecurrenceRuleSchema.safeParse({ kind: "days", interval: 365 }).success).toBe(true);
    expect(taskFixedRecurrenceRuleSchema.safeParse({ kind: "weekdays", days: ["mon"], interval: 53 }).success).toBe(
      false,
    );
    expect(taskFixedRecurrenceRuleSchema.safeParse({ kind: "monthDates", dates: [0] }).success).toBe(false);
    expect(taskFixedRecurrenceRuleSchema.safeParse({ kind: "monthDates", dates: [-2] }).success).toBe(false);
    expect(taskFixedRecurrenceRuleSchema.safeParse({ kind: "yearDates", month: 4, day: 31 }).success).toBe(false);
    expect(taskFixedRecurrenceRuleSchema.safeParse({ kind: "dates", dates: ["2026-02-30"] }).success).toBe(false);
    expect(taskFixedRecurrenceRuleSchema.safeParse({ kind: "monthWorkday", n: 2 }).success).toBe(false);
  });

  it.each([
    ["days", 365],
    ["weeks", 52],
    ["months", 120],
  ] as const)("a floating rule in %s repeats at most every %i, and no further", (unit, limit) => {
    expect(floatingRecurrenceRuleSchema.safeParse({ unit, n: limit }).success).toBe(true);
    for (const n of [limit + 1, 3_000_000_000]) {
      const result = floatingRecurrenceRuleSchema.safeParse({ unit, n });
      expect(result.success).toBe(false);
      expect(result.error?.issues.map((issue) => issue.path)).toEqual([["n"]]);
    }
  });

  it("the Event schema keeps its four kinds and drops the task-only fields", () => {
    expect(fixedRecurrenceRuleSchema.parse({ kind: "weekdays", days: ["mon"], interval: 2, count: 3 })).toEqual({
      kind: "weekdays",
      days: ["mon"],
    });
    expect(fixedRecurrenceRuleSchema.safeParse({ kind: "days" }).success).toBe(false);
    expect(fixedRecurrenceRuleSchema.safeParse({ kind: "monthDates", dates: [-1] }).success).toBe(false);
  });
});
