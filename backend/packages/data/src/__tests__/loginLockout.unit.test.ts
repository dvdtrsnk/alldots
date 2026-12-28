import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LOCKOUT_BASE_SECONDS,
  LOCKOUT_MAX_SECONDS,
  LOCKOUT_THRESHOLD,
  isLockedOut,
  lockoutDurationSeconds,
} from "../auth/loginLockout.js";
import { normalizeEmail } from "../auth/emailNormalization.js";

describe("lockoutDurationSeconds", () => {
  it("is zero below the threshold", () => {
    for (let count = 0; count < LOCKOUT_THRESHOLD; count++) {
      expect(lockoutDurationSeconds(count)).toBe(0);
    }
  });

  it("starts at the base duration at the threshold and doubles for each failure past it", () => {
    expect(lockoutDurationSeconds(LOCKOUT_THRESHOLD)).toBe(LOCKOUT_BASE_SECONDS);
    expect(lockoutDurationSeconds(LOCKOUT_THRESHOLD + 1)).toBe(LOCKOUT_BASE_SECONDS * 2);
    expect(lockoutDurationSeconds(LOCKOUT_THRESHOLD + 2)).toBe(LOCKOUT_BASE_SECONDS * 4);
  });

  it("caps at the maximum instead of growing unbounded", () => {
    expect(lockoutDurationSeconds(LOCKOUT_THRESHOLD + 20)).toBe(LOCKOUT_MAX_SECONDS);
  });
});

describe("isLockedOut", () => {
  const NOW = new Date("2030-01-01T12:00:00.000Z");

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const agoSeconds = (seconds: number): string => new Date(NOW.getTime() - seconds * 1000).toISOString();

  it.each([
    { name: "no failure on record", streak: { count: 0, lastFailedAt: null }, locked: false },
    {
      name: "a recent failure below the threshold",
      streak: { count: LOCKOUT_THRESHOLD - 1, lastFailedAt: agoSeconds(0) },
      locked: false,
    },
    {
      name: "the threshold reached inside the base window",
      streak: { count: LOCKOUT_THRESHOLD, lastFailedAt: agoSeconds(LOCKOUT_BASE_SECONDS - 1) },
      locked: true,
    },
    {
      name: "the threshold reached after the base window",
      streak: { count: LOCKOUT_THRESHOLD, lastFailedAt: agoSeconds(LOCKOUT_BASE_SECONDS + 1) },
      locked: false,
    },
    {
      name: "one failure past the threshold, where the window has doubled",
      streak: { count: LOCKOUT_THRESHOLD + 1, lastFailedAt: agoSeconds(LOCKOUT_BASE_SECONDS + 1) },
      locked: true,
    },
    {
      name: "a huge streak inside the cap",
      streak: { count: LOCKOUT_THRESHOLD + 50, lastFailedAt: agoSeconds(LOCKOUT_MAX_SECONDS - 1) },
      locked: true,
    },
    {
      name: "a huge streak after the cap",
      streak: { count: LOCKOUT_THRESHOLD + 50, lastFailedAt: agoSeconds(LOCKOUT_MAX_SECONDS + 1) },
      locked: false,
    },
  ])("is $locked for $name", ({ streak, locked }) => {
    expect(isLockedOut(streak)).toBe(locked);
  });
});

describe("normalizeEmail", () => {
  it("trims whitespace and lowercases", () => {
    expect(normalizeEmail("  Person@Example.COM  ")).toBe("person@example.com");
  });
});
