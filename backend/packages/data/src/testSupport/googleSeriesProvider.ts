// Google Calendar as a stateful HTTP stand-in behind the real adapter with one weekly series, whose instances it derives
// from its start and whose changed instances it keeps as events of their own, as Google does.
import { DateTime } from "luxon";
import { z } from "zod";

const jsonObject = z.record(z.string(), z.unknown());
type JsonObject = z.infer<typeof jsonObject>;

const ZONE = "Europe/Prague";
const FIRST_START = "2026-12-02T09:00:00";
/** How many weeks of the series the listing of its instances gives. */
const WEEKS = 8;
const EVENTS_PATH = "/calendar/v3/calendars/mine/events";

const timed = z.object({ dateTime: z.string() });

/** `YYYY-MM-DDTHH:MM` in the series' zone of a Google time. */
function localStartOf(time: unknown): string {
  return DateTime.fromISO(timed.parse(time).dateTime, { zone: ZONE }).toFormat("yyyy-MM-dd'T'HH:mm");
}

export class GoogleSeriesProvider {
  readonly seriesId = "google-weekly";
  private version = 1;
  private onListing: (() => Promise<void>) | null = null;
  private series: JsonObject = {
    id: this.seriesId,
    etag: '"1"',
    status: "confirmed",
    summary: "Weekly",
    location: "Room A",
    start: { dateTime: FIRST_START, timeZone: ZONE },
    end: { dateTime: "2026-12-02T09:30:00", timeZone: ZONE },
    recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"],
    iCalUID: "google-weekly@google.com",
  };
  /** The changed instances, by id. */
  private readonly exceptions = new Map<string, JsonObject>();

  /** The changed days, as `<original start> -> <start>`, and the excluded ones, as local starts. */
  held(): { exceptions: string[]; excluded: string[] } {
    return {
      exceptions: [...this.exceptions.values()].map(
        (event) => `${localStartOf(event.originalStartTime)} -> ${localStartOf(event.start)}`,
      ),
      excluded: this.excluded(),
    };
  }

  /** The user changes the instance at `start`, or for `null` cancels it, at Google itself. */
  changeDay(start: string, change: JsonObject | null): void {
    this.version += 1;
    const etag = `"${this.version}"`;
    if (change === null) {
      const day = DateTime.fromISO(start).toFormat("yyyyMMdd'T'HHmmss");
      const lines = z.array(z.string()).parse(this.series.recurrence);
      this.series = { ...this.series, etag, recurrence: [...lines, `EXDATE;TZID=${ZONE}:${day}`] };
      return;
    }
    const instance = this.plainInstances().find((event) => localStartOf(event.originalStartTime) === start);
    if (instance === undefined) throw new Error(`The series has no instance at ${start}`);
    const id = z.string().parse(instance.id);
    this.exceptions.set(id, { ...instance, ...this.exceptions.get(id), ...change, etag });
  }

  /** Holds the next answer to a listing of the calendar back, as it is when `reached` settles, until `resume` is called. */
  pauseListing(): { reached: Promise<void>; resume: () => void } {
    let resume = () => {};
    const resumed = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const reached = new Promise<void>((resolve) => {
      this.onListing = async () => {
        this.onListing = null;
        resolve();
        await resumed;
      };
    });
    return { reached, resume };
  }

  /** The changed instance whose original start is `start`. */
  changedDay(start: string): JsonObject | undefined {
    return [...this.exceptions.values()].find((event) => localStartOf(event.originalStartTime) === start);
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname.endsWith("/token")) {
      return Response.json({ access_token: "access", expires_in: 3600, token_type: "Bearer" });
    }
    const path = decodeURIComponent(url.pathname);
    const method = init?.method ?? "GET";
    const listing = { timeZone: ZONE, nextSyncToken: "s" };
    if (method === "GET") {
      switch (path) {
        case "/calendar/v3/users/me/calendarList":
          return Response.json({ items: [{ id: "mine", summary: "Mine", accessRole: "owner" }] });
        case "/calendar/v3/users/me/calendarList/mine":
          return Response.json({ timeZone: ZONE, defaultReminders: [] });
        case EVENTS_PATH: {
          const answer = Response.json({ ...listing, items: [this.series, ...this.exceptions.values()] });
          await this.onListing?.();
          return answer;
        }
        case `${EVENTS_PATH}/${this.seriesId}/instances`:
          return Response.json({ ...listing, items: this.instances(url.searchParams) });
      }
    }
    const id = path.startsWith(`${EVENTS_PATH}/`) ? path.slice(EVENTS_PATH.length + 1) : null;
    const event = id === null ? undefined : this.eventOf(id);
    if (id !== null && method === "GET") {
      return event === undefined ? Response.json({}, { status: 404 }) : Response.json(event);
    }
    if (id !== null && event !== undefined && method === "PATCH") {
      if (new Headers(init?.headers).get("if-match") !== event.etag) return Response.json({}, { status: 412 });
      const patch = jsonObject.parse(JSON.parse(typeof init?.body === "string" ? init.body : "{}"));
      this.version += 1;
      const patched = { ...event, ...patch, etag: `"${this.version}"` };
      if (id === this.seriesId) this.series = patched;
      else this.exceptions.set(id, patched);
      return Response.json(patched);
    }
    throw new Error(`The Google stand-in has no answer to ${method} ${path}`);
  };

  private eventOf(id: string): JsonObject | undefined {
    if (id === this.seriesId) return this.series;
    return this.exceptions.get(id) ?? this.plainInstances().find((instance) => instance.id === id);
  }

  /** The `EXDATE` starts of the series. */
  private excluded(): string[] {
    return z
      .array(z.string())
      .parse(this.series.recurrence)
      .filter((line) => line.startsWith("EXDATE"))
      .flatMap((line) => (line.split(":")[1] ?? "").split(","))
      .map((value) => DateTime.fromFormat(value, "yyyyMMdd'T'HHmmss").toFormat("yyyy-MM-dd'T'HH:mm"));
  }

  private plainInstances(): JsonObject[] {
    const excluded = new Set(this.excluded());
    const first = DateTime.fromISO(FIRST_START, { zone: ZONE });
    return Array.from({ length: WEEKS }, (_, week) => first.plus({ weeks: week })).flatMap((start) => {
      if (excluded.has(start.toFormat("yyyy-MM-dd'T'HH:mm"))) return [];
      const at = (time: DateTime) => ({ dateTime: time.toISO({ suppressMilliseconds: true }), timeZone: ZONE });
      const { recurrence: _recurrence, ...shared } = this.series;
      return [
        {
          ...shared,
          id: `${this.seriesId}_${start.toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'")}`,
          recurringEventId: this.seriesId,
          originalStartTime: at(start),
          start: at(start),
          end: at(start.plus({ minutes: 30 })),
        },
      ];
    });
  }

  private instances(query: URLSearchParams): JsonObject[] {
    const [min, max] = [query.get("timeMin") ?? "", query.get("timeMax") ?? "9999"];
    return this.plainInstances()
      .map((instance) => this.exceptions.get(z.string().parse(instance.id)) ?? instance)
      .filter((instance) => {
        const start = DateTime.fromISO(timed.parse(instance.start).dateTime, { zone: ZONE }).toMillis();
        return start >= DateTime.fromISO(min).toMillis() && start < DateTime.fromISO(max).toMillis();
      });
  }
}
