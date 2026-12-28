// The provider fields of a synced Event; their rules are in `syncedEventFields.ts`.
export const EVENT_TIME_ZONE_PROPERTY_KEY = "timeZone";
export const EVENT_RECURRENCE_RULE_PROPERTY_KEY = "recurrenceRule";
export const EVENT_EXCEPTION_DATES_PROPERTY_KEY = "exceptionDates";
export const EVENT_RECURRENCE_ID_PROPERTY_KEY = "recurrenceId";

/**
 * Set by the calendar sync on an Event bound to an account calendar when the provider deleted or cancelled it, and
 * copied from a cancelled series onto an occurrence item it gets later.
 */
export const EVENT_CANCELLED_PROPERTY_KEY = "cancelled";
