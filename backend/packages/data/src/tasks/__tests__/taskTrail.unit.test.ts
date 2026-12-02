import { describe, expect, it } from "vitest";
import {
  appendLog,
  MAX_TRAIL_LOG,
  readTrail,
  timeForDay,
  trailToStored,
  withBaseTime,
  withSegment,
} from "../taskTrail.js";

describe("the trail of a task", () => {
  it("reads the old { from, to } shape, nothing and garbage as a trail without segments or log", () => {
    expect(readTrail({ from: "10:00", to: "11:00" })).toEqual({ from: "10:00", to: "11:00", segments: [], log: [] });
    for (const value of [null, undefined, "x", 3, ["10:00"]]) {
      expect(readTrail(value)).toEqual({ from: null, to: null, segments: [], log: [] });
    }
  });

  it("stores nothing for an empty trail, the old shape for a bare time and the whole document otherwise", () => {
    expect(trailToStored(readTrail(null))).toBeNull();
    expect(trailToStored(readTrail({ from: "10:00", to: null }))).toEqual({ from: "10:00", to: null });
    const full = appendLog(withSegment(readTrail({ from: "10:00", to: null }), "2026-11-29", null, null), {
      at: "2026-12-01T10:00:00.000Z",
      kind: "time",
      day: "2026-11-29",
      from: null,
      to: null,
    });
    expect(trailToStored(full)).toMatchObject({
      from: "10:00",
      segments: [{ day: "2026-11-29", from: null, to: null }],
      log: [{ kind: "time" }],
    });
  });

  it("gives each day the last segment on or before it, else the first planned time", () => {
    let trail = readTrail({ from: "18:00", to: null });
    trail = withSegment(trail, "2026-11-29", null, null);
    expect(timeForDay(trail, "2026-11-28")).toEqual({ from: "18:00", to: null });
    expect(timeForDay(trail, "2026-11-29")).toEqual({ from: null, to: null });
    expect(timeForDay(trail, "2026-12-01")).toEqual({ from: null, to: null });
  });

  it("lets the last choice win: a segment replaces every segment from its day on, and keeps the earlier ones", () => {
    let trail = readTrail({ from: "18:00", to: null });
    trail = withSegment(trail, "2026-11-30", "09:00", null);
    trail = withSegment(trail, "2026-11-29", null, null);
    expect(trail.segments).toEqual([{ day: "2026-11-29", from: null, to: null }]);
    trail = withSegment(trail, "2026-12-01", "20:00", "21:00");
    expect(timeForDay(trail, "2026-11-30")).toEqual({ from: null, to: null });
    expect(timeForDay(trail, "2026-12-01")).toEqual({ from: "20:00", to: "21:00" });
  });

  it("sets the first planned time once", () => {
    const first = withBaseTime(readTrail(null), "18:00", null);
    expect(withBaseTime(first, "09:00", null)).toBe(first);
  });

  it("keeps the newest log entries only", () => {
    let trail = readTrail(null);
    for (let index = 0; index < MAX_TRAIL_LOG + 5; index++) {
      trail = appendLog(trail, {
        at: `2026-12-01T10:00:${String(index % 60).padStart(2, "0")}.000Z`,
        kind: "reopened",
      });
    }
    expect(trail.log).toHaveLength(MAX_TRAIL_LOG);
  });
});
