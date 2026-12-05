// The trail of a task: what it was planned for, which time applied from which day, and what happened to it.
// It lives inside the system-owned `Tasks.sinceTime` JSON next to the first planned time, so no schema or seed
// change is needed. See docs/architecture/domain-calendar-tasks-and-media.md#the-trail-of-a-task.
import { DateTime } from "luxon";

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/;

/** The log keeps the newest entries only. */
export const MAX_TRAIL_LOG = 100;

/** A time from `day` on, until a later segment says otherwise. Both `null` is an all-day task. */
export interface TrailSegment {
  day: string;
  from: string | null;
  to: string | null;
}

export type TrailKind = "date" | "time" | "reopened" | "hosted" | "unhosted";

export interface TrailEntry {
  /** UTC instant of the change. */
  at: string;
  kind: TrailKind;
  /** The day a `date` or `time` change moved to, or a host Event's day. */
  day?: string | null;
  /** For `date`: the day it was moved from. */
  fromDay?: string | null;
  from?: string | null;
  to?: string | null;
  eventId?: string;
  eventName?: string;
}

export interface Trail {
  /** The time of the first planned day. */
  from: string | null;
  to: string | null;
  segments: TrailSegment[];
  log: TrailEntry[];
}

function readTime(value: unknown): string | null {
  return typeof value === "string" && TIME_PATTERN.test(value) ? value : null;
}

function readDay(value: unknown): string | null {
  return typeof value === "string" && DAY_PATTERN.test(value) && DateTime.fromISO(value, { zone: "utc" }).isValid
    ? value
    : null;
}

function readSegment(value: unknown): TrailSegment | null {
  if (typeof value !== "object" || value === null) return null;
  const day = readDay((value as { day?: unknown }).day);
  if (day === null) return null;
  return {
    day,
    from: readTime((value as { from?: unknown }).from),
    to: readTime((value as { to?: unknown }).to),
  };
}

function readEntry(value: unknown): TrailEntry | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  const kinds: readonly unknown[] = ["date", "time", "reopened", "hosted", "unhosted"];
  if (typeof raw.at !== "string" || !kinds.includes(raw.kind)) return null;
  const entry: TrailEntry = { at: raw.at, kind: raw.kind as TrailKind };
  if (readDay(raw.day) !== null) entry.day = readDay(raw.day);
  if (readDay(raw.fromDay) !== null) entry.fromDay = readDay(raw.fromDay);
  if (raw.from === null || readTime(raw.from) !== null) entry.from = readTime(raw.from);
  if (raw.to === null || readTime(raw.to) !== null) entry.to = readTime(raw.to);
  if (typeof raw.eventId === "string") entry.eventId = raw.eventId;
  if (typeof raw.eventName === "string") entry.eventName = raw.eventName;
  return entry;
}

/** Reads a stored `sinceTime` of any age: the old `{ from, to }` shape, the trail, `null` or garbage. */
export function readTrail(value: unknown): Trail {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { from: null, to: null, segments: [], log: [] };
  }
  const raw = value as Record<string, unknown>;
  const segments = (Array.isArray(raw.segments) ? raw.segments : [])
    .map(readSegment)
    .filter((segment): segment is TrailSegment => segment !== null)
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  const log = (Array.isArray(raw.log) ? raw.log : [])
    .map(readEntry)
    .filter((entry): entry is TrailEntry => entry !== null);
  return { from: readTime(raw.from), to: readTime(raw.to), segments, log };
}

/** `null` for an empty trail, the old `{ from, to }` for one with nothing else, else the full document. */
export function trailToStored(trail: Trail): Record<string, unknown> | null {
  const hasExtras = trail.segments.length > 0 || trail.log.length > 0;
  if (!hasExtras && trail.from === null && trail.to === null) return null;
  if (!hasExtras) return { from: trail.from, to: trail.to };
  return {
    from: trail.from,
    to: trail.to,
    ...(trail.segments.length > 0 ? { segments: trail.segments } : {}),
    ...(trail.log.length > 0 ? { log: trail.log } : {}),
  };
}

/** The time that applies on `day`: the last segment starting on or before it, else the first planned time. */
export function timeForDay(trail: Trail, day: string): { from: string | null; to: string | null } {
  let applied: { from: string | null; to: string | null } = { from: trail.from, to: trail.to };
  for (const segment of trail.segments) {
    if (segment.day <= day) applied = { from: segment.from, to: segment.to };
  }
  return applied;
}

/**
 * The time of `day` and every later day becomes `from`/`to`; the last choice wins, so segments from `day` on are
 * replaced.
 */
export function withSegment(trail: Trail, day: string, from: string | null, to: string | null): Trail {
  const kept = trail.segments.filter((segment) => segment.day < day);
  return { ...trail, segments: [...kept, { day, from, to }] };
}

/** A trail with the first planned time set once; later calls keep it. */
export function withBaseTime(trail: Trail, from: string | null, to: string | null): Trail {
  if (trail.from !== null || trail.to !== null) return trail;
  return { ...trail, from, to };
}

export function appendLog(trail: Trail, entry: TrailEntry): Trail {
  return { ...trail, log: [...trail.log, entry].slice(-MAX_TRAIL_LOG) };
}
