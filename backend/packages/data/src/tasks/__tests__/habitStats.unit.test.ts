import { describe, expect, it } from "vitest";
import { computeHabitStats, habitDays, type HabitStatsInput, type StoredOccurrenceStatus } from "../habitStats.js";
import type { HabitScheduleEpoch } from "../taskHabitStore.js";
import type { TaskRecurrenceRule } from "../taskRecurrenceRule.js";

/** Wednesday 16 December 2026. */
const TODAY = "2026-12-16";

const daily: TaskRecurrenceRule = { kind: "days" };
const weekends: TaskRecurrenceRule = { kind: "weekdays", days: ["sat", "sun"] };
const mondays: TaskRecurrenceRule = { kind: "weekdays", days: ["mon"] };

function epoch(rule: TaskRecurrenceRule, from: string, anchorDate = from): HabitScheduleEpoch {
  return { from, mode: "fixed", rule, anchorDate };
}

function input(overrides: Partial<HabitStatsInput> & Pick<HabitStatsInput, "epochs">): HabitStatsInput {
  return { skippedDates: new Set(), stored: new Map(), endedOn: null, today: TODAY, ...overrides };
}

function stored(entries: Record<string, StoredOccurrenceStatus>): Map<string, StoredOccurrenceStatus> {
  return new Map(Object.entries(entries));
}

const states = (data: HabitStatsInput) => habitDays(data).map((day) => `${day.date}:${day.state}`);

describe("habitDays", () => {
  it("counts a day nothing was stored for as missed, but leaves today pending", () => {
    const result = states(input({ epochs: [epoch(daily, "2026-12-13")], stored: stored({ "2026-12-14": "done" }) }));
    expect(result).toEqual(["2026-12-13:missed", "2026-12-14:done", "2026-12-15:missed", "2026-12-16:pending"]);
  });

  it("gives no day to a weekday of a weekends-only habit, so nothing there can count against the person", () => {
    const result = habitDays(input({ epochs: [epoch(weekends, "2026-12-01")] }));
    expect(result.map((day) => day.date)).toEqual(["2026-12-05", "2026-12-06", "2026-12-12", "2026-12-13"]);
    expect(result.map((day) => day.state)).toEqual(["missed", "missed", "missed", "pending"]);
  });

  it("marks a won't-do day skipped and a day the series skipped without a record as not scheduled", () => {
    const result = states(
      input({
        epochs: [epoch(daily, "2026-12-14")],
        stored: stored({ "2026-12-14": "wontDo" }),
        skippedDates: new Set(["2026-12-15"]),
      }),
    );
    expect(result).toEqual(["2026-12-14:skipped", "2026-12-16:pending"]);
  });

  it("keeps the latest scheduled day pending while its occurrence is open, as a weekly one stays open all week", () => {
    const result = states(
      input({ epochs: [epoch(mondays, "2026-11-30")], stored: stored({ "2026-12-14": "notDone" }) }),
    );
    expect(result).toEqual(["2026-11-30:missed", "2026-12-07:missed", "2026-12-14:pending"]);
  });

  it("lets a completion on a weekly day be the done state", () => {
    const result = states(
      input({ epochs: [epoch(mondays, "2026-12-07")], stored: stored({ "2026-12-07": "done", "2026-12-14": "done" }) }),
    );
    expect(result).toEqual(["2026-12-07:done", "2026-12-14:done"]);
  });

  it("applies each schedule epoch to the days it was current on", () => {
    const result = habitDays(
      input({
        epochs: [epoch(daily, "2026-12-08"), epoch(weekends, "2026-12-11", "2026-12-08")],
      }),
    ).map((day) => day.date);
    expect(result).toEqual(["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-12", "2026-12-13"]);
  });

  it("counts a stored occurrence on a day the schedule does not give", () => {
    const result = states(input({ epochs: [epoch(mondays, "2026-12-07")], stored: stored({ "2026-12-10": "done" }) }));
    expect(result).toEqual(["2026-12-07:missed", "2026-12-10:done", "2026-12-14:pending"]);
  });

  it("takes no day after the habit ended and no pending day once it has", () => {
    const result = states(input({ epochs: [epoch(daily, "2026-12-13")], endedOn: "2026-12-14" }));
    expect(result).toEqual(["2026-12-13:missed", "2026-12-14:missed"]);
  });

  it("takes only the stored occurrences of a floating series", () => {
    const floating: HabitScheduleEpoch = {
      from: "2026-12-01",
      mode: "floating",
      rule: { unit: "days", n: 3 },
      anchorDate: "2026-12-01",
    };
    const result = states(
      input({ epochs: [floating], stored: stored({ "2026-12-04": "done", "2026-12-10": "missed" }) }),
    );
    expect(result).toEqual(["2026-12-04:done", "2026-12-10:pending"]);
  });
});

describe("computeHabitStats", () => {
  it("runs the current streak through today's pending day and stops at the last miss", () => {
    const { stats } = computeHabitStats(
      input({
        epochs: [epoch(daily, "2026-12-10")],
        stored: stored({
          "2026-12-10": "done",
          "2026-12-11": "done",
          "2026-12-13": "done",
          "2026-12-14": "done",
          "2026-12-15": "done",
        }),
      }),
    );
    expect(stats.currentStreak).toBe(3);
    expect(stats.bestStreak).toBe(3);
    expect(stats.doneCount).toBe(5);
    expect(stats.lastDoneOn).toBe("2026-12-15");
    expect(stats.today).toBe("pending");
  });

  it("does not let a won't-do day break or extend the streak", () => {
    const { stats } = computeHabitStats(
      input({
        epochs: [epoch(daily, "2026-12-13")],
        stored: stored({ "2026-12-13": "done", "2026-12-14": "wontDo", "2026-12-15": "done", "2026-12-16": "done" }),
      }),
    );
    expect(stats.currentStreak).toBe(3);
    expect(stats.rateAll).toBe(1);
  });

  it("counts a streak of a weekends-only habit by occurrence, not by calendar day", () => {
    const { stats } = computeHabitStats(
      input({
        epochs: [epoch(weekends, "2026-12-05")],
        stored: stored({ "2026-12-05": "done", "2026-12-06": "done", "2026-12-12": "done", "2026-12-13": "done" }),
      }),
    );
    expect(stats.currentStreak).toBe(4);
    expect(stats.weekdayRates[5]).toBe(1);
    expect(stats.weekdayRates[0]).toBeNull();
  });

  it("measures the rates over the last 30 days only, and over everything for the overall one", () => {
    const { stats } = computeHabitStats(
      input({
        epochs: [epoch(mondays, "2026-09-07")],
        stored: stored({ "2026-09-07": "done", "2026-12-07": "done", "2026-12-14": "done" }),
      }),
    );
    expect(stats.rate30).toBe(0.5);
    expect(stats.rateAll).toBeCloseTo(3 / 15);
  });

  it("has no rate and no streak before any judged day", () => {
    const { stats } = computeHabitStats(input({ epochs: [epoch(daily, TODAY)] }));
    expect(stats).toMatchObject({ currentStreak: 0, bestStreak: 0, rate30: null, rateAll: null, lastDoneOn: null });
  });
});
