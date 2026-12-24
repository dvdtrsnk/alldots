package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class TypedValueTest {
    @Test fun `a time is read as it is typed and other text is none`() {
        val cases = listOf(
            " 9.30 " to "09:30", "9 p.m." to "21:00", "25:00" to null, "-3" to null, "15 minutes" to null,
        )
        for ((text, time) in cases) {
            assertEquals(time?.let { Typed(FieldValue.Text(it)) }, TypedValue.read(PropertyKind.TIME, text), text)
        }
    }

    @Test fun `a date is a day of the calendar`() {
        for ((text, day) in listOf(" 2026-12-24 " to "2026-12-24", "2026-02-30" to null, "tomorrow" to null)) {
            assertEquals(day?.let { Typed(FieldValue.Text(it)) }, TypedValue.read(PropertyKind.DATE, text), text)
        }
    }

    @Test fun `a number takes a comma and spaces between the thousands`() {
        val cases = listOf(
            "1 234,5" to 1234.5, "2.5" to 2.5, "-3" to -3.0, ".5" to 0.5,
            "pět" to null, "inf" to null, "1,2,3" to null, "0x1p3" to null,
        )
        for ((text, number) in cases) {
            assertEquals(number?.let { Typed(FieldValue.Number(it)) }, TypedValue.read(PropertyKind.NUMBER, text), text)
        }
    }

    @Test fun `a link gets the scheme it needs and keeps its own`() {
        val cases = listOf(
            "alma.cz" to "https://alma.cz",
            " http://alma.cz " to "http://alma.cz",
            "mailto:eva@alma.cz" to "mailto:eva@alma.cz",
        )
        for ((text, link) in cases) {
            assertEquals(Typed(FieldValue.Text(link)), TypedValue.read(PropertyKind.URL, text), text)
        }
    }

    @Test fun `an empty text clears every kind and other text is kept trimmed`() {
        for (kind in listOf(PropertyKind.TEXT, PropertyKind.NUMBER, PropertyKind.TIME, PropertyKind.URL)) {
            assertEquals(Typed(null), TypedValue.read(kind, "  "), "$kind")
        }
        assertEquals(Typed(FieldValue.Text("9 things")), TypedValue.read(PropertyKind.TEXT, " 9 things "))
        assertNull(TypedValue.read(PropertyKind.TIME, "noon"))
    }

    @Test fun `a member is no typed text`() {
        assertNull(TypedValue.read(PropertyKind.MEMBER, "Eva"))
    }
}
