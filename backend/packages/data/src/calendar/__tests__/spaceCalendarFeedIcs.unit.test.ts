import ICAL from "ical.js";
import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import { renderCalendarFeed, type FeedEvent } from "../spaceCalendarFeedIcs.js";

const STAMP = new Date("2026-12-01T08:00:00Z");

const timed: FeedEvent = {
  uid: "event-1@alldots",
  stamp: STAMP,
  start: { allDay: false, at: DateTime.fromISO("2026-12-02T10:00:00", { zone: "Europe/Prague" }) },
  end: { allDay: false, at: DateTime.fromISO("2026-12-02T11:30:00", { zone: "Europe/Prague" }) },
  recurrenceId: null,
  summary: "Plan; review, \\ budget",
  location: "Room 1, floor 2",
  description: "Line one\nLine two",
  cancelled: false,
};

function parse(text: string): ICAL.Component[] {
  const calendar = new ICAL.Component(ICAL.parse(text));
  return calendar.getAllSubcomponents("vevent");
}

describe("renderCalendarFeed", () => {
  it("writes a calendar with its name and one VEVENT of the fields, escaped and in UTC", () => {
    const text = renderCalendarFeed({ name: "Family; home, base", events: [timed] });

    const calendar = new ICAL.Component(ICAL.parse(text));
    expect(calendar.getFirstPropertyValue("version")).toBe("2.0");
    expect(calendar.getFirstPropertyValue("prodid")).toBe("-//Alldots//Calendar Feed//EN");
    // ical.js does not unescape an `X-` property, so the written line is what is checked.
    expect(text).toContain("X-WR-CALNAME:Family\\; home\\, base\r\n");
    const [event] = parse(text);
    expect(event?.getFirstPropertyValue("uid")).toBe("event-1@alldots");
    expect(event?.getFirstPropertyValue("summary")).toBe("Plan; review, \\ budget");
    expect(event?.getFirstPropertyValue("location")).toBe("Room 1, floor 2");
    expect(event?.getFirstPropertyValue("description")).toBe("Line one\nLine two");
    expect(text).toContain("DTSTART:20261202T090000Z\r\n");
    expect(text).toContain("DTEND:20261202T103000Z\r\n");
    expect(text).toContain("DTSTAMP:20261201T080000Z\r\n");
    expect(event?.getFirstProperty("recurrence-id")).toBeNull();
    expect(event?.getFirstProperty("status")).toBeNull();
  });

  it("writes an all-day event as dates, with the day after its last day as the end", () => {
    const text = renderCalendarFeed({
      name: null,
      events: [
        {
          ...timed,
          start: { allDay: true, date: "2026-12-24" },
          end: { allDay: true, date: "2026-12-26" },
          location: null,
          description: null,
        },
      ],
    });

    expect(text).toContain("DTSTART;VALUE=DATE:20261224\r\n");
    expect(text).toContain("DTEND;VALUE=DATE:20261226\r\n");
    expect(text).not.toContain("X-WR-CALNAME");
    expect(text).not.toContain("LOCATION");
    expect(text).not.toContain("DESCRIPTION");
  });

  it("writes the original start of an occurrence as its RECURRENCE-ID, and a cancelled event as CANCELLED", () => {
    const original = DateTime.fromISO("2026-12-03T10:00:00", { zone: "Europe/Prague" });
    const text = renderCalendarFeed({
      name: null,
      events: [
        { ...timed, recurrenceId: { allDay: false, at: original }, cancelled: true },
        { ...timed, start: { allDay: true, date: "2026-12-04" }, end: { allDay: true, date: "2026-12-05" } },
        {
          ...timed,
          start: { allDay: true, date: "2026-12-04" },
          end: { allDay: true, date: "2026-12-05" },
          recurrenceId: { allDay: true, date: "2026-12-04" },
        },
      ],
    });

    expect(text).toContain("RECURRENCE-ID:20261203T090000Z\r\n");
    expect(text).toContain("RECURRENCE-ID;VALUE=DATE:20261204\r\n");
    expect(parse(text).map((event) => event.getFirstPropertyValue("status"))).toEqual(["CANCELLED", null, null]);
  });

  it("folds a long line at 75 octets, never inside a character, and ends every line with CRLF", () => {
    const text = renderCalendarFeed({
      name: null,
      events: [{ ...timed, summary: "Příliš žluťoučký kůň ".repeat(12) }],
    });

    const lines = text.split("\r\n");
    expect(lines.at(-1)).toBe("");
    for (const line of lines) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(parse(text)[0]?.getFirstPropertyValue("summary")).toBe("Příliš žluťoučký kůň ".repeat(12));
  });

  it("writes no alarm, attendee, organizer or method", () => {
    const text = renderCalendarFeed({ name: "Space", events: [timed] });

    for (const word of ["VALARM", "ATTENDEE", "ORGANIZER", "METHOD"]) expect(text).not.toContain(word);
  });
});
