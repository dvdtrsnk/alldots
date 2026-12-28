package cz.alldots.app.domain

import cz.alldots.app.domain.note.NoteWords

/** What a person typed into a field of a [PropertyKind], as the value the property stores. */
object TypedValue {

    /**
     * The change of a property of [kind] that [text] means: empty clears the value, a link gets the scheme it needs to
     * open, a time or a number is read in the usual ways of writing one, and a date is `YYYY-MM-DD`. `null` when [text]
     * is no value of the kind, so nothing is to be written.
     */
    fun read(kind: PropertyKind, text: String): Typed? {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return Typed(null)
        val value = when (kind) {
            PropertyKind.NUMBER -> number(trimmed)?.let { FieldValue.Number(it) }
            PropertyKind.TIME -> TypedTime.read(trimmed)?.let { FieldValue.Text(it.toString()) }
            PropertyKind.URL -> FieldValue.Text(NoteWords.linkAddress(trimmed))
            PropertyKind.DATE -> CalendarDay.parse(trimmed)?.let { FieldValue.Text(it.toString()) }
            // A member is chosen, never typed.
            PropertyKind.MEMBER -> null
            PropertyKind.TITLE,
            PropertyKind.TEXT,
            PropertyKind.LONG_TEXT,
            PropertyKind.SELECT,
            PropertyKind.MULTI_SELECT,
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

    private val NUMBER = Regex("[+-]?(\\d+\\.?\\d*|\\.\\d+)")
}

/** A value read from typed text; a `null` [value] clears the property. */
data class Typed(val value: FieldValue?)
