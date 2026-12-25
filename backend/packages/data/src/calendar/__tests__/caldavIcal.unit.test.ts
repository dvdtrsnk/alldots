import ICAL from "ical.js";
import { DateTime } from "luxon";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteEventFields } from "../sync/adapter.js";
import {
  overrideRemoteId,
  parseCalendarResource,
  parseOverrideRemoteId,
  serializeNewResource,
  changeAttendeeList,
  setAttendeeParticipation,
  updateResource,
} from "../sync/adapters/caldav/caldavIcal.js";
import { generateVtimezone } from "../sync/adapters/caldav/caldavTimezone.js";
import { CalendarSyncWriteUnsupportedError } from "../sync/adapter.js";

const ADDRESS = { href: "https://caldav.example.test/cal/event.ics", etag: '"1"' };

function resource(...eventLines: string[]): string {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Test//EN",
    "BEGIN:VEVENT",
    "UID:event-uid",
    "DTSTAMP:20261101T000000Z",
    ...eventLines,
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}

function fieldsOf(text: string): RemoteEventFields {
  const parsed = parseCalendarResource(text, ADDRESS);
  const event = parsed?.events[0];
  if (event === undefined) throw new Error("the resource did not parse");
  return event.fields;
}

const WINDOWS_ZONE = [
  "BEGIN:VTIMEZONE",
  "TZID:W. Europe Standard Time",
  "BEGIN:STANDARD",
  "DTSTART:16010101T030000",
  "TZOFFSETFROM:+0200",
  "TZOFFSETTO:+0100",
  "RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10",
  "END:STANDARD",
  "BEGIN:DAYLIGHT",
  "DTSTART:16010101T020000",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0200",
  "RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3",
  "END:DAYLIGHT",
  "END:VTIMEZONE",
];

describe("reading a CalDAV Event's times", () => {
  it.each<[string, string[], Partial<RemoteEventFields>]>([
    [
      "a zoned Event ending at midnight",
      ["DTSTART;TZID=Europe/Prague:20261118T220000", "DTEND;TZID=Europe/Prague:20261119T000000"],
      { date: "2026-11-18", endDate: null, timeFrom: "22:00", timeTo: "24:00", timeZone: "Europe/Prague" },
    ],
    [
      "a timed Event over several days",
      ["DTSTART;TZID=Europe/Prague:20261118T220000", "DTEND;TZID=Europe/Prague:20261120T080000"],
      { date: "2026-11-18", endDate: "2026-11-20", timeFrom: "22:00", timeTo: "08:00" },
    ],
    [
      "an end given as a duration",
      ["DTSTART;TZID=Europe/Prague:20261118T090000", "DURATION:PT90M"],
      { timeFrom: "09:00", timeTo: "10:30", endDate: null },
    ],
    [
      "UTC times",
      ["DTSTART:20261118T090000Z", "DTEND:20261118T100000Z"],
      { timeFrom: "09:00", timeTo: "10:00", timeZone: "UTC" },
    ],
    [
      "floating times",
      ["DTSTART:20261118T090000", "DTEND:20261118T100000"],
      { timeFrom: "09:00", timeTo: "10:00", timeZone: null },
    ],
    [
      "an end in another zone, in the start's zone",
      ["DTSTART;TZID=Europe/Prague:20261118T090000", "DTEND;TZID=Europe/London:20261118T090000"],
      { timeFrom: "09:00", timeTo: "10:00", timeZone: "Europe/Prague" },
    ],
    [
      "a vendor-prefixed zone name",
      ["DTSTART;TZID=/mozilla.org/20050126_1/Europe/Prague:20261118T090000"],
      { timeFrom: "09:00", timeTo: null, timeZone: "Europe/Prague" },
    ],
    [
      "an all-day Event over three days",
      ["DTSTART;VALUE=DATE:20261224", "DTEND;VALUE=DATE:20261227"],
      { date: "2026-12-24", endDate: "2026-12-26", timeFrom: null, timeTo: null, timeZone: null },
    ],
    ["an all-day Event without an end", ["DTSTART;VALUE=DATE:20261224"], { date: "2026-12-24", endDate: null }],
  ])("reads %s", (_name, eventLines, expected) => {
    expect(fieldsOf(resource(...eventLines))).toMatchObject(expected);
  });

  it("converts a zone only its VTIMEZONE defines into UTC", () => {
    const text = resource("DTSTART;TZID=W. Europe Standard Time:20260718T090000").replace(
      "PRODID:-//Test//EN",
      ["PRODID:-//Test//EN", ...WINDOWS_ZONE].join("\r\n"),
    );
    expect(fieldsOf(text)).toMatchObject({ date: "2026-07-18", timeFrom: "07:00", timeZone: "UTC" });
  });
});

describe("reading a CalDAV Event's alarm", () => {
  const start = "DTSTART:20261118T090000Z";
  it.each<[string, string[], number | null]>([
    ["the first display alarm", ["ACTION:AUDIO", "TRIGGER:-PT5M"], null],
    ["a display alarm 30 minutes before", ["ACTION:DISPLAY", "DESCRIPTION:x", "TRIGGER:-PT30M"], 30],
    ["a display alarm at the start", ["ACTION:DISPLAY", "DESCRIPTION:x", "TRIGGER:PT0S"], 0],
    ["an alarm related to the end", ["ACTION:DISPLAY", "DESCRIPTION:x", "TRIGGER;RELATED=END:-PT5M"], null],
    ["an absolute alarm", ["ACTION:DISPLAY", "DESCRIPTION:x", "TRIGGER;VALUE=DATE-TIME:20261118T080000Z"], null],
    ["an alarm after the start", ["ACTION:DISPLAY", "DESCRIPTION:x", "TRIGGER:PT5M"], null],
  ])("reads %s", (_name, alarm, minutes) => {
    const text = resource(start, "BEGIN:VALARM", ...alarm, "END:VALARM");
    expect(fieldsOf(text).alertMinutes).toBe(minutes);
  });

  it("takes the first display alarm after an audio one", () => {
    const text = resource(
      start,
      "BEGIN:VALARM",
      "ACTION:AUDIO",
      "TRIGGER:-PT5M",
      "END:VALARM",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "DESCRIPTION:x",
      "TRIGGER:-PT10M",
      "END:VALARM",
    );
    expect(fieldsOf(text).alertMinutes).toBe(10);
  });
});

describe("CalDAV resources the sync leaves out", () => {
  it.each([
    ["text that is no iCalendar object", "not a calendar"],
    ["a VEVENT without a UID", resource("DTSTART:20261118T090000Z").replace("UID:event-uid\r\n", "")],
    ["a VEVENT without a start", resource("SUMMARY:No start")],
    [
      "a task",
      ["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VTODO", "UID:t", "END:VTODO", "END:VCALENDAR", ""].join("\r\n"),
    ],
  ])("leaves out %s", (_name, text) => {
    expect(parseCalendarResource(text, ADDRESS)).toBeNull();
  });
});

describe("override remote ids", () => {
  it("round-trip and are never taken for a plain UID", () => {
    const id = overrideRemoteId("uid-1", "2026-11-25T09:00");
    expect(parseOverrideRemoteId(id)).toEqual(["uid-1", "2026-11-25T09:00"]);
    expect(parseOverrideRemoteId("uid-1")).toBeNull();
    expect(parseOverrideRemoteId("[not json")).toBeNull();
  });
});

describe("a generated VTIMEZONE", () => {
  function offsetHours(zone: ICAL.Component, isoLocal: string): number {
    const timezone = new ICAL.Timezone(zone);
    const time = ICAL.Time.fromDateTimeString(isoLocal);
    return timezone.utcOffset(time) / 3600;
  }

  /** `kind dtstart rrule-or-RDATE-count` per observance, in order. */
  function observances(vtimezone: ICAL.Component): string[] {
    return vtimezone.getAllSubcomponents().map((observance) => {
      const rule: unknown = observance.getFirstPropertyValue("rrule");
      const rdates = observance.getAllProperties("rdate").length;
      const start: unknown = observance.getFirstPropertyValue("dtstart");
      return `${observance.name} ${String(start)} ${rule instanceof ICAL.Recur ? rule.toString() : `${rdates} RDATE`}`;
    });
  }

  /**
   * Local wall times at which ical.js reading `vtimezone` and the zone itself must agree: noon of every day from
   * `fromYear` to `toYear`, and three hours either side of every offset change in that span.
   */
  function disagreements(zone: string, vtimezone: ICAL.Component, fromYear: number, toYear: number): string[] {
    const timezone = new ICAL.Timezone(vtimezone);
    const locals: DateTime[] = [];
    for (let day = DateTime.utc(fromYear, 1, 1, 12); day.year <= toYear; day = day.plus({ days: 1 })) {
      locals.push(day);
      const before = DateTime.fromObject({ year: day.year, month: day.month, day: day.day }, { zone });
      const after = before.plus({ days: 1 });
      if (before.offset === after.offset) continue;
      let low = before.toMillis();
      let high = after.toMillis();
      while (high - low > 60_000) {
        const middle = low + Math.floor((high - low) / 120_000) * 60_000;
        if (DateTime.fromMillis(middle, { zone }).offset === before.offset) low = middle;
        else high = middle;
      }
      locals.push(DateTime.fromMillis(high - 3 * 3_600_000 + before.offset * 60_000, { zone: "UTC" }));
      locals.push(DateTime.fromMillis(high + 3 * 3_600_000 + after.offset * 60_000, { zone: "UTC" }));
    }
    return locals.flatMap((local) => {
      const expected = DateTime.fromObject(
        { year: local.year, month: local.month, day: local.day, hour: local.hour, minute: local.minute },
        { zone },
      ).offset;
      const actual = timezone.utcOffset(ICAL.Time.fromDateTimeString(local.toFormat("yyyy-MM-dd'T'HH:mm:ss"))) / 60;
      return actual === expected ? [] : [`${local.toISO() ?? ""}: ${actual} instead of ${expected}`];
    });
  }

  it.each<[string, string, number]>([
    ["Europe/Prague", "2026-07-01T12:00:00", 2],
    ["Europe/Prague", "2026-12-01T12:00:00", 1],
    ["Europe/Prague", "2040-07-01T12:00:00", 2],
    ["America/New_York", "2026-07-01T12:00:00", -4],
    ["America/New_York", "2026-12-01T12:00:00", -5],
    ["Asia/Tokyo", "2026-07-01T12:00:00", 9],
  ])("gives %s the offset of %s", (zone, local, hours) => {
    expect(offsetHours(generateVtimezone(zone, 2026), local)).toBe(hours);
  });

  it.each<[string, number, string[]]>([
    [
      "Europe/Prague",
      2026,
      [
        "standard 2025-01-01T00:00:00 0 RDATE",
        "daylight 2025-03-30T02:00:00 FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
        "standard 2025-10-26T03:00:00 FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
      ],
    ],
    [
      "America/New_York",
      2026,
      [
        "standard 2025-01-01T00:00:00 0 RDATE",
        "daylight 2025-03-09T02:00:00 FREQ=YEARLY;BYMONTH=3;BYDAY=2SU",
        "standard 2025-11-02T02:00:00 FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
      ],
    ],
    [
      "Europe/Prague",
      2090,
      [
        "standard 2089-01-01T00:00:00 0 RDATE",
        "daylight 2089-03-27T02:00:00 FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
        "standard 2089-10-30T03:00:00 FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
      ],
    ],
    ["Asia/Kolkata", 2026, ["standard 2025-01-01T00:00:00 0 RDATE"]],
  ])("writes %s around %i as its yearly rule, or its one offset", (zone, year, expected) => {
    const vtimezone = generateVtimezone(zone, year);

    expect(observances(vtimezone)).toEqual(expected);
    expect(vtimezone.toString().split("\r\n").length).toBeLessThan(25);
    expect(disagreements(zone, vtimezone, year - 1, year + 30)).toEqual([]);
  });

  it("writes the changes of a zone that ended daylight saving time as dates, and its last offset holds after them", () => {
    // Mexico City kept standard time from 30 October 2022.
    const vtimezone = generateVtimezone("America/Mexico_City", 2023);

    expect(observances(vtimezone)).toEqual([
      "standard 2022-01-01T00:00:00 0 RDATE",
      "daylight 2022-04-03T02:00:00 1 RDATE",
      "standard 2022-10-30T02:00:00 1 RDATE",
    ]);
    expect(disagreements("America/Mexico_City", vtimezone, 2022, 2050)).toEqual([]);
  });

  it("writes the changes before a zone's new rule as dates and the new rule as an RRULE", () => {
    // Nuuk moved from UTC−3 to UTC−2 on 25 March 2023 and keeps daylight saving time at UTC−1 from 2024.
    const vtimezone = generateVtimezone("America/Nuuk", 2023);

    expect(observances(vtimezone).filter((line) => line.endsWith("RDATE")).length).toBeGreaterThan(0);
    expect(observances(vtimezone).filter((line) => line.includes("FREQ=YEARLY"))).toHaveLength(2);
    expect(disagreements("America/Nuuk", vtimezone, 2022, 2050)).toEqual([]);
  });

  it.each<[string, number]>([
    ["Asia/Jerusalem", 2026],
    ["Australia/Sydney", 2026],
    ["America/Santiago", 2026],
    ["Africa/Casablanca", 2026],
  ])("gives %s around %i the zone's offset at every change and around it", (zone, year) => {
    const vtimezone = generateVtimezone(zone, year);

    expect(disagreements(zone, vtimezone, year - 1, year + 11)).toEqual([]);
  });

  it("is written into a new resource with a zoned start, and only then", () => {
    const base: RemoteEventFields = {
      name: "Call",
      date: "2026-11-18",
      endDate: null,
      timeFrom: "09:00",
      timeTo: "10:00",
      timeZone: "America/New_York",
      recurrenceRule: null,
      exceptionDates: null,
      recurrenceId: null,
      place: null,
      description: null,
      url: null,
      alertMinutes: null,
    };
    expect(serializeNewResource("u1", base)).toContain("TZID:America/New_York");
    expect(serializeNewResource("u2", { ...base, timeZone: "UTC" })).not.toContain("BEGIN:VTIMEZONE");
    expect(serializeNewResource("u3", { ...base, timeFrom: null, timeTo: null })).not.toContain("BEGIN:VTIMEZONE");
  });
});

const ICLOUD_ORGANIZER = "ORGANIZER;CN=Daniel;EMAIL=daniel@example.test:/aODY2/principal/";
const ICLOUD_SELF = "ATTENDEE;CN=Me;EMAIL=me@example.test;PARTSTAT=ACCEPTED;ROLE=REQ-PARTICIPANT:/aMTUz/principal/";

describe("CalDAV participant addresses", () => {
  function eventOf(...lines: string[]) {
    const event = parseCalendarResource(
      resource("DTSTART:20261127T090000Z", "DTEND:20261127T100000Z", "SUMMARY:Review", ...lines),
      ADDRESS,
    )?.events[0];
    if (event === undefined) throw new Error("the resource did not parse");
    return event;
  }

  it("takes iCloud's EMAIL parameter for a principal path", () => {
    const event = eventOf(ICLOUD_ORGANIZER, ICLOUD_SELF);

    expect(event.organizer).toEqual({ email: "daniel@example.test", name: "Daniel", role: null, status: null });
    expect(event.attendees).toEqual([
      { email: "me@example.test", name: "Me", role: "REQ-PARTICIPANT", status: "ACCEPTED" },
    ]);
  });

  it("has no address for a principal path without EMAIL", () => {
    const event = eventOf("ATTENDEE;CN=Petr;PARTSTAT=DECLINED:/aNDEy/principal/");

    expect(event.attendees).toEqual([{ email: null, name: "Petr", role: null, status: "DECLINED" }]);
  });

  it("keeps a mailto address and prefers it to EMAIL", () => {
    const event = eventOf("ATTENDEE;CN=Jana;EMAIL=other@example.test:mailto:jana@example.test");

    expect(event.attendees[0]?.email).toBe("jana@example.test");
  });
});

describe("writing the account's PARTSTAT", () => {
  const OWN = new Set(["me@example.test"]);
  const SERIES = [
    "DTSTART;TZID=Europe/Prague:20261126T073000",
    "DTEND;TZID=Europe/Prague:20261126T090000",
    "RRULE:FREQ=WEEKLY",
    "EXDATE;TZID=Europe/Prague:20261217T073000",
    "SUMMARY:Gym",
    ICLOUD_ORGANIZER,
    ICLOUD_SELF,
    "ATTENDEE;CN=Petr;EMAIL=petr@example.test;PARTSTAT=ACCEPTED:/aNDEy/principal/",
  ];

  function withOverride(text: string): string {
    return text.replace(
      "END:VCALENDAR",
      [
        "BEGIN:VEVENT",
        "UID:event-uid",
        "DTSTAMP:20261101T000000Z",
        "RECURRENCE-ID;TZID=Europe/Prague:20261203T073000",
        "DTSTART;TZID=Europe/Prague:20261203T080000",
        "DTEND;TZID=Europe/Prague:20261203T093000",
        "SUMMARY:Gym late",
        ICLOUD_ORGANIZER,
        ICLOUD_SELF,
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
    );
  }

  function selfStatuses(text: string) {
    const parsed = parseCalendarResource(text, ADDRESS);
    return (parsed?.events ?? []).map((event) => ({
      recurrenceId: event.fields.recurrenceId,
      self: event.attendees.find((attendee) => attendee.email === "me@example.test")?.status ?? null,
      others: event.attendees.filter((attendee) => attendee.email !== "me@example.test").map((a) => a.status),
    }));
  }

  it("finds the account's attendee through EMAIL in the series and every override", () => {
    const text = setAttendeeParticipation(withOverride(resource(...SERIES)), OWN, "DECLINED");

    expect(text).not.toBeNull();
    expect(selfStatuses(text ?? "")).toEqual([
      { recurrenceId: null, self: "DECLINED", others: ["ACCEPTED"] },
      { recurrenceId: "2026-12-03T07:30", self: "DECLINED", others: [] },
    ]);
  });

  it("answers only the override of an occurrence that has one", () => {
    const text = setAttendeeParticipation(withOverride(resource(...SERIES)), OWN, "TENTATIVE", "2026-12-03T07:30");

    expect(selfStatuses(text ?? "")).toEqual([
      { recurrenceId: null, self: "ACCEPTED", others: ["ACCEPTED"] },
      { recurrenceId: "2026-12-03T07:30", self: "TENTATIVE", others: [] },
    ]);
  });

  it("adds the override of an occurrence that has none, with the master's attendees and duration", () => {
    const text = setAttendeeParticipation(resource(...SERIES), OWN, "DECLINED", "2026-12-10T07:30");
    const events = parseCalendarResource(text ?? "", ADDRESS)?.events ?? [];

    expect(selfStatuses(text ?? "")).toEqual([
      { recurrenceId: null, self: "ACCEPTED", others: ["ACCEPTED"] },
      { recurrenceId: "2026-12-10T07:30", self: "DECLINED", others: ["ACCEPTED"] },
    ]);
    expect(events[1]?.fields).toMatchObject({
      name: "Gym",
      date: "2026-12-10",
      timeFrom: "07:30",
      timeTo: "09:00",
      timeZone: "Europe/Prague",
      recurrenceRule: null,
      exceptionDates: null,
    });
    expect(events[1]?.organizer?.email).toBe("daniel@example.test");
  });

  it("refuses an occurrence the series excludes, and answers nothing without the account's attendee", () => {
    expect(() => setAttendeeParticipation(resource(...SERIES), OWN, "ACCEPTED", "2026-12-17T07:30")).toThrow(
      CalendarSyncWriteUnsupportedError,
    );
    expect(setAttendeeParticipation(resource(...SERIES), new Set(["x@example.test"]), "ACCEPTED")).toBeNull();
  });
});

describe("changing the attendees of a CalDAV resource", () => {
  const OWN_SERIES = [
    "DTSTART;TZID=Europe/Prague:20261126T073000",
    "DTEND;TZID=Europe/Prague:20261126T090000",
    "RRULE:FREQ=WEEKLY",
    "EXDATE;TZID=Europe/Prague:20261217T073000",
    "SUMMARY:Gym",
    "ORGANIZER;CN=Me;EMAIL=me@example.test:/aMTUz/principal/",
    "ATTENDEE;CN=Petr;EMAIL=petr@example.test;PARTSTAT=ACCEPTED:/aNDEy/principal/",
  ];
  const OVERRIDE = [
    "BEGIN:VEVENT",
    "UID:event-uid",
    "DTSTAMP:20261101T000000Z",
    "RECURRENCE-ID;TZID=Europe/Prague:20261203T073000",
    "DTSTART;TZID=Europe/Prague:20261203T080000",
    "DTEND;TZID=Europe/Prague:20261203T093000",
    "SUMMARY:Gym late",
    "ORGANIZER;CN=Me;EMAIL=me@example.test:/aMTUz/principal/",
    "ATTENDEE;CN=Petr;EMAIL=petr@example.test;PARTSTAT=ACCEPTED:/aNDEy/principal/",
    "END:VEVENT",
  ];
  const withOverride = (text: string) => text.replace("END:VCALENDAR", [...OVERRIDE, "END:VCALENDAR"].join("\r\n"));
  const ANNA = { email: "anna@example.test", name: "Anna" };
  const change = (overrides: Partial<Parameters<typeof changeAttendeeList>[1]> = {}) => ({
    add: [] as { email: string; name: string | null }[],
    remove: [] as string[],
    organizer: "me@example.test",
    recurrenceId: null,
    ...overrides,
  });

  function attendeesOf(text: string) {
    return (parseCalendarResource(text, ADDRESS)?.events ?? []).map((event) => ({
      recurrenceId: event.fields.recurrenceId,
      organizer: event.organizer?.email ?? null,
      attendees: event.attendees.map((attendee) => `${attendee.email ?? "?"}:${attendee.status ?? "?"}`),
    }));
  }

  it("invites to the master and every override, as a required attendee asked to answer", () => {
    const text = changeAttendeeList(withOverride(resource(...OWN_SERIES)), change({ add: [ANNA] })) ?? "";

    expect(attendeesOf(text)).toEqual([
      {
        recurrenceId: null,
        organizer: "me@example.test",
        attendees: ["petr@example.test:ACCEPTED", "anna@example.test:NEEDS-ACTION"],
      },
      {
        recurrenceId: "2026-12-03T07:30",
        organizer: "me@example.test",
        attendees: ["petr@example.test:ACCEPTED", "anna@example.test:NEEDS-ACTION"],
      },
    ]);
    expect(text.replaceAll("\r\n ", "")).toContain(
      "ATTENDEE;CN=Anna;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:anna@example.test",
    );
  });

  it("invites to one occurrence only, adding its override when it has none", () => {
    const text = changeAttendeeList(resource(...OWN_SERIES), change({ add: [ANNA], recurrenceId: "2026-12-10T07:30" }));

    expect(attendeesOf(text ?? "")).toEqual([
      { recurrenceId: null, organizer: "me@example.test", attendees: ["petr@example.test:ACCEPTED"] },
      {
        recurrenceId: "2026-12-10T07:30",
        organizer: "me@example.test",
        attendees: ["petr@example.test:ACCEPTED", "anna@example.test:NEEDS-ACTION"],
      },
    ]);
  });

  it("removes an attendee found through EMAIL from every targeted component", () => {
    const text = changeAttendeeList(withOverride(resource(...OWN_SERIES)), change({ remove: ["PETR@example.test"] }));

    expect(attendeesOf(text ?? "").map((event) => event.attendees)).toEqual([[], []]);
  });

  it("does not invite an address twice and reports no change", () => {
    expect(
      changeAttendeeList(resource(...OWN_SERIES), change({ add: [{ email: "petr@example.test", name: null }] })),
    ).toBeNull();
    expect(changeAttendeeList(resource(...OWN_SERIES), change({ remove: ["nobody@example.test"] }))).toBeNull();
  });

  it("makes the account the organizer of an Event that has none", () => {
    const own = resource("DTSTART:20261201T100000Z", "DTEND:20261201T110000Z", "SUMMARY:Lunch");
    const text = changeAttendeeList(own, change({ add: [{ email: "anna@example.test", name: null }] })) ?? "";

    expect(attendeesOf(text)).toEqual([
      { recurrenceId: null, organizer: "me@example.test", attendees: ["anna@example.test:NEEDS-ACTION"] },
    ]);
    expect(text).toContain("ORGANIZER:mailto:me@example.test");
  });

  it("refuses an occurrence the series excludes", () => {
    expect(() =>
      changeAttendeeList(resource(...OWN_SERIES), change({ add: [ANNA], recurrenceId: "2026-12-17T07:30" })),
    ).toThrow(CalendarSyncWriteUnsupportedError);
  });
});

describe("writing the schedule of a series with lines the Events model does not hold", () => {
  // In winter luxon takes a wall clock time that the clock change repeats for the second of the two.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T09:00:00Z") });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const RULE = "RRULE:FREQ=WEEKLY;BYDAY=WE";
  const OTHERS = [
    "RRULE:FREQ=MONTHLY;BYDAY=1FR",
    "EXRULE:FREQ=MONTHLY;BYMONTHDAY=25",
    "RDATE:20261205T140000Z,20261212T140000Z",
  ];
  const TIMES = ["DTSTART:20261202T090000Z", "DTEND:20261202T100000Z"];
  const SERIES = resource(...TIMES, RULE, ...OTHERS);

  const write = (text: string, change: Partial<RemoteEventFields>) =>
    updateResource(text, { ...fieldsOf(text), ...change }).text;
  const linesOf = (text: string, ...names: string[]) =>
    text.split("\r\n").filter((line) => names.some((name) => new RegExp(`^${name}[;:]`).test(line)));
  const rulesOf = (text: string) => linesOf(text, "RRULE", "EXRULE", "RDATE");
  /** `text` with an override of the occurrence at `start`, a line's end such as `:20261205T140000Z`. */
  const withOverride = (text: string, start: string, ...lines: string[]) =>
    text.replace(
      "END:VCALENDAR",
      ["BEGIN:VEVENT", "UID:event-uid", `RECURRENCE-ID${start}`, `DTSTART${start}`, ...lines, "END:VEVENT"]
        .concat("END:VCALENDAR")
        .join("\r\n"),
    );

  it("keeps them in their order over two changes of the excluded days", () => {
    const first = write(SERIES, { exceptionDates: ["2026-12-09T09:00"] });
    const second = write(first, { exceptionDates: ["2026-12-09T09:00", "2026-12-16T09:00"] });

    expect(rulesOf(first)).toEqual([RULE, ...OTHERS]);
    expect(rulesOf(second)).toEqual([RULE, ...OTHERS]);
    expect(linesOf(second, "EXDATE")).toEqual(["EXDATE:20261209T090000Z,20261216T090000Z"]);
    expect(fieldsOf(second).recurrenceRule).toBe("FREQ=WEEKLY;BYDAY=WE");
  });

  it("replaces the first rule in its place", () => {
    const changed = write(SERIES, { recurrenceRule: "FREQ=WEEKLY;BYDAY=TH" });

    expect(rulesOf(changed)).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=TH", ...OTHERS]);
    expect(fieldsOf(changed).recurrenceRule).toBe("FREQ=WEEKLY;BYDAY=TH");
  });

  it("removes every rule when the Event has none", () => {
    expect(rulesOf(write(SERIES, { recurrenceRule: null }))).toEqual(OTHERS.slice(1));
  });

  describe.each<{ written: string; times?: string[]; start: string; line: string; left: string; allDay?: true }>([
    {
      written: "in UTC",
      start: ":20261205T140000Z",
      line: "RDATE:20261205T140000Z,20261212T140000Z",
      left: "RDATE:20261212T140000Z",
    },
    {
      written: "in another zone than its exclusion",
      start: ";TZID=Europe/Prague:20261205T150000",
      line: "RDATE;TZID=America/New_York:20261205T090000,20261212T090000",
      left: "RDATE;TZID=America/New_York:20261212T090000",
    },
    {
      written: "as a period",
      start: ":20261205T140000Z",
      line: "RDATE;VALUE=PERIOD:20261205T140000Z/PT1H,20261212T140000Z/PT1H",
      left: "RDATE;VALUE=PERIOD:20261212T140000Z/PT1H",
    },
    {
      written: "as a day",
      times: ["DTSTART;VALUE=DATE:20261202", "DTEND;VALUE=DATE:20261203"],
      start: ";VALUE=DATE:20261205",
      line: "RDATE;VALUE=DATE:20261205,20261212",
      left: "RDATE;VALUE=DATE:20261212",
      allDay: true,
    },
  ])("an extra date $written", ({ times = TIMES, start, line, left, allDay }) => {
    const text = resource(...times, RULE, line);
    const byExdate = resource(...times, RULE, line, `EXDATE${start}`);
    const day = allDay ? "2026-12-05" : "2026-12-05T14:00";
    const moved = { timeFrom: "10:00", timeTo: "11:00", timeZone: "UTC", exceptionDates: ["2026-12-05T10:00"] };

    it.each([
      { by: "an EXDATE value", cancelled: byExdate },
      { by: "a cancelled override", cancelled: withOverride(text, start, "STATUS:CANCELLED") },
    ])("excluded by $by goes at another start time, and stays excluded after another length", ({ cancelled }) => {
      expect(fieldsOf(cancelled).exceptionDates).toEqual([day]);

      const later = write(cancelled, moved);
      expect(linesOf(later, "RDATE", "EXDATE", "RECURRENCE-ID")).toEqual([left, "EXDATE:20261205T100000Z"]);

      const longer = write(cancelled, { endDate: "2026-12-03" });
      expect(linesOf(longer, "RDATE")).toEqual([line]);
      expect(fieldsOf(longer).exceptionDates).toEqual([day]);
    });

    it("stays when it has a live override as well as an EXDATE", () => {
      const later = write(withOverride(byExdate, start, "SUMMARY:Extra"), moved);

      expect(linesOf(later, "RDATE", "SUMMARY")).toEqual([line, "SUMMARY:Extra"]);
    });
  });

  it.each([
    {
      what: "a zoned one at the wall clock of a floating exclusion",
      start: ":20261202T140000",
      lines: ["RDATE:20261209T140000Z", "EXDATE:20261209T140000"],
    },
    {
      what: "one in the second hour of a clock change whose first hour is excluded",
      start: ";TZID=Europe/Prague:20261018T023000",
      lines: ["RDATE:20261025T013000Z", "EXDATE:20261025T003000Z"],
    },
    {
      what: "one in that second hour, with the exclusion as wall clock",
      start: ";TZID=Europe/Prague:20261018T023000",
      lines: ["RDATE:20261025T013000Z", "EXDATE;TZID=Europe/Prague:20261025T023000"],
    },
    {
      what: "one half a minute after an exclusion",
      start: ":20261202T140000Z",
      lines: ["RDATE:20261209T140030Z", "EXDATE:20261209T140000Z"],
    },
    {
      what: "one half a minute after an exclusion, both floating",
      start: ":20261202T140000",
      lines: ["RDATE:20261209T140030", "EXDATE:20261209T140000"],
    },
  ])("keeps an extra date that only looks excluded: $what", ({ start, lines }) => {
    const text = resource(`DTSTART${start}`, "RRULE:FREQ=WEEKLY", ...lines);
    const [day = ""] = fieldsOf(text).exceptionDates ?? [];
    const exceptionDates = [`${day.slice(0, 10)}T10:00`];

    const later = write(text, { timeFrom: "10:00", timeZone: "Europe/Prague", exceptionDates });

    expect(linesOf(later, "EXDATE").at(-1)).toBe(
      `EXDATE;TZID=Europe/Prague:${day.slice(0, 10).replaceAll("-", "")}T100000`,
    );
    expect(linesOf(later, "RDATE")).toContain(lines[0]);
  });

  it("removes a floating extra date with its floating exclusion, also when the series gets a zone", () => {
    const text = resource("DTSTART:20261202T140000", RULE, "RDATE:20261209T150000", "EXDATE:20261209T150000");
    const zoned = write(text, { timeZone: "Europe/Prague" });

    expect(linesOf(zoned, "EXDATE")).toEqual(["EXDATE;TZID=Europe/Prague:20261209T150000"]);
    expect(linesOf(zoned, "RDATE")).toContain("RDATE:20261209T150000");
    expect(linesOf(write(text, { timeFrom: "10:00", exceptionDates: ["2026-12-09T10:00"] }), "RDATE")).toEqual([]);
  });

  it("does not leave an empty line of extra dates", () => {
    const text = resource(...TIMES, RULE, "RDATE:20261205T140000Z", "EXDATE:20261205T140000Z");

    expect(linesOf(write(text, { exceptionDates: null }), "RDATE", "EXDATE")).toEqual([]);
  });
});
