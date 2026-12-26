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
import cz.alldots.app.domain.isInDayOf
import cz.alldots.app.domain.spaceId
import kotlinx.coroutines.CancellationException

/** The projects the filter sheet offers, and every project as the tree that says what lies below each. */
internal class TasksCatalog(val projects: List<ProjectRef> = emptyList(), val tree: ProjectTree? = null) {
    /** The shared spaces the person can only read. */
    private val viewerSpaces: Set<String> = tree?.let { all ->
        all.ids.mapNotNull { all.node(it) }.filter { it.readOnly }.mapNotNullTo(mutableSetOf()) { it.tenant.spaceId }
    }.orEmpty()

    /** Whether the person can only read [task]. */
    fun readsOnly(task: WorkItem): Boolean =
        task.tenant.spaceId in viewerSpaces || task.project?.let { tree?.node(it.id)?.readOnly } == true
}

/** [this] after a filter action; any other action leaves it as it is. */
internal fun TasksState.after(action: TasksAction): TasksState = when (action) {
    TasksAction.ToggleHideDone -> copy(hideDone = !hideDone)
    is TasksAction.SetProject -> copy(projectId = action.projectId)
    is TasksAction.SetFlaggedOnly -> copy(flaggedOnly = action.flaggedOnly)
    is TasksAction.SetHabitsOnly -> copy(habitsOnly = action.habitsOnly)
    is TasksAction.SetIncludeSubprojects -> copy(includeSubprojects = action.include)
    is TasksAction.SetAssignedToMeOnly -> copy(assignedToMeOnly = action.only)
    TasksAction.ClearFilters ->
        copy(projectId = null, flaggedOnly = false, habitsOnly = false, assignedToMeOnly = false)
    is TasksAction.Search -> copy(search = action.text.trim())
    else -> this
}

/** The day a task added on [this] tab starts on: today, except on the tabs of every task, where it has no day. */
internal fun TasksTab.newTaskDate(today: String): String? =
    if (this == TasksTab.ALL || this == TasksTab.ASSIGNED_TO_ME) null else today

/**
 * [this] with the groups, counts and options that [loaded], its filter, its search and its tab give on [today]. A task
 * closed a moment ago stays among the shown ones while it is in [lingering]. [habitSeries] are the series tracked as
 * habits, which mark their tasks and are what [habitsOnly] narrows to. Today and Planned leave out what is not in the
 * day of [TasksState.me]; subtasks still name their parents from the whole of [loaded]. [names] put names to the
 * assignees of the shared spaces. Nothing is shaped before the tasks loaded, or when [today] is no day.
 */
internal fun TasksState.shaped(
    loaded: List<WorkItem>,
    catalog: TasksCatalog,
    today: String,
    lingering: Set<String> = emptySet(),
    habitSeries: Set<String> = emptySet(),
    names: Map<String, MemberNames> = emptyMap(),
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
    val offersMine = catalog.projects.any { it.spaceId != null }
    val mineOnly = assignedToMeOnly && offersMine
    val inView = loaded.inViewOf(tab, me).filter { !mineOnly || me in it.assignees }
    val matching = inView.filter(filter::matches).filter { needle.isEmpty() || it.holds(needle) }
    val shown = matching.visible(hideDone, lingering)
    val ownColors = catalog.projects.associate { it.id to it.color }
    val byId = loaded.associateBy { it.id }
    val parentIds = loaded.mapNotNullTo(mutableSetOf()) { it.parent?.id }
    val groups = TaskSections.group(shown, day, tab)
        .filter { it.items.isNotEmpty() || it.kind == TaskSectionKind.TODAY }
        .map { section ->
            val rows = section.items.nestedForDisplay().map { (task, depth) ->
                val viewers = catalog.readsOnly(task)
                task.toRow(day, projectId, ownColors).copy(
                    spaceId = task.tenant.spaceId,
                    readOnly = viewers,
                    canDelete = !viewers,
                    projectShared = task.project?.let { catalog.tree?.node(it.id)?.shared } == true,
                    assignees = names[task.tenant.spaceId]?.views(task.assignees).orEmpty(),
                    habit = task.series?.seriesId in habitSeries,
                    depth = depth,
                    parentTrail = if (depth == 0) trailOf(task, byId) else emptyList(),
                    hasSubtasks = task.id in parentIds,
                    canOutdent = task.parent != null && !viewers,
                )
            }
            val nesting = rows.map { row -> row.copy(nestTargets = nestTargets(row.id, rows, loaded, byId)) }
            TaskGroup(section.kind, nesting.map { it.copy(canIndent = nesting.indentTarget(it.id) != null) })
        }
    fun count(narrowed: TaskFilter): Int = inView.count(narrowed::matches)
    return copy(
        groups = groups,
        openCount = matching.count { !it.isClosed },
        projectOptions = projectOptions(catalog, loaded, inView, filter),
        projectAllCount = count(filter.copy(projectId = null)),
        matchesNothing = (filter.isActive || mineOnly || needle.isNotEmpty()) && matching.isEmpty(),
        offersAssignedToMe = offersMine,
        assignedToMeOnly = mineOnly,
        newTaskDate = tab.newTaskDate(today),
    )
}

private fun List<WorkItem>.visible(hideDone: Boolean, lingering: Set<String>): List<WorkItem> =
    if (hideDone) filter { !it.isClosed || it.id in lingering } else this

private fun TasksState.projectOptions(
    catalog: TasksCatalog,
    loaded: List<WorkItem>,
    inView: List<WorkItem>,
    filter: TaskFilter,
): List<TaskFilterOption> = (catalog.projects + chosenOutsideCatalog(catalog, loaded)).map { project ->
    val narrowed = filter.copy(projectId = project.id)
    TaskFilterOption(
        project.id,
        project.title,
        project.color,
        inView.count(narrowed::matches),
        project.ancestors,
        project.spaceId,
        project.isShared,
    )
}

/** The tasks [tab] lists of [this] for [me]: on Today and Planned those in their day, else all of them. */
internal fun List<WorkItem>.inViewOf(tab: TasksTab, me: String?): List<WorkItem> =
    if (tab == TasksTab.TODAY || tab == TasksTab.PLANNED) filter { it.isInDayOf(me) } else this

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
