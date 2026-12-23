package cz.alldots.app.domain

import cz.alldots.app.domain.note.NoteWords

private const val MINUTES_IN_HOUR = 60
private const val HOURS_IN_DAY = 24
private const val NOON = 12
private const val MOST_PARTS = 3
private const val HOUR_DIGITS = 2

/** What a person typed into a field of a [PropertyKind], as the value the property stores. */
object TypedValue {

    /**
     * The change of a property of [kind] that [text] means: empty clears the value, a link gets the scheme it needs to
     * open, and a time or a number is read in the usual ways of writing one. `null` when [text] is neither, so nothing
     * is to be written.
     */
    fun read(kind: PropertyKind, text: String): Typed? {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return Typed(null)
        val value = when (kind) {
            PropertyKind.NUMBER -> number(trimmed)?.let { FieldValue.Number(it) }
            PropertyKind.TIME -> time(trimmed)?.let { FieldValue.Text(it.toString()) }
            PropertyKind.URL -> FieldValue.Text(NoteWords.linkAddress(trimmed))
            PropertyKind.TITLE,
            PropertyKind.TEXT,
            PropertyKind.LONG_TEXT,
            PropertyKind.SELECT,
            PropertyKind.MULTI_SELECT,
            PropertyKind.DATE,
            PropertyKind.CHECKBOX,
            PropertyKind.RELATION,
            PropertyKind.FILE,
            PropertyKind.IMAGE,
            PropertyKind.COLOR,
            PropertyKind.OTHER,
            -> FieldValue.Text(trimmed)
        }
        return value?.let(::Typed)
    }

    /** A number typed with a decimal point or a comma, with or without spaces between the thousands. */
    private fun number(text: String): Double? {
        val digits = text.filterNot { it.isWhitespace() }.replace(',', '.')
        return if (NUMBER.matches(digits)) digits.toDoubleOrNull()?.takeIf { it.isFinite() } else null
    }

    /** The time typed as "9", "930", "9:30", "9.30" or "9:30 PM". */
    private fun time(text: String): ClockTime? {
        val lowered = text.lowercase()
        val typed = NOT_DIGITS.split(lowered).filter { it.isNotEmpty() }
        val parts = if (typed.size == 1 && typed[0].length > HOUR_DIGITS) typed[0].hourAndMinute() else typed
        val hour = parts.firstOrNull()?.toIntOrNull()?.onTwelveHourClock(lowered)
        val minute = (parts.getOrNull(1) ?: "0").toIntOrNull()
        val valid = parts.size <= MOST_PARTS && hour in 0 until HOURS_IN_DAY && minute in 0 until MINUTES_IN_HOUR
        return if (valid && hour != null && minute != null) ClockTime(hour * MINUTES_IN_HOUR + minute) else null
    }

    /** "930" as "9" and "30". */
    private fun String.hourAndMinute(): List<String> = listOf(dropLast(HOUR_DIGITS), takeLast(HOUR_DIGITS))

    /** This hour as [text] means it, which may name the morning or the afternoon. */
    private fun Int.onTwelveHourClock(text: String): Int = when {
        "pm" in text && this < NOON -> this + NOON
        "am" in text && this == NOON -> 0
        else -> this
    }

    private val NUMBER = Regex("[+-]?(\\d+\\.?\\d*|\\.\\d+)")
    private val NOT_DIGITS = Regex("\\D+")
}

/** A value read from typed text; a `null` [value] clears the property. */
data class Typed(val value: FieldValue?)
