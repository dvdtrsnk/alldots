import type { Pool } from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { linesOf, movedDay, syncedCalDavSeries, WEEKLY, type SeriesPlace } from "./calDavSeries.js";

// What a write of one day of a CalDAV series, or of the series, keeps of the rest of the resource: the same for a
// personal series and for one attached to a space.

const DAY = "2026-12-09";
const OTHER_DAY = "2026-12-16";
const START = `${DAY}T09:00`;

const PEOPLE = [
  "ORGANIZER;CN=Me:mailto:me@example.test",
  "ATTENDEE;CN=Me;PARTSTAT=ACCEPTED:mailto:me@example.test",
  "ATTENDEE;CN=Guest;ROLE=REQ-PARTICIPANT;PARTSTAT=TENTATIVE:mailto:guest@example.test",
];
const WITH_GUESTS = [...WEEKLY, ...PEOPLE];
const GUESTS = [{ email: "me@example.test" }, { email: "guest@example.test", status: "TENTATIVE" }];

/** The member's move of the day in their calendar app, with a note. */
const MOVED = movedDay(DAY, "DESCRIPTION:Moved for the dentist");

export function describeDaysOfCalDavSeries(place: SeriesPlace, pools: () => { admin: Pool; pool: Pool }): void {
  type Series = Awaited<ReturnType<typeof syncedCalDavSeries>>;
  let series: Series | null = null;

  async function synced(options: Parameters<typeof syncedCalDavSeries>[3] = {}): Promise<Series> {
    const { admin, pool } = pools();
    series = await syncedCalDavSeries(admin, pool, place, options);
    return series;
  }

  afterEach(async () => {
    await series?.close();
    series = null;
  });

  const peopleOf = (vevent: string[] | undefined) => linesOf(vevent, "ORGANIZER", "ATTENDEE").sort();

  /** The day is with the series' guests at the provider, and in the snapshot after the next pass. */
  async function expectGuests(s: Series, dayId: string): Promise<void> {
    expect(s.vevents()).toHaveLength(2);
    expect(peopleOf(s.day(DAY))).toEqual([...PEOPLE].sort());
    expect(peopleOf(s.vevents()[0])).toEqual([...PEOPLE].sort());
    expect(await s.pass()).toMatchObject({ kind: "applied" });
    expect((await s.state(dayId)).base_snapshot).toMatchObject({
      organizer: { email: "me@example.test" },
      attendees: GUESTS,
    });
  }

  describe(`the guests of one day of a CalDAV series (${place})`, () => {
    it.each([
      { what: "renamed", patch: { name: "Retro" }, line: "SUMMARY:Retro" },
      {
        what: "moved",
        patch: { timeFrom: "14:00", timeTo: "14:30" },
        line: "DTSTART;TZID=Europe/Prague:20261209T140000",
      },
    ])("stay when the day is $what", async ({ patch, line }) => {
      const s = await synced({ vevents: [WITH_GUESTS] });
      const dayId = await s.open(DAY);
      await s.edit(dayId, patch);

      expect(await s.push(dayId)).toMatchObject({ kind: "sent" });

      expect(s.day(DAY)).toContain(line);
      await expectGuests(s, dayId);
    });

    it("stay when the day is cancelled and restored", async () => {
      const s = await synced({ vevents: [WITH_GUESTS] });
      const dayId = await s.open(DAY);
      await s.trash(dayId);
      expect(await s.push(dayId)).toEqual({ kind: "sent", operation: "delete" });
      expect(await s.pass()).toMatchObject({ kind: "applied" });
      expect(s.vevents()).toHaveLength(1);
      expect(linesOf(s.vevents()[0], "EXDATE")).toEqual(["EXDATE;TZID=Europe/Prague:20261209T090000"]);

      await s.restore(dayId);
      expect(await s.push(dayId)).toMatchObject({ kind: "sent" });

      expect(linesOf(s.day(DAY), "DTSTART")).toEqual(["DTSTART;TZID=Europe/Prague:20261209T090000"]);
      await expectGuests(s, dayId);
      expect(await s.worlds.stored(dayId)).toMatchObject({ deleted: false });
    });
  });

  describe.each([{ syncToken: true }, { syncToken: false }])(
    `a day of a CalDAV series the member moved at the provider before the series was pushed (${place}, sync token: $syncToken)`,
    ({ syncToken }) => {
      /** The day opened here and moved there, then the series renamed here and pushed, all before the next pass. */
      async function pushedSeries() {
        const s = await synced({ syncToken });
        const dayId = await s.open(DAY);
        const { etag: read } = await s.state(s.seriesId);
        s.put(WEEKLY, MOVED);
        await s.edit(s.seriesId, { name: "Weekly review" });
        expect(await s.push(s.seriesId)).toEqual({ kind: "merged", overwritten: [] });
        expect(linesOf(s.vevents()[0], "SUMMARY")).toEqual(["SUMMARY:Weekly review"]);
        const state = await s.state(s.seriesId);
        expect(state).toMatchObject({ etag: read, base_snapshot: { fields: { name: "Weekly review" } } });
        expect(state.base_snapshot).not.toHaveProperty("hasUnreadOverrides");
        return { s, dayId };
      }

      it("keeps the move when another field of the day is changed here and pushed", async () => {
        const { s, dayId } = await pushedSeries();
        await s.edit(dayId, { place: "Room B" });

        expect(await s.push(dayId)).toEqual({ kind: "waiting", code: "seriesChanged" });
        expect(linesOf(s.day(DAY), "DTSTART", "LOCATION", "DESCRIPTION").sort()).toEqual(
          linesOf(MOVED, "DTSTART", "LOCATION", "DESCRIPTION").sort(),
        );
        expect(await s.pass()).toMatchObject({ kind: "applied" });
        expect(await s.push(dayId)).toEqual({ kind: "merged", overwritten: [] });

        const both = { timeFrom: "15:00", timeTo: "15:30", place: "Room B", description: "Moved for the dentist" };
        expect(await s.properties(dayId)).toMatchObject(both);
        expect(linesOf(s.day(DAY), "DTSTART", "LOCATION", "DESCRIPTION").sort()).toEqual([
          "DESCRIPTION:Moved for the dentist",
          "DTSTART;TZID=Europe/Prague:20261209T150000",
          "LOCATION:Room B",
        ]);
        expect(await s.pass()).toMatchObject({ kind: "applied" });
        expect(await s.properties(dayId)).toMatchObject(both);
        expect(await s.told()).toBe(0);
      });

      it("brings the move with the next pass", async () => {
        const { s, dayId } = await pushedSeries();

        expect(await s.pass()).toMatchObject({ kind: "applied" });

        expect(await s.properties(dayId)).toMatchObject({ timeFrom: "15:00", description: "Moved for the dentist" });
        expect((await s.state(s.seriesId)).etag).toBe(s.etag());
      });

      it("keeps the version a pass read meanwhile, and the days it brought", async () => {
        const s = await synced({ syncToken });
        const dayId = await s.open(DAY);
        s.put(WEEKLY, MOVED);
        const read = s.etag();
        await s.edit(s.seriesId, { name: "Weekly review" });
        s.afterNextRead(() => s.pass());

        expect(await s.push(s.seriesId)).toEqual({ kind: "merged", overwritten: [] });

        expect(s.etag()).not.toBe(read);
        expect((await s.state(s.seriesId)).etag).toBe(read);
        expect(await s.properties(dayId)).toMatchObject({ timeFrom: "15:00" });
        expect(await s.pass()).toMatchObject({ kind: "applied" });
        expect((await s.state(s.seriesId)).etag).toBe(s.etag());
      });

      it.each([
        { what: "had nothing to write", name: "Weekly review", isRefused: false, kind: "merged" },
        { what: "was refused", name: "Weekly", isRefused: true, kind: "conflict" },
      ])("is read by the next pass when the merge of the series $what", async ({ name, isRefused, kind }) => {
        const s = await synced({ syncToken });
        const dayId = await s.open(DAY);
        const { etag: read } = await s.state(s.seriesId);
        const renamed = WEEKLY.map((line) => (line === "SUMMARY:Weekly" ? `SUMMARY:${name}` : line));
        s.put(renamed, MOVED);
        const there = s.etag();
        await s.edit(s.seriesId, { name: "Weekly review" });
        s.afterNextRead(async () => {
          s.server.refuseNextWrite = isRefused;
        });

        expect(await s.push(s.seriesId)).toMatchObject({ kind });

        expect(s.etag()).toBe(there);
        expect(await s.state(s.seriesId)).toMatchObject({ etag: read, base_snapshot: { fields: { name } } });
        expect(await s.pass()).toMatchObject({ kind: "applied" });
        expect(await s.properties(dayId)).toMatchObject({ timeFrom: "15:00" });
      });

      it("makes the cancellation of another day wait for that pass before it is sent", async () => {
        const { s } = await pushedSeries();
        const otherId = await s.open(OTHER_DAY);
        await s.trash(otherId);

        expect(await s.push(otherId)).toEqual({ kind: "waiting", code: "seriesChanged" });
        expect(linesOf(s.vevents()[0], "EXDATE")).toEqual([]);
        expect(await s.pass()).toMatchObject({ kind: "applied" });
        expect(await s.push(otherId)).toEqual({ kind: "sent", operation: "delete" });

        expect(linesOf(s.vevents()[0], "EXDATE")).toEqual(["EXDATE;TZID=Europe/Prague:20261216T090000"]);
        expect(linesOf(s.day(DAY), "DTSTART")).toEqual(["DTSTART;TZID=Europe/Prague:20261209T150000"]);
      });

      it("sends a second change of the series before that pass and tells nobody twice", async () => {
        const s = await synced({ syncToken });
        const dayId = await s.open(DAY);
        s.put(
          WEEKLY.map((line) => line.replace("SUMMARY:Weekly", "SUMMARY:Stand-up")),
          MOVED,
        );
        await s.edit(s.seriesId, { name: "Weekly review" });
        expect(await s.push(s.seriesId)).toEqual({ kind: "merged", overwritten: ["name"] });
        expect(await s.told()).toBe(1);

        await s.edit(s.seriesId, { place: "Room C" });
        expect(await s.push(s.seriesId)).toEqual({ kind: "merged", overwritten: [] });

        expect(linesOf(s.vevents()[0], "LOCATION")).toEqual(["LOCATION:Room C"]);
        expect(await s.told()).toBe(1);
        expect(await s.pass()).toMatchObject({ kind: "applied" });
        expect(await s.properties(s.seriesId)).toMatchObject({ place: "Room C" });
        expect(await s.properties(dayId)).toMatchObject({ timeFrom: "15:00" });
        expect((await s.state(s.seriesId)).etag).toBe(s.etag());
        expect(await s.told()).toBe(1);
      });

      it("is not awaited when the resource holds no changed day", async () => {
        const s = await synced({ syncToken });
        s.put(WEEKLY.map((line) => line.replace("Room A", "Room 9")));
        await s.edit(s.seriesId, { name: "Weekly review" });

        expect(await s.push(s.seriesId)).toEqual({ kind: "merged", overwritten: [] });

        expect(await s.state(s.seriesId)).toMatchObject({
          etag: s.etag(),
          base_snapshot: { fields: { name: "Weekly review", place: "Room 9" } },
        });
        const before = s.server.requests.length;
        expect(await s.pass()).toMatchObject({ kind: "applied", changed: [] });
        const reads = s.server.requests
          .slice(before)
          .filter(({ method, report }) => method === "GET" || report === "calendar-multiget");
        // With a sync token the server names every resource written since, the push's own write included.
        if (!syncToken) expect(reads).toEqual([]);
      });
    },
  );

  it(`a day set back to its CalDAV series takes the series' content when it was changed here (${place})`, async () => {
    const s = await synced({ vevents: [WEEKLY, MOVED, movedDay(OTHER_DAY)] });
    const days = await s.worlds.occurrencesOf(s.seriesId);
    const dayId = days.find(({ properties }) => properties.recurrenceId === START)?.id;
    if (dayId === undefined) throw new Error("The day has no item");
    s.put(WEEKLY, movedDay(OTHER_DAY));
    await s.edit(dayId, { place: "Room B" });

    expect(await s.push(dayId)).toMatchObject({ kind: "merged" });

    expect(await s.worlds.stored(dayId)).toMatchObject({
      deleted: false,
      properties: { timeFrom: "09:00", timeTo: "09:30", place: "Room A" },
    });
    expect(s.vevents()).toHaveLength(2);
    expect(linesOf(s.vevents()[0], "EXDATE")).toEqual([]);
    expect(await s.pass()).toMatchObject({ kind: "applied" });
    expect(await s.worlds.stored(dayId)).toMatchObject({ deleted: false, properties: { timeFrom: "09:00" } });
  });

  it(`a day of a CalDAV series the member moved waits when a pass read the series alone (${place})`, async () => {
    const s = await synced();
    const dayId = await s.open(DAY);
    const { etag: read } = await s.state(s.seriesId);
    s.put([...WEEKLY, "DESCRIPTION:Agenda"], MOVED);
    s.leaveOut();
    expect(await s.pass()).toMatchObject({ kind: "applied" });
    const { etag, base_snapshot } = await s.state(s.seriesId);
    expect({ etag, base_snapshot }).toMatchObject({ etag: read, base_snapshot: { fields: { description: "Agenda" } } });

    await s.edit(dayId, { place: "Room B" });
    expect(await s.push(dayId)).toEqual({ kind: "waiting", code: "seriesChanged" });
    expect(linesOf(s.day(DAY), "DTSTART")).toEqual(["DTSTART;TZID=Europe/Prague:20261209T150000"]);

    s.server.unansweredResources.clear();
    expect(await s.pass()).toMatchObject({ kind: "applied" });
    expect(await s.push(dayId)).toMatchObject({ kind: "merged" });
    expect(await s.properties(dayId)).toMatchObject({ timeFrom: "15:00", place: "Room B" });
    expect(linesOf(s.day(DAY), "DTSTART", "LOCATION", "DESCRIPTION").sort()).toEqual([
      "DESCRIPTION:Moved for the dentist",
      "DTSTART;TZID=Europe/Prague:20261209T150000",
      "LOCATION:Room B",
    ]);
    expect((await s.state(s.seriesId)).etag).not.toBe(read);
  });

  it(`several changed days of a CalDAV series are sent one per pass, a cancelled one of the provider too (${place})`, async () => {
    const cancelled = [...movedDay(OTHER_DAY), "STATUS:CANCELLED"];
    const s = await synced({ vevents: [WEEKLY, movedDay(OTHER_DAY)] });
    const [stored] = await s.worlds.occurrencesOf(s.seriesId);
    if (stored === undefined) throw new Error("The day has no item");
    s.put(WEEKLY, cancelled);
    expect(await s.pass()).toMatchObject({ kind: "applied" });
    const first = await s.open(DAY);
    const second = await s.open("2026-12-23");
    await s.edit(first, { place: "Room B" });
    await s.edit(second, { place: "Room C" });
    await restoreCancelled(s, stored.id);

    const waiting = [first, second, stored.id];
    for (let left = waiting.length; left > 0; left -= 1) {
      const kinds: (string | undefined)[] = [];
      for (const id of waiting) kinds.push((await s.push(id))?.kind);
      expect(kinds.filter((kind) => kind === "sent")).toHaveLength(1);
      expect(kinds.filter((kind) => kind === "waiting")).toHaveLength(left - 1);
      waiting.splice(kinds.indexOf("sent"), 1);
      expect(await s.pass()).toMatchObject({ kind: "applied" });
    }

    expect(linesOf(s.day(DAY), "LOCATION")).toEqual(["LOCATION:Room B"]);
    expect(linesOf(s.day("2026-12-23"), "LOCATION")).toEqual(["LOCATION:Room C"]);
    expect(linesOf(s.day(OTHER_DAY), "STATUS", "SUMMARY")).toEqual(["SUMMARY:Weekly"]);
    expect(await s.worlds.stored(stored.id)).toMatchObject({ deleted: false });
  });

  /** The provider's cancellation left the item in the trash in a personal calendar, and marked it in a space. */
  async function restoreCancelled(s: Series, id: string): Promise<void> {
    if (!(await s.worlds.stored(id)).deleted) await s.trash(id);
    await s.push(id);
    await s.restore(id);
  }
}
