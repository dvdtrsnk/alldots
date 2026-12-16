package cz.alldots.app.domain

import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.TaskSectionKind
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class TaskArrangementTest {
    private val today = checkNotNull(IsoDate.parse("2026-10-16"))

    private fun task(id: String, date: String?, order: Double? = null, from: String? = null) = WorkItem(
        kind = ItemKind.TASK,
        id = id,
        version = "v",
        title = id,
        schedule = Schedule(date, from, from?.let { "23:00" }),
        effectiveDate = date,
        manualOrder = order,
    )

    private fun place(
        items: List<WorkItem>,
        taskId: String,
        to: TaskSectionKind,
        after: String?,
        before: String?,
    ): List<Triple<String, Double, String?>> =
        TaskArrangement.place(items, today, TaskDrop(taskId, to, after, before))
            .map { Triple(it.task.id, it.order, it.schedule?.date) }

    @Test fun `a task put between two ordered tasks of its day takes the order between them, nothing else changes`() {
        val items = listOf(task("a", "2026-10-16", 1.0), task("b", "2026-10-16", 2.0), task("c", "2026-10-16", 3.0))

        assertEquals(listOf(Triple("c", 1.5, null)), place(items, "c", TaskSectionKind.TODAY, "a", "b"))
        assertEquals(listOf(Triple("a", 4.0, null)), place(items, "a", TaskSectionKind.TODAY, "c", null))
        assertEquals(listOf(Triple("c", 0.0, null)), place(items, "c", TaskSectionKind.TODAY, null, "a"))
    }

    @Test fun `a task left where it was is not written`() {
        val items = listOf(task("a", "2026-10-16", 1.0), task("b", "2026-10-16", 2.0))

        assertTrue(place(items, "b", TaskSectionKind.TODAY, "a", null).isEmpty())
        assertTrue(place(items, "a", TaskSectionKind.TODAY, null, "b").isEmpty())
    }

    @Test fun `the tasks of a day without an order are numbered again in the order the person sees`() {
        val items = listOf(
            task("a", "2026-10-16", from = "8:00"),
            task("b", "2026-10-16", from = "9:00"),
            task("c", "2026-10-16", from = "10:00"),
        )

        val written = place(items, "c", TaskSectionKind.TODAY, "a", "b")

        assertEquals(listOf(Triple("c", 2.0, null), Triple("a", 1.0, null), Triple("b", 3.0, null)), written)
    }

    @Test fun `two tasks with the same order leave no room and the day is numbered again`() {
        val items = listOf(task("a", "2026-10-16", 1.0), task("b", "2026-10-16", 1.0), task("c", "2026-10-16", 2.0))

        val written = place(items, "c", TaskSectionKind.TODAY, "a", "b")

        assertEquals(listOf(Triple("c", 2.0, null), Triple("b", 3.0, null)), written)
    }

    @Test fun `a task moved to another group takes the day of the task above it and keeps its times`() {
        val items = listOf(
            task("today", "2026-10-16", 1.0, from = "9:00"),
            task("monday", "2026-10-19", 1.0),
            task("tuesday", "2026-10-20", 1.0),
        )

        val drop = TaskDrop("today", TaskSectionKind.WEEK, "monday", "tuesday")
        val placement = TaskArrangement.place(items, today, drop).single()

        assertEquals(Schedule("2026-10-19", "9:00", "23:00"), placement.schedule)
        assertEquals(2.0, placement.order)
    }

    @Test fun `a task put on top of a group takes the day of the task below it`() {
        val items = listOf(task("today", "2026-10-16"), task("tomorrow", "2026-10-17", 1.0))

        assertEquals(
            listOf(Triple("today", 0.0, "2026-10-17")),
            place(items, "today", TaskSectionKind.TOMORROW, null, "tomorrow"),
        )
    }

    @Test fun `a task put into a group that shows no task takes the group's first day, or loses its day and times`() {
        val items = listOf(task("today", "2026-10-16", from = "9:00"))

        assertEquals(
            listOf(Triple("today", 1.0, "2026-10-17")),
            place(items, "today", TaskSectionKind.TOMORROW, null, null),
        )
        assertEquals(
            listOf(Triple("today", 1.0, "2026-10-18")),
            place(items, "today", TaskSectionKind.WEEK, null, null),
        )
        val undated = TaskArrangement.place(items, today, TaskDrop("today", TaskSectionKind.NONE, null, null)).single()
        assertEquals(Schedule(null, null, null), undated.schedule)
    }

    @Test fun `a task already on today keeps its day when it is moved within today`() {
        val rolled = task("rolled", "2026-10-13").copy(effectiveDate = "2026-10-16", manualOrder = 1.0)
        val items = listOf(rolled, task("b", "2026-10-16", 2.0))

        assertEquals(listOf(Triple("rolled", 3.0, null)), place(items, "rolled", TaskSectionKind.TODAY, "b", null))
    }

    @Test fun `no task is moved into the late group from another group`() {
        val items = listOf(task("late", "2026-10-13", 1.0), task("today", "2026-10-16", 1.0))

        assertTrue(place(items, "today", TaskSectionKind.LATE, "late", null).isEmpty())
    }

    @Test fun `hidden tasks of the day keep their place among the shown ones`() {
        val items = listOf(
            task("a", "2026-10-16", 1.0),
            task("hidden", "2026-10-16", 2.0),
            task("b", "2026-10-16", 3.0),
        )

        assertEquals(listOf(Triple("b", 1.5, null)), place(items, "b", TaskSectionKind.TODAY, "a", null))
    }
}
