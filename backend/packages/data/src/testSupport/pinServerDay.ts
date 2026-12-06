import { afterEach, beforeEach, vi } from "vitest";

/**
 * Pins the server's `Date` to the morning of `day` for every test of the file that calls it, and releases it after
 * each. A Task given a day before the server's today lands on today at once, so a suite that plans Tasks for fixed
 * days in the past pins the clock before them.
 */
export function pinServerDay(day: string): void {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${day}T08:00:00Z`));
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}
