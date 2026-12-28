package cz.alldots.app.domain

private const val MINUTES_IN_HOUR = 60
private const val HOURS_IN_DAY = 24
private const val NOON = 12

/** Reads a time of day the way people type one. */
object TypedTime {

    /**
     * The time [text] names as a whole: "9", "930", "9:30", "9.30", "9 30", "9h30" or "9:30 PM", seconds left out.
     * `null` for any other text and for a time no day has.
     */
    fun read(text: String): ClockTime? {
        val (hours, parted, joined, half) = PATTERN.matchEntire(text.trim().lowercase())?.destructured ?: return null
        val hour = hours.toInt().onTwelveHourClock(half.replace(".", ""))
        // "9:3" is half past nine being typed, not three minutes past.
        val minute = parted.padEnd(2, '0').takeIf { parted.isNotEmpty() } ?: joined.ifEmpty { "0" }
        val valid = hour < HOURS_IN_DAY && minute.toInt() < MINUTES_IN_HOUR
        return if (valid) ClockTime(hour * MINUTES_IN_HOUR + minute.toInt()) else null
    }

    /** This hour in the [half] of the day that is named, if one is. */
    private fun Int.onTwelveHourClock(half: String): Int = when {
        half == "pm" && this < NOON -> this + NOON
        half == "am" && this == NOON -> 0
        else -> this
    }

    private val PATTERN = Regex(
        "(\\d{1,2})" +
            "(?:(?:\\s*[:.,h]\\s*|\\s+)(\\d{1,2})(?:[:.]\\d{2})?|(\\d{2}))?" +
            "\\s*[:.,h]?\\s*(am|pm|a\\.m\\.|p\\.m\\.)?",
    )
}
