package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals

class TypedTimeTest {
    @Test fun `a time is read the ways people type it`() {
        val cases = listOf(
            "9" to "09:00", "14" to "14:00", "0" to "00:00", "930" to "09:30", "1415" to "14:15", "9:30" to "09:30",
            " 7.05 " to "07:05", "9 30" to "09:30", "9,30" to "09:30", "14h" to "14:00", "14h30" to "14:30",
            "9:3" to "09:30", "9:" to "09:00", "10:20:30" to "10:20", "9:30 PM" to "21:30", "9 p.m." to "21:00",
            "12am" to "00:00", "12 a.m." to "00:00", "12 pm" to "12:00", "14:00 pm" to "14:00",
        )
        for ((text, time) in cases) assertEquals(time, TypedTime.read(text)?.toString(), text)
    }

    @Test fun `any other text is no time`() {
        val texts = listOf(
            "", "24", "25:00", "9:75", "12345", "1:2:3", "1:2:3:4", "-3", "1/2", "15 minutes", "at 9", "9 pmx", "noon",
        )
        for (text in texts) assertEquals(null, TypedTime.read(text), text)
    }
}
