// What a calendar adapter's answer and a stored `base_snapshot` must look like: the contract of `adapter.ts`, with the
// bounds a pass accepts.
import { z } from "zod";
import {
  CalendarSyncProviderError,
  MAX_EVENT_COMPONENT_LENGTH,
  type CalendarChanges,
  type RemoteCalendar,
  type RemoteEvent,
} from "./adapter.js";

/** Bounds of what one pass accepts from an adapter; more is refused as `invalidResponse`. */
const MAX_CALENDARS = 200;
const MAX_EVENT_CHANGES_PER_CALENDAR = 25_000;
const MAX_ID_LENGTH = 2048;
const MAX_TEXT_LENGTH = 100_000;
const MAX_PARTICIPANTS = 500;

const shortText = z.string().max(MAX_ID_LENGTH);
const nullableShortText = shortText.nullable();
const nullableText = z.string().max(MAX_TEXT_LENGTH).nullable();
const color = z
  .string()
  .regex(/^#[0-9A-Fa-f]{6}$/)
  .nullable();

const remoteCalendarSchema = z.strictObject({
  remoteId: shortText.min(1),
  url: nullableShortText,
  name: nullableText,
  color,
  readOnly: z.boolean(),
  ctag: nullableShortText,
  canViewPrivateItems: z.boolean().optional(),
});

const participantSchema = z.strictObject({
  email: nullableShortText,
  name: nullableShortText,
  role: nullableShortText,
  status: nullableShortText,
});

/** The contract of `RemoteEventFields`, which a stored `base_snapshot` holds as well. */
export const remoteEventFieldsSchema = z.strictObject({
  name: nullableText,
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  timeFrom: nullableShortText,
  timeTo: nullableShortText,
  timeZone: nullableShortText,
  recurrenceRule: nullableText,
  exceptionDates: z.array(shortText).max(1000).nullable(),
  recurrenceId: nullableShortText,
  place: nullableText,
  description: nullableText,
  url: nullableText,
  alertMinutes: z.number().int().nullable(),
});

const remoteEventSchema = z.strictObject({
  remoteId: shortText.min(1),
  href: nullableShortText,
  etag: nullableShortText,
  seriesRemoteId: nullableShortText,
  fields: remoteEventFieldsSchema,
  organizer: participantSchema.nullable(),
  attendees: z.array(participantSchema).max(MAX_PARTICIPANTS),
  icalUid: nullableShortText.optional(),
  sequence: z.number().int().nonnegative().nullable().optional(),
  selfStatus: nullableShortText.optional(),
  guestsCanInviteOthers: z.boolean().nullable().optional(),
  detailsHidden: z.literal(true).optional(),
  hasUnreadOverrides: z.literal(true).optional(),
  component: z.string().max(MAX_EVENT_COMPONENT_LENGTH).optional(),
});

/** What `snapshotOf` stores in `base_snapshot`: a `RemoteEvent` without its address and what its ETag stands for. */
export const baseSnapshotSchema = remoteEventSchema.omit({
  remoteId: true,
  href: true,
  etag: true,
  hasUnreadOverrides: true,
  component: true,
});

const changesSchema = z.strictObject({
  full: z.boolean(),
  upserts: z.array(remoteEventSchema).max(MAX_EVENT_CHANGES_PER_CALENDAR),
  deletions: z.array(shortText).max(MAX_EVENT_CHANGES_PER_CALENDAR),
  nextSyncState: z.strictObject({ syncToken: nullableShortText, ctag: nullableShortText }),
});

function invalidResponse(): CalendarSyncProviderError {
  return new CalendarSyncProviderError("invalidResponse", "The calendar adapter's answer is invalid");
}

/** Refuses an answer outside the contract or its bounds, or with a calendar listed twice. */
export function parseRemoteCalendars(value: unknown): RemoteCalendar[] {
  const parsed = z.array(remoteCalendarSchema).max(MAX_CALENDARS).safeParse(value);
  if (!parsed.success) throw invalidResponse();
  if (new Set(parsed.data.map((calendar) => calendar.remoteId)).size !== parsed.data.length) throw invalidResponse();
  return parsed.data;
}

/** Refuses a single Event outside the contract or its bounds. */
export function parseRemoteEvent(value: unknown): RemoteEvent {
  const parsed = remoteEventSchema.safeParse(value);
  if (!parsed.success) throw invalidResponse();
  return parsed.data;
}

/** Refuses an answer outside the contract or its bounds, or with an Event listed twice. */
export function parseCalendarChanges(value: unknown): CalendarChanges {
  const parsed = changesSchema.safeParse(value);
  if (!parsed.success) throw invalidResponse();
  if (new Set(parsed.data.upserts.map((event) => event.remoteId)).size !== parsed.data.upserts.length) {
    throw invalidResponse();
  }
  return parsed.data;
}
