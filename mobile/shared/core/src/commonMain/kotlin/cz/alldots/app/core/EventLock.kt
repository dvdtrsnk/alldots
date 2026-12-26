package cz.alldots.app.core

/**
 * Why the calendar of an event of a shared project decides about it: only a person whose own calendar lets them change
 * it may change its name, days, times, time zone, place, description, link, repetition, calendar and guests, and put it
 * in the trash or back.
 */
enum class EventLock { ORGANIZED_BY_OTHERS, READ_ONLY_CALENDAR, GUESTS_INVITED }

/** A change the server refuses because something other than the person's role in the project keeps the item as it is. */
enum class LockRefusal { EVENT_LOCKED, RECORD_LOCKED }
