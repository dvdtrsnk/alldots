package cz.alldots.app.presentation

import cz.alldots.app.domain.CalendarDay
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.datetime.Clock
import kotlinx.datetime.IllegalTimeZoneException
import kotlinx.datetime.Instant
import kotlinx.datetime.TimeZone
import kotlinx.datetime.toLocalDateTime
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

private const val MINUTE_MILLIS = 60_000L

private const val MINUTES_IN_HOUR = 60

/**
 * The device's clock for the line of the present time: the moment [now] at once, then again each time the minute
 * turns, for as long as it is collected. A wait can end a little late (the app was in the background), so every
 * moment is read from [now] again rather than counted.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
fun deviceMinutes(now: () -> Instant = { Clock.System.now() }): Flow<Instant> = flow {
    while (true) {
        val at = now()
        emit(at)
        delay(MINUTE_MILLIS - at.toEpochMilliseconds().mod(MINUTE_MILLIS))
    }
}

/** The day it is on this device, `yyyy-MM-dd`. */
internal fun deviceToday(): String =
    Clock.System.now().toLocalDateTime(TimeZone.currentSystemDefault()).date.toString()

/** Where a moment of the device's clock falls against the server's today. */
internal sealed interface ClockReading {
    /** On today, [minutes] into it. */
    data class Today(val minutes: Int) : ClockReading

    /** On a day after today. */
    data object LaterDay : ClockReading

    /** On a day before today: the device's clock is behind the server's. */
    data object EarlierDay : ClockReading
}

/**
 * Reads [at] in the zone named [zone] against [today]; `null` while the server has named no today yet or when this
 * device knows no zone of that name.
 */
internal fun readClock(at: Instant, zone: String, today: CalendarDay?): ClockReading? {
    val timeZone = zoneOf(zone)
    if (today == null || timeZone == null) return null
    val local = at.toLocalDateTime(timeZone)
    val day = CalendarDay(local.year, local.monthNumber, local.dayOfMonth)
    return when {
        day == today -> ClockReading.Today(local.hour * MINUTES_IN_HOUR + local.minute)
        day > today -> ClockReading.LaterDay
        else -> ClockReading.EarlierDay
    }
}

/** The zone named [name], or `null` when this device knows no zone of that name. */
private fun zoneOf(name: String): TimeZone? = try {
    TimeZone.of(name)
} catch (_: IllegalTimeZoneException) {
    null
}
