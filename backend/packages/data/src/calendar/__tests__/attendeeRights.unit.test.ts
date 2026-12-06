import { describe, expect, it } from "vitest";
import type { RemoteParticipant } from "../sync/adapter.js";
import { attendeeRights } from "../sync/attendeeRights.js";

const person = (email: string): RemoteParticipant => ({ email, name: null, role: null, status: null });
const ME = person("me@example.test");
const OLGA = person("olga@example.test");

describe("attendeeRights", () => {
  const base = {
    organizer: OLGA,
    attendees: [ME],
    guestsCanInviteOthers: undefined,
    ownAddresses: ["me@example.test"],
    syncMode: "imap" as const,
    readOnly: false,
  };

  it.each([
    ["the account organizes", { organizer: ME }, { asGuest: false, canInvite: true, canRemove: true }],
    [
      "the Event has no organizer",
      { organizer: null, attendees: [] },
      { asGuest: false, canInvite: true, canRemove: true },
    ],
    ["a guest on CalDAV", {}, { asGuest: true, canInvite: false, canRemove: false }],
    [
      "a guest on Google by default",
      { syncMode: "gmail_api" as const, guestsCanInviteOthers: null },
      { asGuest: true, canInvite: true, canRemove: false },
    ],
    [
      "a guest on Google allowed",
      { syncMode: "gmail_api" as const, guestsCanInviteOthers: true },
      { asGuest: true, canInvite: true, canRemove: false },
    ],
    [
      "a guest on Google refused",
      { syncMode: "gmail_api" as const, guestsCanInviteOthers: false },
      { asGuest: true, canInvite: false, canRemove: false },
    ],
    ["a guest on Microsoft", { syncMode: "graph_api" as const }, { asGuest: true, canInvite: true, canRemove: false }],
    [
      "no attendee of someone else's Event",
      { syncMode: "graph_api" as const, attendees: [] },
      { asGuest: true, canInvite: false, canRemove: false },
    ],
    [
      "the organizer of a read-only calendar",
      { organizer: ME, readOnly: true },
      { asGuest: false, canInvite: false, canRemove: false },
    ],
    [
      "an organizer without an address",
      { organizer: null, ownAddresses: [] },
      { asGuest: false, canInvite: false, canRemove: true },
    ],
  ])("%s", (_name, overrides, expected) => {
    expect(attendeeRights({ ...base, ...overrides })).toEqual(expected);
  });
});
