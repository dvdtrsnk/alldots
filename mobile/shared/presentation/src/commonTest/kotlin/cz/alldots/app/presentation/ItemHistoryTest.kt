package cz.alldots.app.presentation

import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.TaskTrail
import cz.alldots.app.domain.TrailLogEntry
import cz.alldots.app.domain.WorkItem
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class ItemHistoryTest {
    private fun task(
        status: TaskStatus = TaskStatus.NOT_DONE,
        date: String = "2026-12-01",
        trail: TaskTrail? = null,
    ) = WorkItem(
        kind = ItemKind.TASK,
        id = "t",
        version = "1",
        title = "Task",
        schedule = Schedule(date = date, timeFrom = null, timeTo = null, endDate = null),
        status = status,
        trail = trail,
    )

    @Test fun `a task that never moved has no history`() {
        assertTrue(task().history().isEmpty())
        assertTrue(task(trail = null).history().isEmpty())
    }

    @Test fun `a task planned in the past lists its planning and the days it was not done`() {
        val lines = task(trail = TaskTrail("2026-11-28", null, "18:00", null, emptyList())).history()
        assertEquals(
            listOf(
                ItemHistoryEntry(ItemHistoryKind.PLANNED, "2026-11-28", time = "18:00"),
                ItemHistoryEntry(ItemHistoryKind.NOT_DONE, "2026-11-28", otherDay = "2026-11-30"),
            ),
            lines,
        )
    }

    @Test fun `a task closed on 30 November was not done only until the day before`() {
        val trail = TaskTrail("2026-11-28", "2026-11-30", null, null, emptyList())
        val lines = task(TaskStatus.WONT_DO, "2026-11-30", trail).history()
        assertEquals(ItemHistoryEntry(ItemHistoryKind.NOT_DONE, "2026-11-28", otherDay = "2026-11-29"), lines[1])
        assertEquals(ItemHistoryEntry(ItemHistoryKind.WONT_DO, "2026-11-30"), lines.last())
        val done = task(TaskStatus.DONE, "2026-11-30", trail).history()
        assertEquals(ItemHistoryEntry(ItemHistoryKind.DONE, "2026-11-30"), done.last())
    }

    @Test fun `the log is told in order, with the events by name`() {
        val log = listOf(
            TrailLogEntry("time", day = "2026-11-29", from = null),
            TrailLogEntry("date", day = "2026-12-05", fromDay = "2026-12-01"),
            TrailLogEntry("hosted", day = "2026-12-05", eventName = "Focus"),
            TrailLogEntry("unhosted", eventName = "Focus"),
            TrailLogEntry("reopened", day = "2026-12-01"),
            TrailLogEntry("somethingNew"),
        )
        val kinds = task(trail = TaskTrail("2026-11-28", null, "18:00", null, log)).history().map { it.kind }
        assertEquals(
            listOf(
                ItemHistoryKind.PLANNED,
                ItemHistoryKind.NOT_DONE,
                ItemHistoryKind.TIME_CHANGED,
                ItemHistoryKind.DATE_CHANGED,
                ItemHistoryKind.HOSTED,
                ItemHistoryKind.UNHOSTED,
                ItemHistoryKind.REOPENED,
            ),
            kinds,
        )
    }
}
