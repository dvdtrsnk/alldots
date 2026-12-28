package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals

class HabitCountsTest {
    private fun habit(ended: Boolean, today: HabitDayState?) = Habit(
        seriesId = "s",
        name = "H",
        ended = ended,
        enabledOn = "2026-01-01",
        endedOn = null,
        currentItemId = null,
        stats = HabitStats(0, 0, 0, null, null, null, List(7) { null }, null, today),
        days = emptyList(),
    )

    @Test fun `every habit is counted, the running ones with a day today and those done among them`() {
        val habits = listOf(
            habit(ended = false, HabitDayState.DONE),
            habit(ended = false, HabitDayState.PENDING),
            habit(ended = false, null),
            habit(ended = true, HabitDayState.DONE),
        )

        assertEquals(HabitCounts(total = 4, scheduledToday = 2, doneToday = 1), habits.counts())
        assertEquals(HabitCounts(0, 0, 0), emptyList<Habit>().counts())
    }
}
