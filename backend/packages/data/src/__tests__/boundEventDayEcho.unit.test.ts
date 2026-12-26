import { describe, expect, it } from "vitest";
import type { RemoteEventFields } from "../calendar/sync/adapter.js";
import { withoutChosenSince } from "../calendar/sync/boundEventDay.js";

// A field of a left version that the space chose since keeps the space's value; the member is told when theirs is lost.

const BASE: RemoteEventFields = {
  name: "Weekly",
  date: "2026-12-09",
  endDate: null,
  timeFrom: "09:00",
  timeTo: "09:30",
  timeZone: "Europe/Prague",
  place: "Room A",
  description: null,
  url: null,
  alertMinutes: null,
  recurrenceRule: null,
  recurrenceId: null,
  exceptionDates: null,
};
const withPlace = (place: string): RemoteEventFields => ({ ...BASE, place });

describe("a field of a left version that the space changed after the version was left", () => {
  it.each([
    { what: "the member's value is the item's then", place: "Clinic", waited: null, told: false },
    {
      what: "the member's value is the source's then",
      place: "Roof",
      waited: { groups: ["place"], source: { place: "Roof" } },
      told: false,
    },
    { what: "the member's value is another one", place: "Garden", waited: null, told: true },
  ])("is not written, and the member is told when $what: $told", ({ place, waited, told }) => {
    const answer = withoutChosenSince(withPlace(place), {
      base: BASE,
      itemWhenLeft: withPlace("Clinic"),
      now: withPlace("Cellar"),
      waited,
    });
    expect(answer).toEqual({ fields: BASE, isKept: told });
  });
});
