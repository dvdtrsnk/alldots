package cz.alldots.app.domain

import cz.alldots.app.core.TaskSectionKind
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.core.TasksTab

/**
 * The narrowing of a task list the person chose: by project, to flagged tasks only, to the tasks of the series in
 * [habitSeries] (`null` for no such narrowing). With a [subtree], the project stands for itself and every project
 * below it; without one it is the project alone.
 */
data class TaskFilter(
    val projectId: String? = null,
    val flaggedOnly: Boolean = false,
    val subtree: ProjectTree? = null,
    val habitSeries: Set<String>? = null,
) {
    val isActive: Boolean get() = projectId != null || flaggedOnly || habitSeries != null

    private val projectIds: Set<String>? = projectId?.let { subtree?.subtreeOf(it) ?: setOf(it) }

    fun matches(item: WorkItem): Boolean =
        (projectIds == null || item.project?.id in projectIds) &&
            (!flaggedOnly || item.flagged) &&
            (habitSeries == null || item.series?.seriesId in habitSeries)
}

/** A group of a task list. */
data class TaskSection(val kind: TaskSectionKind, val items: List<WorkItem>)

/** Groups tasks by the day they are on, as the Tasks board does. */
object TaskSections {
    private const val WEEK_DAYS = 9
    private const val NO_DATE = "9999-99-99"
    private const val NO_TIME = "99:99"

    /** The groups [tab] shows, in order. */
    fun kinds(tab: TasksTab): List<TaskSectionKind> = when (tab) {
        TasksTab.TODAY -> listOf(TaskSectionKind.LATE, TaskSectionKind.TODAY)
        TasksTab.PLANNED -> listOf(
            TaskSectionKind.LATE,
            TaskSectionKind.TODAY,
            TaskSectionKind.TOMORROW,
            TaskSectionKind.WEEK,
            TaskSectionKind.LATER,
        )
        TasksTab.ALL, TasksTab.ASSIGNED_TO_ME -> TaskSectionKind.entries
    }

    /**
     * The group of [item] on [today]: by its effective day, which the server moves forward at midnight for a task not
     * done. A task done today belongs to today whatever day it was planned for.
     */
    fun kindOf(item: WorkItem, today: IsoDate): TaskSectionKind {
        val day = (item.effectiveDate ?: item.schedule.date)?.let(IsoDate::parse) ?: return TaskSectionKind.NONE
        val distance = today.daysUntil(day)
        return when {
            distance < 0 -> {
                val closed = item.status == TaskStatus.DONE || item.status == TaskStatus.WONT_DO
                if (closed) TaskSectionKind.TODAY else TaskSectionKind.LATE
            }
            distance == 0 -> TaskSectionKind.TODAY
            distance == 1 -> TaskSectionKind.TOMORROW
            distance <= WEEK_DAYS -> TaskSectionKind.WEEK
            else -> TaskSectionKind.LATER
        }
    }

    /**
     * [items] grouped for [tab], each group ordered by the day each task stands on ([dayOf]), then by the place the
     * person gave it among the tasks of that day ([WorkItem.manualOrder]), the tasks without one after those with one
     * by start time and title. Tasks of no shown group drop out.
     */
    fun group(items: List<WorkItem>, today: IsoDate, tab: TasksTab): List<TaskSection> {
        val byKind = items.groupBy { kindOf(it, today) }
        return kinds(tab).map { kind ->
            TaskSection(kind, (byKind[kind] ?: emptyList()).sortedWith(order(today)))
        }
    }

    /**
     * The day [item] stands on in a list on [today] (`YYYY-MM-DD`), `null` for no day: today for a task in the today
     * group, otherwise its effective day.
     */
    fun dayOf(item: WorkItem, today: IsoDate): String? = when (kindOf(item, today)) {
        TaskSectionKind.TODAY -> today.toString()
        TaskSectionKind.LATE, TaskSectionKind.TOMORROW, TaskSectionKind.WEEK, TaskSectionKind.LATER,
        TaskSectionKind.NONE,
        -> item.effectiveDate ?: item.schedule.date
    }

    /** The order of the tasks of a group on [today]. */
    fun order(today: IsoDate): Comparator<WorkItem> = compareBy<WorkItem>(
        { dayOf(it, today) ?: NO_DATE },
        { it.manualOrder == null },
        { it.manualOrder },
        { it.schedule.timeFrom?.padStart(TIME_WIDTH, '0') ?: NO_TIME },
        { it.title.lowercase() },
    )

    /** The first day of a group on [today], `null` for the group without a day and for the late one. */
    fun firstDay(kind: TaskSectionKind, today: IsoDate): String? = when (kind) {
        TaskSectionKind.LATE, TaskSectionKind.NONE -> null
        TaskSectionKind.TODAY -> today.toString()
        TaskSectionKind.TOMORROW -> today.plusDays(1).toString()
        TaskSectionKind.WEEK -> today.plusDays(2).toString()
        TaskSectionKind.LATER -> today.plusDays(WEEK_DAYS + 1).toString()
    }

    private const val TIME_WIDTH = 5
}
