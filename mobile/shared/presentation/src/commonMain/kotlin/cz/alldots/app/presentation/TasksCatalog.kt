package cz.alldots.app.presentation

import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.TaskSectionKind
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.domain.IsoDate
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.TaskFilter
import cz.alldots.app.domain.TaskSections
import cz.alldots.app.domain.WorkItem

/** The projects the filter sheet offers, and every project as the tree that says what lies below each. */
internal class TasksCatalog(val projects: List<ProjectRef> = emptyList(), val tree: ProjectTree? = null)

/** [this] after a filter action; any other action leaves it as it is. */
internal fun TasksState.after(action: TasksAction): TasksState = when (action) {
    TasksAction.ToggleHideDone -> copy(hideDone = !hideDone)
    is TasksAction.SetProject -> copy(projectId = action.projectId)
    is TasksAction.SetFlaggedOnly -> copy(flaggedOnly = action.flaggedOnly)
    is TasksAction.SetIncludeSubprojects -> copy(includeSubprojects = action.include)
    TasksAction.ClearFilters -> copy(projectId = null, flaggedOnly = false)
    else -> this
}

/**
 * [this] with the groups, counts and options that [loaded], its filter and its tab give on [today]. Nothing is shaped
 * before the tasks loaded, or when [today] is no day.
 */
internal fun TasksState.shaped(loaded: List<WorkItem>, catalog: TasksCatalog, today: String): TasksState {
    val day = IsoDate.parse(today)
    if (phase != TasksPhase.CONTENT || day == null) return this
    val filter = TaskFilter(projectId, flaggedOnly, catalog.tree.takeIf { includeSubprojects })
    val matching = loaded.filter(filter::matches)
    val shown = if (hideDone) matching.filter { !it.isClosed } else matching
    val groups = TaskSections.group(shown, day, tab)
        .filter { it.items.isNotEmpty() || it.kind == TaskSectionKind.TODAY }
        .map { section -> TaskGroup(section.kind, section.items.map { it.toRow(day, projectId) }) }
    fun count(narrowed: TaskFilter): Int = loaded.count(narrowed::matches)
    return copy(
        groups = groups,
        openCount = matching.count { !it.isClosed },
        projectOptions = (catalog.projects + chosenOutsideCatalog(catalog, loaded)).map { project ->
            val narrowed = filter.copy(projectId = project.id)
            TaskFilterOption(project.id, project.title, project.color, count(narrowed), project.ancestors)
        },
        projectAllCount = count(filter.copy(projectId = null)),
        matchesNothing = filter.isActive && matching.isEmpty(),
    )
}

/**
 * The chosen project when the catalog does not offer it (it is done or archived, or the catalog was read before it
 * existed), as a loaded task names it, so the filter still shows its name.
 */
private fun TasksState.chosenOutsideCatalog(catalog: TasksCatalog, loaded: List<WorkItem>): List<ProjectRef> {
    val chosen = projectId?.takeIf { id -> catalog.projects.none { it.id == id } } ?: return emptyList()
    return listOfNotNull(loaded.firstNotNullOfOrNull { task -> task.project?.takeIf { it.id == chosen } })
}

/** Done or skipped: a task that is no longer open. */
private val WorkItem.isClosed: Boolean get() = status == TaskStatus.DONE || status == TaskStatus.WONT_DO

private fun WorkItem.toRow(today: IsoDate, filteredProjectId: String?): TaskRow {
    val moved = effectiveDate
    val day = moved ?: schedule.date
    val planned = schedule.date
    val movedForward = planned != null && moved != null && planned < moved
    val dayDate = day?.let(IsoDate::parse)
    val done = status == TaskStatus.DONE
    val skipped = status == TaskStatus.WONT_DO
    return TaskRow(
        id = id,
        title = title,
        done = done,
        flagged = flagged,
        date = day,
        timeFrom = schedule.timeFrom,
        timeTo = schedule.timeTo,
        movedFrom = planned.takeIf { movedForward },
        projectTitle = project?.title,
        projectColor = project?.color,
        repeat = repeat,
        repeatRule = repeatRule,
        overdue = !done && !skipped && dayDate != null && dayDate < today,
        missed = status == TaskStatus.MISSED,
        skipped = skipped,
        fromSubproject = filteredProjectId != null && project?.let { it.id != filteredProjectId } == true,
    )
}
