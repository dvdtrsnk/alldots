package cz.alldots.app.domain

import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.TaskSectionKind
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.core.TasksTab
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class TaskSectionsTest {
    private val today = checkNotNull(IsoDate.parse("2026-10-16"))

    private fun task(
        id: String,
        date: String?,
        from: String? = null,
        effective: String? = date,
        status: TaskStatus = TaskStatus.NOT_DONE,
        project: ProjectRef? = null,
        flagged: Boolean = false,
        seriesId: String? = null,
    ) = WorkItem(
        kind = ItemKind.TASK,
        id = id,
        version = "v",
        title = id,
        schedule = Schedule(date, from, null),
        status = status,
        effectiveDate = effective,
        project = project,
        flagged = flagged,
        series = seriesId?.let { SeriesPlace(it, date.orEmpty()) },
    )

    @Test fun `a task is in the group of its effective day`() {
        assertEquals(TaskSectionKind.LATE, TaskSections.kindOf(task("a", "2026-10-13"), today))
        assertEquals(TaskSectionKind.TODAY, TaskSections.kindOf(task("a", "2026-10-16"), today))
        assertEquals(TaskSectionKind.TOMORROW, TaskSections.kindOf(task("a", "2026-10-17"), today))
        assertEquals(TaskSectionKind.WEEK, TaskSections.kindOf(task("a", "2026-10-18"), today))
        assertEquals(TaskSectionKind.WEEK, TaskSections.kindOf(task("a", "2026-10-25"), today))
        assertEquals(TaskSectionKind.LATER, TaskSections.kindOf(task("a", "2026-10-26"), today))
        assertEquals(TaskSectionKind.NONE, TaskSections.kindOf(task("a", null, effective = null), today))
    }

    @Test fun `the server moved day wins over the planned day and a missing one falls back to it`() {
        val moved = task("a", "2026-10-13", effective = "2026-10-16")
        assertEquals(TaskSectionKind.TODAY, TaskSections.kindOf(moved, today))
        assertEquals(TaskSectionKind.TOMORROW, TaskSections.kindOf(task("a", "2026-10-17", effective = null), today))
    }

    @Test fun `a task done today stays in today whatever day it was planned for`() {
        val done = task("a", "2026-10-13", effective = "2026-10-13", status = TaskStatus.DONE)
        assertEquals(TaskSectionKind.TODAY, TaskSections.kindOf(done, today))
    }

    @Test fun `each tab shows its own groups and today is always one of them`() {
        assertEquals(listOf(TaskSectionKind.LATE, TaskSectionKind.TODAY), TaskSections.kinds(TasksTab.TODAY))
        assertEquals(5, TaskSections.kinds(TasksTab.PLANNED).size)
        assertTrue(TaskSectionKind.NONE in TaskSections.kinds(TasksTab.ALL))
        assertFalse(TaskSectionKind.NONE in TaskSections.kinds(TasksTab.PLANNED))
        val sections = TaskSections.group(emptyList(), today, TasksTab.TODAY)
        assertEquals(listOf(TaskSectionKind.LATE, TaskSectionKind.TODAY), sections.map { it.kind })
        assertTrue(sections.all { it.items.isEmpty() })
    }

    @Test fun `a group is ordered by day then start time then title`() {
        val items = listOf(
            task("c", "2026-10-16", from = "9:00"),
            task("b", "2026-10-16", from = "14:00"),
            task("a", "2026-10-16"),
            task("d", "2026-10-16", from = "09:00"),
            task("e", "2026-10-13", effective = "2026-10-13"),
        )

        val sections = TaskSections.group(items, today, TasksTab.TODAY)

        assertEquals(listOf("e"), sections[0].items.map { it.id })
        assertEquals(listOf("c", "d", "b", "a"), sections[1].items.map { it.id })
    }

    @Test fun `within a day the tasks put in place by hand come first in their order and then the others by time`() {
        val items = listOf(
            task("timed", "2026-10-16", from = "8:00"),
            task("second", "2026-10-16", from = "14:00").copy(manualOrder = 2.0),
            task("first", "2026-10-16").copy(manualOrder = 1.0),
            task("done late", "2026-10-13", status = TaskStatus.DONE).copy(manualOrder = 1.5),
            task("tomorrow", "2026-10-17").copy(manualOrder = 0.5),
        )

        val sections = TaskSections.group(items, today, TasksTab.PLANNED)

        assertEquals(listOf("first", "done late", "second", "timed"), sections[1].items.map { it.id })
        assertEquals(listOf("tomorrow"), sections[2].items.map { it.id })
    }

    @Test fun `tasks of a group the tab does not show drop out`() {
        val items = listOf(task("a", "2026-10-17"), task("b", null, effective = null))
        assertTrue(TaskSections.group(items, today, TasksTab.TODAY).all { it.items.isEmpty() })
        val planned = TaskSections.group(items, today, TasksTab.PLANNED)
        assertEquals(listOf("a"), planned.flatMap { section -> section.items.map { it.id } })
    }

    @Test fun `the filter narrows by project and flag`() {
        val work = ProjectRef("p1", "Alldots iOS")
        val home = ProjectRef("p2", "Koupelna")
        val inWork = task("a", null, project = work, flagged = true)
        val inHome = task("b", null, project = home)
        val none = task("c", null)
        val all = listOf(inWork, inHome, none)

        assertFalse(TaskFilter().isActive)
        assertTrue(TaskFilter().matches(none))
        assertEquals(listOf(inHome), all.filter(TaskFilter(projectId = "p2")::matches))
        assertEquals(listOf(inWork), all.filter(TaskFilter(flaggedOnly = true)::matches))
        assertEquals(emptyList(), all.filter(TaskFilter(projectId = "p2", flaggedOnly = true)::matches))
        assertTrue(TaskFilter(projectId = "p2").isActive)
        assertTrue(TaskFilter(flaggedOnly = true).isActive)
    }

    @Test fun `the habits filter keeps the tasks of the given series only`() {
        val habit = task("a", null, seriesId = "s1")
        val otherSeries = task("b", null, seriesId = "s2")
        val plain = task("c", null)
        val all = listOf(habit, otherSeries, plain)

        assertEquals(listOf(habit), all.filter(TaskFilter(habitSeries = setOf("s1"))::matches))
        assertEquals(emptyList(), all.filter(TaskFilter(habitSeries = emptySet())::matches))
        assertEquals(all, all.filter(TaskFilter(habitSeries = null)::matches))
        assertTrue(TaskFilter(habitSeries = setOf("s1")).isActive)
        assertTrue(TaskFilter(habitSeries = emptySet()).isActive)
    }

    private val tree = ProjectTree.of(
        listOf(
            ProjectNode("p1", "Parent project", null),
            ProjectNode("p2", "Child project", "p1"),
            ProjectNode("p3", "Grandchild project", "p2"),
            ProjectNode("p4", "Other project", null),
        ),
    )
    private val ofParent = task("a", null, project = ProjectRef("p1", "Parent project"))
    private val ofChild = task("b", null, project = ProjectRef("p2", "Child project"), flagged = true)
    private val ofGrandchild = task("c", null, project = ProjectRef("p3", "Grandchild project"))
    private val ofOther = task("d", null, project = ProjectRef("p4", "Other project"))
    private val tasks = listOf(ofParent, ofChild, ofGrandchild, ofOther, task("e", null))

    @Test fun `a filter with a subtree takes the tasks of every project below the chosen one`() {
        val filter = TaskFilter(projectId = "p1", subtree = tree)
        assertEquals(listOf(ofParent, ofChild, ofGrandchild), tasks.filter(filter::matches))
    }

    @Test fun `a filter on a subproject does not reach up to its parent`() {
        val filter = TaskFilter(projectId = "p2", subtree = tree)
        assertEquals(listOf(ofChild, ofGrandchild), tasks.filter(filter::matches))
    }

    @Test fun `a filter without a subtree is the project alone`() {
        assertEquals(listOf(ofParent), tasks.filter(TaskFilter(projectId = "p1")::matches))
    }

    @Test fun `the subtree and the flag both have to hold`() {
        val filter = TaskFilter(projectId = "p1", flaggedOnly = true, subtree = tree)
        assertEquals(listOf(ofChild), tasks.filter(filter::matches))
    }

    @Test fun `a chosen project the tree does not know stands for itself`() {
        val unknown = task("f", null, project = ProjectRef("p9", "Elsewhere"))
        assertEquals(listOf(unknown), (tasks + unknown).filter(TaskFilter(projectId = "p9", subtree = tree)::matches))
    }

    @Test fun `a subtree without a chosen project narrows nothing`() {
        assertEquals(tasks, tasks.filter(TaskFilter(subtree = tree)::matches))
    }
}
