package cz.alldots.app.presentation

import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.TaskSectionKind
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.core.TasksTab
import cz.alldots.app.domain.HabitsRepository
import cz.alldots.app.domain.IsoDate
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.TaskFilter
import cz.alldots.app.domain.TaskSections
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.foldForSearch
import kotlinx.coroutines.CancellationException

/** The projects the filter sheet offers, and every project as the tree that says what lies below each. */
internal class TasksCatalog(val projects: List<ProjectRef> = emptyList(), val tree: ProjectTree? = null)

/** [this] after a filter action; any other action leaves it as it is. */
internal fun TasksState.after(action: TasksAction): TasksState = when (action) {
    TasksAction.ToggleHideDone -> copy(hideDone = !hideDone)
    is TasksAction.SetProject -> copy(projectId = action.projectId)
    is TasksAction.SetFlaggedOnly -> copy(flaggedOnly = action.flaggedOnly)
    is TasksAction.SetHabitsOnly -> copy(habitsOnly = action.habitsOnly)
    is TasksAction.SetIncludeSubprojects -> copy(includeSubprojects = action.include)
    TasksAction.ClearFilters -> copy(projectId = null, flaggedOnly = false, habitsOnly = false)
    is TasksAction.Search -> copy(search = action.text.trim())
    else -> this
}

/** The day a task added on [this] tab starts on: today, except on the tabs of every task, where it has no day. */
internal fun TasksTab.newTaskDate(today: String): String? =
    if (this == TasksTab.ALL || this == TasksTab.ASSIGNED_TO_ME) null else today

/**
 * [this] with the groups, counts and options that [loaded], its filter, its search and its tab give on [today]. A task
 * closed a moment ago stays among the shown ones while it is in [lingering]. [habitSeries] are the series tracked as
 * habits, which mark their tasks and are what [habitsOnly] narrows to. Nothing is shaped before the tasks loaded,
 * or when [today] is no day.
 */
internal fun TasksState.shaped(
    loaded: List<WorkItem>,
    catalog: TasksCatalog,
    today: String,
    lingering: Set<String> = emptySet(),
    habitSeries: Set<String> = emptySet(),
): TasksState {
    val day = IsoDate.parse(today)
    if (phase != TasksPhase.CONTENT || day == null) return this
    val filter = TaskFilter(
        projectId,
        flaggedOnly,
        catalog.tree.takeIf { includeSubprojects },
        habitSeries.takeIf { habitsOnly },
    )
    val needle = foldForSearch(search)
    val matching = loaded.filter(filter::matches).filter { needle.isEmpty() || it.holds(needle) }
    val shown = if (hideDone) matching.filter { !it.isClosed || it.id in lingering } else matching
    val ownColors = catalog.projects.associate { it.id to it.color }
    val byId = loaded.associateBy { it.id }
    val parentIds = loaded.mapNotNullTo(mutableSetOf()) { it.parent?.id }
    val groups = TaskSections.group(shown, day, tab)
        .filter { it.items.isNotEmpty() || it.kind == TaskSectionKind.TODAY }
        .map { section ->
            val rows = section.items.nestedForDisplay().map { (task, depth) ->
                task.toRow(day, projectId, ownColors).copy(
                    habit = task.series?.seriesId in habitSeries,
                    depth = depth,
                    parentTrail = if (depth == 0) trailOf(task, byId) else emptyList(),
                    hasSubtasks = task.id in parentIds,
                    canOutdent = task.parent != null,
                )
            }
            val nesting = rows.map { row -> row.copy(nestTargets = nestTargets(row.id, rows, loaded, byId)) }
            TaskGroup(section.kind, nesting.map { it.copy(canIndent = nesting.indentTarget(it.id) != null) })
        }
    fun count(narrowed: TaskFilter): Int = loaded.count(narrowed::matches)
    return copy(
        groups = groups,
        openCount = matching.count { !it.isClosed },
        projectOptions = (catalog.projects + chosenOutsideCatalog(catalog, loaded)).map { project ->
            val narrowed = filter.copy(projectId = project.id)
            TaskFilterOption(project.id, project.title, project.color, count(narrowed), project.ancestors)
        },
        projectAllCount = count(filter.copy(projectId = null)),
        matchesNothing = (filter.isActive || needle.isNotEmpty()) && matching.isEmpty(),
        newTaskDate = tab.newTaskDate(today),
    )
}

internal fun WorkItem.holds(needle: String): Boolean =
    listOf(title, description, project?.title.orEmpty()).any { foldForSearch(it).contains(needle) }

/**
 * The chosen project when the catalog does not offer it (it is done or archived, or the catalog was read before it
 * existed), as a loaded task names it, so the filter still shows its name.
 */
private fun TasksState.chosenOutsideCatalog(catalog: TasksCatalog, loaded: List<WorkItem>): List<ProjectRef> {
    val chosen = projectId?.takeIf { id -> catalog.projects.none { it.id == id } } ?: return emptyList()
    return listOfNotNull(loaded.firstNotNullOfOrNull { task -> task.project?.takeIf { it.id == chosen } })
}

/** Done or skipped: a task that is no longer open. */
internal val WorkItem.isClosed: Boolean get() = status == TaskStatus.DONE || status == TaskStatus.WONT_DO

/**
 * A task's row. The project's colour is the project's own, as the filter options and the catalog give it, so one
 * project looks the same on every row; a project outside the catalog keeps the colour the task came with.
 */
internal fun WorkItem.toRow(today: IsoDate, filteredProjectId: String?, ownColors: Map<String, String?>): TaskRow {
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
        notes = description.trim(),
        done = done,
        flagged = flagged,
        date = day,
        timeFrom = schedule.timeFrom,
        timeTo = schedule.timeTo,
        movedFrom = planned.takeIf { movedForward },
        projectId = project?.id,
        projectTitle = project?.title,
        projectColor = project?.let { if (it.id in ownColors) ownColors[it.id] else it.color },
        repeat = repeat,
        repeatRule = repeatRule,
        overdue = !done && !skipped && dayDate != null && dayDate < today,
        missed = status == TaskStatus.MISSED,
        skipped = skipped,
        fromSubproject = filteredProjectId != null && project?.let { it.id != filteredProjectId } == true,
    )
}

/**
 * The series tracked as habits that still run, or `null` when they could not be read: a list without the habit marks
 * is better than none, so the caller keeps what it knew.
 */
internal suspend fun HabitsRepository.runningSeries(): Set<String>? {
    val result = try {
        load(1)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        null
    }
    val habits = (result as? RepositoryResult.Content)?.value?.habits
    return habits?.filter { !it.ended }?.mapTo(mutableSetOf()) { it.seriesId }
}
