package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class TypedValueTest {
    @Test fun `a time is read in every usual form`() {
        val cases = listOf(
            "9" to "09:00", "930" to "09:30", "1415" to "14:15", "9:30" to "09:30", " 9.30 " to "09:30",
            "9:30 PM" to "21:30", "12 am" to "00:00", "12 pm" to "12:00", "10:20:30" to "10:20",
            "25:00" to null, "9:75" to null, "ráno" to null, "1:2:3:4" to null,
        )
        for ((text, time) in cases) {
            assertEquals(time?.let { Typed(FieldValue.Text(it)) }, TypedValue.read(PropertyKind.TIME, text), text)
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
}
