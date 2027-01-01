package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.EventBindingRepository
import cz.alldots.app.domain.EventMergeRepository
import cz.alldots.app.domain.ItemChanges
import cz.alldots.app.domain.ItemMoveRepository
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.LastingIds
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempChangeMarks
import cz.alldots.app.domain.SharedCopiesRepository
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.SpaceDirectory
import cz.alldots.app.domain.TaskList
import cz.alldots.app.domain.TaskLists
import cz.alldots.app.domain.TaskRepository
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.map
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.merge
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/**
 * The projects a sheet of the tenant [own] offers, those of every tenant of [catalog], the move of the item to one of
 * another tenant, and the bringing of the person's own items into a shared project ([copies]).
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class ProjectChoices(
    val own: Tenant,
    val catalog: CatalogRepository,
    val moves: ItemMoveRepository,
    val copies: SharedCopiesRepository? = null,
    val lastingIds: LastingIds = LastingIds.Unchanged,
)

/**
 * Creates the ViewModels of the task lists and of the Podrobnosti sheet for the SDK in the umbrella module. Hidden
 * from Objective-C and Swift so that the repositories it takes stay out of the exported native API. [serverChanges]
 * are the server's reports that the calendar or the invitations changed, on which an open event reads its attendance
 * again. [calendarChanges] are those of the calendar of the same window, which shows the sheet's changes at once;
 * without them no calendar does. [undo] gets the steps of undo; without it none is stored. [foreignZone] reads the zone of the space the items are in unless the person's is
 * known to be the same; `null` in the personal tenant.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class WorkViewModelFactory(
    tasks: TaskRepository,
    items: ItemRepository,
    catalog: CatalogRepository,
    private val changes: ItemChanges,
    details: DetailRepositories,
    serverChanges: Flow<Unit>,
    calendarChanges: CalendarChanges = CalendarChanges(),
    undo: UndoCenter = UndoCenter { null },
    enabledAppModules: Flow<Set<AppModuleKey>> = emptyFlow(),
    access: SpaceAccess? = null,
    private val directory: SpaceDirectory? = null,
    lists: TaskLists = TaskLists { scope -> tasks.tasks(scope).map { TaskList(it) } },
    tenants: ItemTenants = ItemTenants(),
    me: () -> String? = { null },
    directoryOf: (String) -> SpaceDirectory? = { null },
    lostSpaces: Flow<String> = emptyFlow(),
    spaceChanges: Flow<Unit> = emptyFlow(),
    bindings: EventBindingRepository? = null,
    merges: EventMergeRepository? = null,
    foreignZone: (suspend () -> RepositoryResult<String?>)? = null,
    today: () -> String = ::deviceToday,
    choices: ProjectChoices? = null,
    lastingIds: LastingIds = LastingIds.Unchanged,
    changeMarks: SempChangeMarks? = null,
) {
    private val tasksDependencies = TasksDependencies(
        tasks,
        items,
        catalog,
        changes,
        details.habits,
        undo,
        enabledAppModules,
        lists,
        lostSpaces,
        spaceChanges,
        choices?.moves,
        tenants,
        me,
        directoryOf,
        lastingIds,
    )
    private val detailsDependencies =
        ItemDetailsDependencies(
            catalog,
            SheetWork(tasks, changes, ItemUndo(items, undo), today),
            details,
            merge(serverChanges, changes.elsewhere),
            calendarChanges,
            enabledAppModules,
            access,
            directory,
            bindings,
            merges,
            foreignZone,
            choices,
            tenants,
            changeMarks,
        )

    /** One new ViewModel per call; the caller owns it (see [ScreenViewModel]). [today] is `yyyy-MM-dd`. */
    fun tasksViewModel(today: () -> String, start: TasksStart): TasksViewModel =
        TasksViewModel(tasksDependencies, today, start)

    /** One new ViewModel per call: picks members of the space, [initial] the user ids that start marked. */
    fun memberPickerViewModel(directory: SpaceDirectory, initial: List<String>): MemberPickerViewModel =
        MemberPickerViewModel(directory, initial, changes.events)

    /** One new ViewModel per call; the caller owns it (see [ScreenViewModel]). */
    fun itemDetailsViewModel(kind: ItemKind, itemId: String): ItemDetailsViewModel =
        ItemDetailsViewModel(kind, itemId, detailsDependencies)
}
