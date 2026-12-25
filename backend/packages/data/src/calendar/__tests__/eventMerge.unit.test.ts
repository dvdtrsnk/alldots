import { describe, expect, it } from "vitest";
import type { RemoteEventFields } from "../sync/adapter.js";
import { mergeBoundEventFields, mergeEventFields } from "../sync/eventMerge.js";
import { remoteFields } from "../../testSupport/fakeCalendarSyncAdapter.js";

// The three-way merge of a series' `exceptionDates`: by day, against what the provider last had.

const WEEKLY = "FREQ=WEEKLY;BYDAY=WE";
const TUESDAYS = "FREQ=WEEKLY;BYDAY=TU";

const series = (fields: Partial<RemoteEventFields>): RemoteEventFields =>
  remoteFields({ name: "Weekly", date: "2026-12-02", timeFrom: "09:00", recurrenceRule: WEEKLY, ...fields });

interface MergeCase {
  title: string;
  base: Partial<RemoteEventFields>;
  local: Partial<RemoteEventFields>;
  remote: Partial<RemoteEventFields>;
  merged: string[] | null;
  overwritten?: string[];
}

const CASES: MergeCase[] = [
  {
    title: "a day cancelled here, one the provider cancelled and one it took off its list",
    base: { exceptionDates: ["2026-12-16T09:00"] },
    local: { exceptionDates: ["2026-12-09T09:00", "2026-12-16T09:00"] },
    remote: { exceptionDates: ["2026-12-02T09:00"] },
    merged: ["2026-12-02T09:00", "2026-12-09T09:00"],
  },
  {
    title: "a day cancelled here while the provider changed another field",
    base: {},
    local: { exceptionDates: ["2026-12-09T09:00"] },
    remote: { name: "Renamed" },
    merged: ["2026-12-09T09:00"],
  },
  {
    title: "a day the provider cancelled while another field changed here",
    base: {},
    local: { place: "Room B" },
    remote: { exceptionDates: ["2026-12-09T09:00"] },
    merged: ["2026-12-09T09:00"],
  },
  {
    title: "the same day cancelled on both sides",
    base: {},
    local: { exceptionDates: ["2026-12-09T09:00"] },
    remote: { exceptionDates: ["2026-12-09T09:00"] },
    merged: ["2026-12-09T09:00"],
  },
  {
    title: "the only day taken off here",
    base: { exceptionDates: ["2026-12-09T09:00"] },
    local: {},
    remote: { name: "Renamed", exceptionDates: ["2026-12-09T09:00"] },
    merged: null,
  },
  {
    title: "a start time moved here",
    base: { exceptionDates: ["2026-12-16T09:00"] },
    local: { timeFrom: "10:00", exceptionDates: ["2026-12-09T10:00", "2026-12-16T10:00"] },
    remote: { exceptionDates: ["2026-12-02T09:00", "2026-12-16T09:00"] },
    merged: ["2026-12-02T10:00", "2026-12-09T10:00", "2026-12-16T10:00"],
  },
  {
    title: "a start time moved by the provider",
    base: { exceptionDates: ["2026-12-16T09:00"] },
    local: { exceptionDates: ["2026-12-09T09:00", "2026-12-16T09:00"] },
    remote: { timeFrom: "11:00", exceptionDates: ["2026-12-16T11:00"] },
    merged: ["2026-12-09T11:00", "2026-12-16T11:00"],
  },
  {
    title: "a start time moved on both sides",
    base: {},
    local: { timeFrom: "10:00", exceptionDates: ["2026-12-09T10:00"] },
    remote: { timeFrom: "11:00", exceptionDates: ["2026-12-02T11:00"] },
    merged: ["2026-12-02T11:00", "2026-12-09T11:00"],
    overwritten: ["timeFrom"],
  },
  {
    title: "a series made all-day by the provider",
    base: {},
    local: { exceptionDates: ["2026-12-09T09:00"] },
    remote: { timeFrom: null },
    merged: ["2026-12-09"],
  },
  {
    title: "a rule changed by the provider alone",
    base: {},
    local: { exceptionDates: ["2026-12-09T09:00"] },
    remote: { recurrenceRule: TUESDAYS, exceptionDates: ["2026-12-08T09:00"] },
    merged: ["2026-12-08T09:00", "2026-12-09T09:00"],
  },
  {
    title: "a rule changed on both sides",
    base: { exceptionDates: ["2026-12-16T09:00"] },
    local: { recurrenceRule: "FREQ=WEEKLY;BYDAY=TH", exceptionDates: ["2026-12-10T09:00"] },
    remote: { recurrenceRule: TUESDAYS, exceptionDates: ["2026-12-08T09:00"] },
    merged: ["2026-12-08T09:00"],
    overwritten: ["recurrenceRule"],
  },
  {
    title: "a series the provider made a single event",
    base: {},
    local: { exceptionDates: ["2026-12-09T09:00"] },
    remote: { recurrenceRule: null },
    merged: null,
  },
];

describe.each([
  { of: "a personal Event", merge: mergeEventFields },
  { of: "a bound space Event", merge: mergeBoundEventFields },
])("the merged exception dates of $of", ({ merge }) => {
  it.each(CASES)("keep the days of both sides after $title", ({ base, local, remote, merged, overwritten = [] }) => {
    const result = merge({ ...series(base) }, series(local), series(remote));

    expect(result.fields.exceptionDates).toEqual(merged);
    expect(result.overwritten).toEqual(overwritten);
  });
});

describe("an exclusion of a copy that starts at another time, at the space's own start", () => {
  it.each([
    { space: null, what: "an empty list" },
    { space: ["2026-12-16T09:00"], what: "another cancelled day" },
  ])("is dropped, not read as the space's regular day, beside $what", ({ space }) => {
    const base = series({ timeFrom: "10:00", exceptionDates: null });
    const local = series({ exceptionDates: space });
    const remote = series({ timeFrom: "10:00", exceptionDates: ["2026-12-09T09:00"] });

    const result = mergeBoundEventFields({ ...base }, local, remote);

    expect(result.fields.exceptionDates).toEqual(space);
  });
});

describe("a list that is full", () => {
  it("gives up its oldest day for one cancelled here", () => {
    const day = (index: number): string => new Date(Date.UTC(2020, 0, 1 + index)).toISOString().slice(0, 10) + "T09:00";
    const full = Array.from({ length: 1000 }, (_, index) => day(index));

    const { fields } = mergeEventFields(
      { ...series({}) },
      series({ exceptionDates: ["2026-12-09T09:00"] }),
      series({ exceptionDates: full }),
    );

    expect(fields.exceptionDates).toEqual([...full.slice(1), "2026-12-09T09:00"]);
  });
});
