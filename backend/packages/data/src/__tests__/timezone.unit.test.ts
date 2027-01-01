import { describe, expect, it } from "vitest";
import { ValidationError } from "../errors.js";
import { assertValidTimezone } from "../timezone.js";

describe("assertValidTimezone", () => {
  it.each(["Europe/Prague", "UTC", "America/New_York", "Etc/GMT-2"])(
    "accepts the IANA zone %s, the first time and again",
    (zone) => {
      expect(() => assertValidTimezone(zone)).not.toThrow();
      expect(() => assertValidTimezone(zone)).not.toThrow();
    },
  );

  it.each(["system", "local", "default", "UTC+2", "UTC+5:30", "+02:00", "-05:00", "Not/AZone", ""])(
    "refuses %j with a ValidationError naming the timezone",
    (zone) => {
      let thrown: unknown;
      try {
        assertValidTimezone(zone);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ValidationError);
      expect(thrown).toMatchObject({ details: { field: "timezone" } });
    },
  );
});
