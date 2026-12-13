// Refuses an Events `recurrence` value that is not a rule, and a `recurrenceEnd` that does not end such a rule. Runs
// after the row is written in the write's transaction, so a refusal rolls back, for every choke-point write path.
import type { ItemCreateHook, ItemUpdateHook } from "../chokePoint/hooks.js";
import { ValidationError } from "../errors.js";
import type { DatabaseRow } from "../types.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "./eventOccurrenceId.js";
import {
  EVENT_RECURRENCE_END_PROPERTY_KEY,
  EVENT_RECURRENCE_PROPERTY_KEY,
  parseEventRecurrenceRule,
} from "./eventRecurrenceRule.js";
import { isCalendarDate } from "./eventValidationHook.js";
import { EVENT_RECURRENCE_RULE_PROPERTY_KEY } from "./syncedEventFields.js";

/** The keys whose change can make a stored `recurrenceEnd` invalid. */
const RECURRENCE_END_INPUT_KEYS = [EVENT_RECURRENCE_END_PROPERTY_KEY, EVENT_RECURRENCE_PROPERTY_KEY, "date"] as const;

function isEventsDatabase(database: DatabaseRow): boolean {
  return database.system && database.ownerModuleId === EVENTS_MODULE_ID;
}

function isSet(properties: Record<string, unknown>, key: string): boolean {
  return properties[key] !== undefined && properties[key] !== null;
}

/** A `recurrenceEnd` is a calendar day of a series row with a `recurrence` rule, not before the series' `date`. */
function assertRecurrenceEnd(properties: Record<string, unknown>): void {
  if (!isSet(properties, EVENT_RECURRENCE_END_PROPERTY_KEY)) return;
  const end = properties[EVENT_RECURRENCE_END_PROPERTY_KEY];
  const refuse = (message: string): never => {
    throw new ValidationError(message, { field: EVENT_RECURRENCE_END_PROPERTY_KEY });
  };
  if (!isCalendarDate(end)) refuse("Property 'recurrenceEnd' must be a calendar date YYYY-MM-DD");
  if (isSet(properties, EVENT_SERIES_ID_PROPERTY_KEY)) refuse("An occurrence of a series has no 'recurrenceEnd'");
  if (isSet(properties, EVENT_RECURRENCE_RULE_PROPERTY_KEY)) {
    refuse("A series with a 'recurrenceRule' has no 'recurrenceEnd'");
  }
  if (!isSet(properties, EVENT_RECURRENCE_PROPERTY_KEY)) refuse("'recurrenceEnd' needs a 'recurrence' rule");
  const { date } = properties;
  if (isCalendarDate(date) && isCalendarDate(end) && end < date) {
    refuse("'recurrenceEnd' cannot be before the series' 'date'");
  }
}

/** A create that does not name `recurrence` is not judged. */
export const eventRecurrenceItemCreateHook: ItemCreateHook = async ({ database, properties }) => {
  if (!isEventsDatabase(database)) return;
  if (Object.hasOwn(properties, EVENT_RECURRENCE_PROPERTY_KEY)) {
    parseEventRecurrenceRule(properties[EVENT_RECURRENCE_PROPERTY_KEY]);
  }
  assertRecurrenceEnd(properties);
};

/**
 * `null` does not remove a rule: a series ends when its Event is deleted or its `recurrenceEnd` passes, except that the
 * calendar sync clears it when a provider rule replaces it. A patch not naming `recurrence` is not judged, so an Event
 * stays editable whatever rule it holds. The written row's `recurrenceEnd` is judged when the patch names it,
 * `recurrence` or `date`, except for the calendar sync, whose provider values replace a rule the end then no longer
 * applies to.
 */
export const eventRecurrenceItemUpdateHook: ItemUpdateHook = async ({ database, item, propertiesPatch, writer }) => {
  if (!isEventsDatabase(database)) return;
  const calendarSync = writer.writerKind === "system" && writer.systemProcess === "calendarSync";
  const syncClears = calendarSync && propertiesPatch[EVENT_RECURRENCE_PROPERTY_KEY] === null;
  if (Object.hasOwn(propertiesPatch, EVENT_RECURRENCE_PROPERTY_KEY) && !syncClears) {
    parseEventRecurrenceRule(propertiesPatch[EVENT_RECURRENCE_PROPERTY_KEY]);
  }
  if (calendarSync) return;
  if (RECURRENCE_END_INPUT_KEYS.some((key) => Object.hasOwn(propertiesPatch, key))) {
    assertRecurrenceEnd(item.properties);
  }
};
