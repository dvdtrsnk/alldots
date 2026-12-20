// What the calendar sync derives from a provider's fields: the keys it reads, the properties of a new Event and the
// fields the provider changed since the snapshot last applied. The personal sync and the sync of a bound space Event
// share them.
import { isDeepStrictEqual } from "node:util";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import type { RemoteEventFields } from "./adapter.js";

export const REMOTE_EVENT_FIELD_KEYS = [
  "name",
  "date",
  "endDate",
  "timeFrom",
  "timeTo",
  "timeZone",
  "recurrenceRule",
  "exceptionDates",
  "recurrenceId",
  "place",
  "description",
  "url",
  "alertMinutes",
] as const satisfies readonly (keyof RemoteEventFields)[];

export function snapshotFields(snapshot: Record<string, unknown>): Record<string, unknown> {
  const fields = snapshot.fields;
  return typeof fields === "object" && fields !== null && !Array.isArray(fields) ? { ...fields } : {};
}

/**
 * The Event's properties on create: the provider's fields without empty ones, and for an override its series and
 * original start. A master never names `seriesId` (any value there makes a row an occurrence).
 */
export function createProperties(fields: RemoteEventFields, seriesItemId: string | null): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const key of REMOTE_EVENT_FIELD_KEYS) {
    if (key === "recurrenceId" && seriesItemId === null) continue;
    if (fields[key] !== null) properties[key] = fields[key];
  }
  if (seriesItemId !== null) properties[EVENT_SERIES_ID_PROPERTY_KEY] = seriesItemId;
  return properties;
}

/** The fields the provider changed since the last applied snapshot; a local edit of any other field stays. */
export function providerChanges(
  fields: RemoteEventFields,
  base: Record<string, unknown>,
  isOverride: boolean,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const key of REMOTE_EVENT_FIELD_KEYS) {
    if (key === "recurrenceId" && !isOverride) continue;
    if (!isDeepStrictEqual(fields[key], base[key] ?? null)) patch[key] = fields[key];
  }
  return patch;
}
