package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.ItemMoveRefusal
import cz.alldots.app.core.LockRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarItemEdit
import cz.alldots.app.domain.CalendarItemEditStep
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.Choices
import cz.alldots.app.domain.ClockTime
import cz.alldots.app.domain.EventAttendanceRepository
import cz.alldots.app.domain.EventBindingRepository
import cz.alldots.app.domain.EventMergeRepository
import cz.alldots.app.domain.EventSharing
import cz.alldots.app.domain.HabitsRepository
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.ItemChanges
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.ScheduleRules
import cz.alldots.app.domain.SharedEvent
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.SpaceDirectory
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.holding
import cz.alldots.app.domain.isInDayOf
import cz.alldots.app.domain.movesToAnotherTenant
import cz.alldots.app.domain.pathMatches
import cz.alldots.app.domain.projectsOf
import cz.alldots.app.domain.spaceId
import cz.alldots.app.domain.tenant
import cz.alldots.app.domain.then
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

private const val PEOPLE_RELATION = "people"

/**
 * What the Podrobnosti sheet is made of: one item, the catalogs it picks from, the signal to the open lists, an
 * event's attendance, [reloads], the reports that the calendar or the invitations changed,
 * [calendar], through which the calendar of the window shows the sheet's changes before the server answers them, and
 * [foreignZone], which reads the zone of the item's space unless the person's is known to be the same; `null` in the
 * personal tenant.
 */
internal class ItemDetailsDependencies(
    val catalog: CatalogRepository,
    val work: SheetWork,
    details: DetailRepositories,
    val reloads: Flow<Unit>,
    val calendar: CalendarChanges,
    val enabledAppModules: Flow<Set<AppModuleKey>> = emptyFlow(),
    val access: SpaceAccess? = null,
    val directory: SpaceDirectory? = null,
    val sharing: EventSharing? = null,
    val bindings: EventBindingRepository? = null,
    val merges: EventMergeRepository? = null,
    val foreignZone: (suspend () -> RepositoryResult<String?>)? = null,
    /** The projects of every tenant and the move between them; `null` where the item cannot leave its tenant. */
    val choices: ProjectChoices? = null,
    /** Which tenant holds an item the sheet shows from another one. */
    val tenants: ItemTenants = ItemTenants(),
) {
    val changes: ItemChanges get() = work.changes
    val undo: ItemUndo get() = work.undo
    val items: ItemRepository get() = undo.items
    val attendance: EventAttendanceRepository = details.attendance
    val habits: HabitsRepository = details.habits
}

/**
 * The edits of a Podrobnosti sheet, which run in [scope] one at a time in the order they were asked for, and the
 * requests that move the event out of the personal calendar, which run [afterEdits]. The other requests of the sheet (a
 * delete, invitations, the habit, a dismissed merge) take no turn here.
 */
internal class ItemDetailsWrites(val scope: CoroutineScope) {
    private val turn = Mutex()
    private var failures = 0

    suspend fun inTurn(write: suspend () -> Unit) = turn.withLock { write() }

    /** An edit did not reach the server. */
    fun failed() {
        failures += 1
    }

    /**
     * Runs [send] once every edit asked for before this call ended, or [unsent] when one of them failed since: the
     * event would leave without that edit, and what the person is told is why it failed.
     */
    fun afterEdits(send: suspend () -> Unit, unsent: () -> Unit) {
        val failedBefore = failures
        scope.launch { inTurn { if (failures == failedBefore) send() else unsent() } }
    }
}

/** The repositories only the Podrobnosti sheet reads: the attendance of an event and the habit of a task. */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class DetailRepositories(val attendance: EventAttendanceRepository, val habits: HabitsRepository)

/**
 * The Podrobnosti sheet of one task or event. Every edit shows at once and is written in turn, each naming the version
 * the one before it produced and, when the item was read again since, what the person saw where it writes; a write that
 * fails shows a notice and loads the item again, so that the sheet shows what the server holds, unless another write is
 * under way, which brings the item itself. In the personal tenant a refused change is first made once more over the item
 * as it is then; in a space it is not, since it would replace what another member wrote. Moving a personal event into a
 * space and accepting its merge wait for the edits before them and are not sent after one that failed
 * ([ItemDetailsWrites]); until they end no edit is taken, and a notice says so. Text typed into a field arrives only
 * when it is committed. A change of the title, the place or the time of an occurrence of a repeating event first asks
 * whether it is for this occurrence alone or for the later ones too, and is written once it is answered; for the later
 * ones, the series is split at the occurrence. A change of the title, the place or the time is told to the calendar
 * ([CalendarChanges.edits]) as it is made and again when its write ended or failed, so the calendar shows it as the
 * sheet does.
 *
 * The item is read again whenever the server reports a change of the calendar or the invitations, or the window
 * learns of a change made outside it ([ItemChanges.elsewhere]; the window's own writes, this sheet's included, are not
 * read back), unless a write of the sheet is under way: an item the server no longer has closes the sheet
 * as a delete does, and any other failed read keeps what the sheet shows.
 *
 * An event also shows its meeting's attendance, read after the item, again with every load of the item and whenever
 * the server reports a change of the calendar or the invitations; a failed read keeps what the sheet shows. An answer
 * shows at once and stays shown until a read returns it or the sheet is left, because the provider applies it later.
 * Invitees added or removed show at once until the next read after the server took the change. An answer or a change
 * the server refuses shows a notice and the attendance as read.
 */
@Suppress("TooManyFunctions") // The one owner of the sheet: each way it changes is a function.
class ItemDetailsViewModel internal constructor(
    private val kind: ItemKind,
    private val itemId: String,
    private val dependencies: ItemDetailsDependencies,
) : ScreenViewModel<ItemDetailsState, ItemDetailsAction, ItemDetailsEffect>(
    ItemDetailsState(kind = kind, inSpace = dependencies.access != null),
) {
    private var item: WorkItem? = null
    private var choices: Choices? = null
    private var ownChoices: List<EntityRef> = emptyList()
    private var names: MemberNames? = null
    private var loadJob: Job? = null
    private var timezone: String? = null
    private var zoneJob: Job? = null
    private var choicesJob: Job? = null
    private val writes = ItemDetailsWrites(viewModelScope)
    private var pendingWrites = 0

    /** Grows with every write as it begins and as it is stored; an item read across that is older than the sheet's. */
    private var revision = 0

    /** Whether anything the person did in the sheet is still being written. */
    private val saving: Boolean
        get() = pendingWrites > 0 || habit?.saving == true || subtasks?.saving == true || meeting?.saving == true

    private val refusals = SheetRefusals(dependencies.access, ::masterId)

    /** The change waiting for the answer to [ItemDetailsState.askingScope]. */
    private var scoped: SheetChange? = null

    private val bringing =
        bringFlow(viewModelScope, dependencies.choices, { asked -> update { it.copy(bring = asked) } }) { kind ->
            update { it.copy(notice = Failed(kind)) }
        }

    /** What the writes left that were answered while later ones waited. */
    private val answered = AnsweredWrites()

    /**
     * The changes that were not made, each with the one that sets what the sheet showed in its place before. A field
     * typed into meanwhile was typed over the change, whose value the item does not hold.
     */
    private val notMade = mutableMapOf<ItemChange, ItemChange>()

    /** The number of the repetition shown, and the version of the item that last showed the one before it. */
    private var repeatRevision = 0
    private var earlierRepeatVersion: String? = null
    private val meeting: EventAttendanceFlow? = if (kind == ItemKind.EVENT) {
        EventAttendanceFlow(
            dependencies.attendance,
            viewModelScope,
            eventId = { item?.id ?: itemId },
            changed = { publish() },
            failed = { failure -> update { it.copy(notice = Failed(failure)) } },
        )
    } else {
        null
    }

    /** A read found the event gone while a share was removing it, so the sheet did not close for that read. */
    private var goneWhileSharing = false

    // Only a personal event moves into a space.
    private val share: ItemShareFlow? =
        dependencies.sharing?.takeIf { kind == ItemKind.EVENT && dependencies.access == null }?.let { sharing ->
            ItemShareFlow(
                sharing,
                writes,
                eventId = { item?.id ?: itemId },
                changed = { publish() },
                answered = { event ->
                    when {
                        event != null -> leaveFor(event)
                        // The share did not remove the event after all: the read that was ignored is made again.
                        goneWhileSharing -> {
                            goneWhileSharing = false
                            reread()
                        }
                    }
                },
                failed = { failure -> update { it.copy(notice = Failed(failure)) } },
            )
        }

    // Only a personal event can be merged into an event of a space.
    private val merge: ItemMergeFlow? =
        dependencies.merges?.takeIf { kind == ItemKind.EVENT && dependencies.access == null }?.let { merges ->
            ItemMergeFlow(
                merges,
                writes,
                eventId = ::masterId,
                changed = { publish() },
                merged = { event -> leaveFor(event) },
                failed = { failure -> update { it.copy(notice = Failed(failure)) } },
            )
        }

    // Only an event of a space can be synced with a member's calendar.
    private val calendarBinding: ItemBindingFlow? =
        dependencies.bindings?.takeIf { kind == ItemKind.EVENT && dependencies.access != null }?.let { bindings ->
            ItemBindingFlow(
                bindings,
                viewModelScope,
                eventId = ::masterId,
                members = { userIds ->
                    names = dependencies.directory?.namesFor(userIds, names) ?: names
                    names?.views(userIds).orEmpty()
                },
                changed = { publish() },
            )
        }

    private val habit: ItemHabitFlow? = if (kind == ItemKind.TASK) {
        ItemHabitFlow(
            dependencies.habits,
            viewModelScope,
            seriesId = { item?.series?.seriesId?.takeIf { habitsEnabled } },
            changed = { publish() },
            failed = { failure -> update { it.copy(notice = Failed(failure)) } },
            announce = { dependencies.changes.announce() },
        )
    } else {
        null
    }

    private val subtasks: ItemSubtasksFlow? = if (kind == ItemKind.TASK) {
        ItemSubtasksFlow(
            dependencies.work,
            viewModelScope,
            task = { item },
            changed = { publish() },
            failed = { failure -> update { it.copy(notice = Failed(failure)) } },
        )
    } else {
        null
    }

    /** Whether the Habits app module is on; the habit switch is offered only then. */
    private var habitsEnabled = false

    /** The move to a project of another tenant; after it the sheet is left and reads nothing more. */
    private val moveFlow: ItemMoveFlow? = dependencies.choices?.let { choices ->
        ItemMoveFlow(
            viewModelScope,
            choices.moves,
            show = { view -> showMove(view) },
            moved = { movedId, to ->
                left = true
                dependencies.changes.announce()
                emit(ItemDetailsEffect.Moved(movedId, to.spaceId))
            },
        )
    }
    private var goneWhileMoving = false
    private var handMadeSpace = false
    private var left = false

    private var readOnly = dependencies.access?.readOnly?.value == true

    /** Whether the sheet is the member's own view of an event of a space, where their personal values live. */
    private val ownsValues = kind == ItemKind.EVENT && dependencies.access != null

    init {
        followReadOnly(dependencies.access) { only ->
            readOnly = only
            update { it }
        }
        dependencies.access?.let { access ->
            viewModelScope.launch { access.bindingRefusals.collect { showBindingRefusal() } }
            // The refused change is gone from what the device keeps, and the lock may be new, so both are read again.
            viewModelScope.launch { access.lockRefusals.collect { if (showLockRefusal() && item != null) reread() } }
        }
        followAppModule(dependencies.enabledAppModules, AppModuleKey.HABITS) { enabled ->
            habitsEnabled = enabled
            if (enabled) habit?.refresh()
            publish()
        }
        load(silent = false)
        reloadOnChanges(dependencies.reloads) {
            if (item != null) reread()
        }
    }

    override val lifelong: (ItemDetailsState) -> ItemDetailsState
        get() = { state ->
            state.copy(
                inSpace = dependencies.access != null,
                readOnly = readOnly,
                ownValuesOfSeries = readOnly && item?.isUnstoredOccurrence == true,
                timezone = timezone,
            )
        }

    @Suppress("CyclomaticComplexMethod") // One branch per action.
    override fun onAction(action: ItemDetailsAction) {
        if (action.ignoredBy(this, readOnly) || (calendarLocked && action.changesCalendar())) return
        when (action) {
            ItemDetailsAction.Retry -> load(silent = false)
            ItemDetailsAction.DismissNotice ->
                update { it.copy(notice = null, bindingRefused = false, refusal = null) }
            ItemDetailsAction.LoadChoices, is ItemDetailsAction.SearchProjects -> chooseProjects(action)
            ItemDetailsAction.Delete ->
                if (staying()) delete(undoable = true) { dependencies.items.delete(it.kind, it.id) }
            ItemDetailsAction.DeleteFollowing ->
                if (staying()) delete(undoable = false) { dependencies.items.deleteFollowing(it) }
            // The change was asked for while the person could still make it: a locked sheet only ends the question.
            is ItemDetailsAction.ApplyScope ->
                answerScope(action.scope.takeUnless { readOnly || calendarLocked || !staying() })
            ItemDetailsAction.CancelScope -> answerScope(null)
            is ItemDetailsAction.AnswerAttendance, is ItemDetailsAction.Invite, is ItemDetailsAction.RemoveAttendee ->
                meeting?.handle(action)
            is ItemDetailsAction.Subtasks -> subtasks?.handle(action)
            is ItemDetailsAction.OpenPerson -> emit(ItemDetailsEffect.ShowPerson(action.personId))
            is ItemDetailsAction.TogglePerson ->
                if (staying() && !bringsPerson(action.personId)) edit(action)
            ItemDetailsAction.ConfirmBring -> bringing?.confirm()
            ItemDetailsAction.LinkOnlyForMe -> bringing?.onlyForMe()
            ItemDetailsAction.DismissBring -> bringing?.dismiss()
            is ItemDetailsAction.LoadShareProjects -> share?.loadProjects(action.spaceId)
            is ItemDetailsAction.ShareToSpace -> share?.share(action.spaceId, action.projectId, action.privateDetails)
            ItemDetailsAction.DismissShareRefusal -> share?.dismissRefusal()
            is ItemDetailsAction.AcceptMerge -> merge?.accept(action.proposalId)
            is ItemDetailsAction.DismissMerge -> merge?.dismiss(action.proposalId)
            ItemDetailsAction.DismissMergeRefusal -> merge?.dismissRefusal()
            ItemDetailsAction.ConfirmMove -> moveFlow?.confirm()
            ItemDetailsAction.DismissMove -> moveFlow?.dismiss()
            is ItemDetailsAction.SetHabit ->
                if (habitsEnabled) habit?.set(action.on) { edit(ItemDetailsAction.SetRepeat(TaskRepeat.DAILY)) }
            is ItemDetailsAction.SetTitle, ItemDetailsAction.ToggleDone, ItemDetailsAction.Skip,
            is ItemDetailsAction.SetDescription,
            is ItemDetailsAction.SetPlace, is ItemDetailsAction.SetFlagged, is ItemDetailsAction.SetReminder,
            is ItemDetailsAction.SetDate,
            is ItemDetailsAction.SetTimed, is ItemDetailsAction.SetEnded, is ItemDetailsAction.SetTimeFrom,
            is ItemDetailsAction.SetTimeTo, is ItemDetailsAction.SetAllDay, is ItemDetailsAction.SetRepeat,
            is ItemDetailsAction.SetRepeatRule, ItemDetailsAction.SkipOccurrence, is ItemDetailsAction.SetSeriesEnd,
            is ItemDetailsAction.RemoveFile,
            is ItemDetailsAction.Unlink, is ItemDetailsAction.Relink, is ItemDetailsAction.SetAssignees,
            is ItemDetailsAction.SetStart, is ItemDetailsAction.SetEnd, is ItemDetailsAction.SetAlert,
            is ItemDetailsAction.SetTravel, is ItemDetailsAction.SetUrl, is ItemDetailsAction.SelectCalendar,
            is ItemDetailsAction.SetResponse, is ItemDetailsAction.SetPrivateNote, is ItemDetailsAction.SetInMyDay,
            -> if (staying()) edit(action)
            is ItemDetailsAction.SelectProject -> if (staying()) selectProject(action)
        }
    }

    /** Whether the fields the calendar holds cannot be changed; never for a task or a personal event. */
    private val calendarLocked: Boolean get() = calendarBinding?.allowsCalendar(dependencies.directory?.me) == false

    /**
     * Whether the event stays where it is. While a share or an accepted merge takes it out of the personal calendar, or
     * once one did, a change could only wait for it and then find the event gone, so the person is told that it was not
     * made.
     */
    private fun staying(): Boolean {
        val leaving = share?.leaving == true || merge?.merging == true || moveFlow?.sent == true || left
        if (leaving) update { it.copy(notice = Failed(FailureKind.REJECTED)) }
        return !leaving
    }

    /** A project of the item's own tenant is an edit; one of another tenant, or leaving a shared one, is a move. */
    private fun selectProject(action: ItemDetailsAction.SelectProject) {
        val flow = moveFlow
        val space = dependencies.choices?.own as? Tenant.Space
        val current = item ?: return
        // Whether the space is one made by hand is known with its projects.
        if (space != null && choices == null) return selectOnceChosen(action)
        val own = dependencies.choices?.own
        val project = action.projectId?.let { id -> choices?.projects?.firstOrNull { it.id == id } }
        val from = own?.let { dependencies.tenants.of(current.id, it) }
        val leaves = from != null && !handMadeSpace &&
            movesToAnotherTenant(from, current.project?.id, action.projectId, project)
        when {
            flow == null || !leaves -> edit(action)
            project?.readOnly == true -> flow.refuse(ItemMoveRefusal.READ_ONLY)
            else -> writes.afterEdits(send = { move(flow, from, project) }, unsent = {})
        }
    }

    private fun selectOnceChosen(action: ItemDetailsAction.SelectProject) {
        chooseProjects(ItemDetailsAction.LoadChoices)
        viewModelScope.launch {
            choicesJob?.join()
            if (choices == null) {
                update { it.copy(notice = Failed(FailureKind.UNAVAILABLE)) }
            } else if (staying()) {
                selectProject(action)
            }
        }
    }

    /**
     * Asks for the move of the item: of an event of a series the whole series, of a task the task itself, which an
     * occurrence that is not stored becomes first.
     */
    private suspend fun move(flow: ItemMoveFlow, from: Tenant, project: ProjectRef?) {
        var current = item ?: return
        if (current.kind == ItemKind.TASK && current.isUnstoredOccurrence) {
            val stored = dependencies.items.guardedUpdate(current, ItemChange.Project(current.project?.id))
            currentCoroutineContext().ensureActive()
            when (stored) {
                is RepositoryResult.Failure -> return update { it.copy(notice = Failed(stored.kind)) }
                is RepositoryResult.Content -> {
                    accept(stored.value)
                    current = stored.value
                }
            }
        }
        val moved = current.series?.seriesId?.takeIf { current.kind == ItemKind.EVENT } ?: current.id
        flow.request(moved, current.title, from, project)
    }

    private fun showMove(view: ItemMoveView) {
        // The move did not remove the item after all: the read that was ignored is made again.
        val stayed = view.refusal != null || view.failure != null
        if (!view.working && stayed && goneWhileMoving) {
            goneWhileMoving = false
            reread()
        }
        update { it.copy(move = view) }
    }

    /** Asks before a person of the person's own is shown to the members of a shared project; `false` for another. */
    private fun bringsPerson(personId: String): Boolean {
        val asking = bringing
        val source = dependencies.choices?.copies
        val spaceId = dependencies.choices?.own?.spaceId
        val current = item?.takeIf { shown -> shown.people.none { it.id == personId } }
        val found = ownChoices.firstOrNull { it.id == personId }
        if (asking == null || source == null || spaceId == null || current == null || found == null) return false
        asking.ask(
            BringRequest(
                itemId = personId,
                name = found.title,
                kind = BringKind.PERSON,
                spaceId = spaceId,
                link = { copy -> addCopy(EntityRef(copy.itemId, found.title), personId) },
                onlyForMe = { source.linkOwn(spaceId, current.id, PEOPLE_RELATION, personId) },
                finished = { load(silent = true) },
            ),
        )
        return true
    }

    /** Offers [copy] as a person of the project instead of the original and adds it to the item. */
    private fun addCopy(copy: EntityRef, originalId: String): RepositoryResult<Unit> {
        choices = choices?.let { it.copy(people = it.people + copy) }
        ownChoices = ownChoices.filter { it.id != originalId }
        publish()
        edit(ItemDetailsAction.TogglePerson(copy.id))
        return RepositoryResult.Content(Unit)
    }

    /** The person's own people with no copy in the shared project, none for a member who only reads. */
    private suspend fun ownPeople(): List<EntityRef> {
        val source = dependencies.choices?.copies
        val spaceId = dependencies.choices?.own?.spaceId
        if (source == null || spaceId == null || readOnly) return emptyList()
        return (source.own(spaceId, PEOPLE_RELATION, "") as? RepositoryResult.Content)?.value.orEmpty()
            .map { EntityRef(it.id, it.title) }
    }

    private fun edit(action: ItemDetailsAction) {
        val current = item ?: return
        val change = ItemDetailsChanges.of(
            action,
            current,
            ownValues = ownsValues,
            inMyDay = dependencies.access != null,
            me = dependencies.directory?.me,
        ) ?: return
        // An editor of the repetition that opened with an earlier one names a version from before the change of it.
        val opened = (action as? ItemDetailsAction.SetRepeatRule)?.revision ?: repeatRevision
        val made = SheetChange(
            change,
            shown = action.over() ?: current.holding(change),
            repeatVersion = earlierRepeatVersion.takeIf { opened != repeatRevision },
        )
        if (current.asksScope(change)) {
            scoped = made
            update { it.copy(askingScope = true) }
        } else {
            write(current, made)
        }
    }

    /**
     * Writes the change that asked for [scope]; without one (cancelled) the change is dropped and the sheet shows the
     * item as it was before it. The question ends in the same state that shows the answer, so no state in between
     * shows the item without the change.
     */
    private fun answerScope(scope: CalendarChangeScope?) {
        val change = scoped
        val current = item
        scoped = null
        when {
            change == null || current == null -> update { it.copy(askingScope = false) }
            scope == null -> publish(asking = false)
            else -> write(current, change, following = scope == CalendarChangeScope.FUTURE_EVENTS, asking = false)
        }
    }

    /** Reads the zone beside the item, which shows without waiting for it; a failed read keeps what is shown. */
    private fun readZone() {
        val read = dependencies.foreignZone ?: return
        zoneJob?.cancel()
        zoneJob = viewModelScope.launch {
            val zone = try {
                read()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            }
            ensureActive()
            if (zone is RepositoryResult.Content) {
                timezone = zone.value
                update { it }
            }
        }
    }

    private fun load(silent: Boolean) {
        if (left) return
        readZone()
        loadJob?.cancel()
        if (!silent) update { it.copy(phase = ItemDetailsPhase.LOADING, failure = null) }
        val asOf = revision
        loadJob = viewModelScope.launch {
            val result = try {
                // The item's own id, once a write stored an occurrence of a series under one.
                dependencies.items.load(kind, item?.id ?: itemId)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            }
            ensureActive()
            if (silent && pendingWrites > 0) return@launch
            if (asOf != revision) return@launch readBeside()
            when (result) {
                is RepositoryResult.Failure -> update {
                    if (silent) {
                        it.copy(notice = it.notice ?: Failed(result.kind))
                    } else {
                        it.copy(phase = ItemDetailsPhase.ERROR, failure = result.kind)
                    }
                }
                is RepositoryResult.Content -> show(result.value, asOf)
            }
        }
    }

    /**
     * Shows [found], the item as it was read since [asOf], and reads what the sheet shows beside it. An item the sheet
     * wrote past while the names of its members were read is dropped.
     */
    private suspend fun show(found: WorkItem, asOf: Int) {
        names = dependencies.directory?.namesFor(found.mentionedUsers(), names) ?: names
        currentCoroutineContext().ensureActive()
        if (asOf != revision) return readBeside()
        answered.clear()
        hold(found)
        publish()
        showBindingRefusal()
        showLockRefusal()
        readBeside()
        habit?.refresh()
        subtasks?.refresh()
        if (found.onWritableAccountCalendar) share?.loadSpaces()
    }

    /** Reads what no write of the item brings: the attendance, the calendar bindings and the merge proposals. */
    private fun readBeside() {
        meeting?.load()
        calendarBinding?.load()
        merge?.load()
    }

    /**
     * Reads the item again after a change elsewhere; an answer the sheet wrote past meanwhile is dropped, and only what
     * stands beside the item is read again.
     */
    private fun reread() {
        if (pendingWrites > 0 || left) return
        readZone()
        loadJob?.cancel()
        val asOf = revision
        loadJob = viewModelScope.launch {
            val result = guardedLoad()
            ensureActive()
            when {
                asOf != revision -> readBeside()
                result is RepositoryResult.Content -> show(result.value, asOf)
                result is RepositoryResult.Failure && result.kind == FailureKind.NOT_FOUND ->
                    // A merge or a share removes the personal event: the sheet then leaves for the space event instead.
                    when {
                        share?.leaving == true -> goneWhileSharing = true
                        state.value.move.working -> goneWhileMoving = true
                        left -> Unit
                        merge?.merging != true -> emit(ItemDetailsEffect.Deleted)
                    }
                else -> meeting?.load()
            }
        }
    }

    /** Tells the open lists that the event left the personal calendar and sends the person to the space event. */
    private fun leaveFor(event: SharedEvent) {
        dependencies.changes.announce()
        emit(ItemDetailsEffect.SharedToSpace(event.spaceId, event.eventId))
    }

    /**
     * Writes the change [made] to [current]; [following] writes it to the later occurrences of its series too. [asking]
     * is whether a question is still shown once the change is.
     */
    private fun write(
        current: WorkItem,
        made: SheetChange,
        following: Boolean = false,
        asking: Boolean = state.value.askingScope,
    ) {
        val change = made.change
        val over = made.shownInsteadOf(current)
        item = current.applied(change)
        pendingWrites += 1
        revision += 1
        publish(asking = asking)
        val shown = current.calendarEdit(change, following)
        shown?.let { dependencies.calendar.edited(CalendarItemEditStep.Made(it)) }
        viewModelScope.launch {
            var told = false
            try {
                // The answer is applied before the next write starts, so the next write names the version of this one.
                writes.inTurn {
                    val before = refusals.count()
                    val latest = item ?: current
                    // A split moves the later occurrences by as far as the change moves this one, so it is measured
                    // from the occurrence as it was before the change, under the identity the writes before it left.
                    val target = if (following) {
                        current.copy(id = latest.id, version = latest.version)
                    } else {
                        latest.copy(version = shownRepeatVersion(current, made) ?: latest.version)
                    }
                    // Only a space compares; a personal split moves the series from where the occurrence is by now.
                    val seen = replacedBy(made, over).takeIf { dependencies.access != null }
                    val first = dependencies.items.guardedUpdate(target, change, following, seen)
                    val result = if (following) first else madeAgain(change, first)
                    ensureActive()
                    pendingWrites -= 1
                    if (result is RepositoryResult.Failure) writes.failed()
                    told = true
                    dependencies.calendar.ended(shown, result)
                    when (result) {
                        is RepositoryResult.Content -> {
                            names = dependencies.directory?.namesFor(result.value.mentionedUsers(), names) ?: names
                            ensureActive()
                            notMade -= change
                            answered.record(itemId, change, result.value)
                            accept(result.value)
                            dependencies.undo.edited(current, result.value, change, following)
                        }
                        is RepositoryResult.Failure -> {
                            made.shown?.let { notMade[change] = notMade[it] ?: it }
                            habit?.repeatFailed()
                            update { it.copy(saving = saving) }
                            failed(result.kind, before)
                            load(silent = true)
                        }
                    }
                }
            } finally {
                // A sheet closed while its write is on its way leaves the calendar to read what the server holds.
                if (!told) dependencies.calendar.ended(shown, null)
            }
        }
    }

    /**
     * What the person saw where [made] writes, when the item it is written to does not say it: [over], what the writes
     * and reads before it left behind the screen, or the value before a change that was not made. The end of a series is
     * always named, as the item holds the new one already and the repository would compare with that.
     */
    private fun replacedBy(made: SheetChange, over: ItemChange?): ItemChange? {
        val named = over
            ?: answered.over(itemId, made.change, made.shown)
            ?: made.shown?.takeIf { it in notMade || it is ItemChange.SeriesEnd }
        return notMade[named] ?: named
    }

    /**
     * [change] once more against the item as the server holds it now, when [first] refused it, most often because the
     * item changed elsewhere since it was read; else [first]. The caller leaves out a split of a series, whose refusal
     * does not come from a version. A change of a space is not made again either: it was compared with what another
     * member wrote.
     */
    private suspend fun madeAgain(
        change: ItemChange,
        first: RepositoryResult<WorkItem>,
    ): RepositoryResult<WorkItem> {
        val refused = first is RepositoryResult.Failure && first.kind == FailureKind.REJECTED
        val fresh = if (refused && dependencies.access == null) guardedLoad() else null
        return if (fresh is RepositoryResult.Content) dependencies.items.guardedUpdate(fresh.value, change) else first
    }

    /**
     * The version of the item that showed the repetition which [made] replaces, when the item repeats otherwise by its
     * turn: a repetition is compared by the version it is written against. [shown] is the item as it was before [made].
     */
    private fun shownRepeatVersion(shown: WorkItem, made: SheetChange): String? =
        if (made.change is ItemChange.Repeat) {
            made.repeatVersion ?: shown.version.takeIf { answered.repeatsOtherwise(itemId, shown) }
        } else {
            null
        }

    /**
     * Shows [next]; a repetition other than the one shown gets a number of its own, and a change that [next] holds was
     * made after all.
     */
    private fun hold(next: WorkItem) {
        item?.takeIf(next::repeatsOtherwise)?.let { before ->
            repeatRevision += 1
            earlierRepeatVersion = before.version
        }
        notMade.keys.removeAll { next.holding(it) == it }
        item = next
    }

    private suspend fun guardedLoad(): RepositoryResult<WorkItem> = try {
        dependencies.items.load(kind, item?.id ?: itemId)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        RepositoryResult.Failure(FailureKind.UNAVAILABLE)
    }

    /**
     * The item as the server holds it after a write; edits still waiting keep what they show and take its identity and
     * version, which storing an occurrence or splitting its series changes.
     */
    private fun accept(written: WorkItem) {
        val latest = item
        revision += 1
        if (pendingWrites == 0 || latest == null) {
            answered.clear()
            hold(written)
        } else {
            hold(latest.copy(id = written.id, version = written.version, series = written.series))
        }
        publish()
        dependencies.changes.announce()
        habit?.repeatWritten()
    }

    private fun delete(undoable: Boolean, operation: suspend (WorkItem) -> RepositoryResult<Unit>) {
        val current = item ?: return
        pendingWrites += 1
        revision += 1
        update { it.copy(saving = true) }
        viewModelScope.launch {
            val before = refusals.count()
            val result = try {
                operation(current)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            }
            ensureActive()
            pendingWrites -= 1
            update { it.copy(saving = saving) }
            when (result) {
                is RepositoryResult.Content -> {
                    if (undoable) dependencies.undo.deleted(current)
                    dependencies.changes.announce()
                    emit(ItemDetailsEffect.Deleted)
                }
                is RepositoryResult.Failure -> {
                    failed(result.kind, before)
                    // A write refused while the deletion was on its way left the reading to it.
                    if (pendingWrites == 0) load(silent = true) else calendarBinding?.load()
                }
            }
        }
    }

    /** The event a calendar binding and a merge proposal name: the series of an occurrence, else the event itself. */
    private fun masterId(): String = item?.let { it.series?.seriesId ?: it.id } ?: itemId

    /** Shows that a write was refused because the event is synced with another member's calendar. */
    private fun showBindingRefusal() {
        if (refusals.takeBinding()) update { it.copy(bindingRefused = true) }
    }

    /**
     * Shows why a write failed: the message of [showBindingRefusal] when the server refused it for the binding (a
     * refusal counted since [before]), else the notice of its failure.
     */
    private fun failed(kind: FailureKind, before: Int) {
        if (refusals.count() == before) return update { it.copy(notice = Failed(kind)) }
        showBindingRefusal()
        showLockRefusal()
    }

    /** [showBindingRefusal] of a write refused because the event's calendar decides; whether there was a new one. */
    private fun showLockRefusal(): Boolean {
        val refused = refusals.takeLock()
        if (refused) update { it.copy(refusal = LockRefusal.EVENT_LOCKED) }
        return refused
    }

    /**
     * The picker of the sheet: its first request reads the projects and the people it offers, once, and a search
     * narrows the projects it shows to the ones whose path holds the text.
     */
    private fun chooseProjects(action: ItemDetailsAction) {
        if (action is ItemDetailsAction.SearchProjects) {
            update { it.searching(action.text, choices?.projects.orEmpty().filterNot { it.readOnly }) }
            return
        }
        if (choicesJob?.isActive == true || choices != null) return
        update { it.copy(choices = ChoicesPhase.LOADING) }
        choicesJob = viewModelScope.launch {
            val found = try {
                // The people are those of the item's own tenant: in a space they have other ids than in the personal one.
                val projects = offeredProjects()
                val people = dependencies.catalog.people()
                if (projects is RepositoryResult.Content && people is RepositoryResult.Content) {
                    ownChoices = ownPeople()
                    Choices(projects.value, people.value)
                } else {
                    null
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
            ensureActive()
            if (found != null) choices = found
            publish(choicesFailed = found == null)
        }
    }

    /**
     * The projects of every tenant; in a space made by hand, its own ones, between which the item only changes its
     * project. Such a space holds no project of the catalog of every tenant, the closed ones of its tree included.
     */
    private suspend fun offeredProjects(): RepositoryResult<List<ProjectRef>> {
        val across = dependencies.choices
        val space = across?.own as? Tenant.Space
        if (across == null || space == null) return (across?.catalog ?: dependencies.catalog).projects()
        return across.catalog.projectTree().then { tree ->
            handMadeSpace = tree.ids.none { tree.node(it)?.tenant == space }
            (if (handMadeSpace) dependencies.catalog else across.catalog).projectsOf(tree, space)
        }
    }

    /** Shows the item; [asking] is whether the question of [ItemDetailsState.askingScope] is shown with it. */
    private fun publish(choicesFailed: Boolean = false, asking: Boolean = state.value.askingScope) {
        val current = item ?: return
        val picked = choices
        update { previous ->
            current.toState(previous).copy(
                askingScope = asking,
                choices = when {
                    picked != null -> ChoicesPhase.READY
                    choicesFailed -> ChoicesPhase.ERROR
                    else -> previous.choices
                },
                projectChoices = picked?.projects.orEmpty().filterNot { it.readOnly }.matching(previous.projectSearch),
                personChoices = picked?.people.orEmpty(),
                ownPersonChoices = ownChoices,
                attendance = meeting?.shown,
                sentAnswer = meeting?.sentReply,
                canShare = share != null && current.onWritableAccountCalendar,
                shareSpaces = share?.spaces.orEmpty(),
                shareProjectsSpaceId = share?.projectsSpaceId,
                shareProjects = share?.projects.orEmpty(),
                shareProjectsPhase = share?.projectsPhase ?: ChoicesPhase.IDLE,
                sharing = share?.saving == true,
                shareRefusal = share?.refusal,
                mergeProposals = merge?.proposals.orEmpty(),
                merging = merge?.merging == true,
                mergeRefusal = merge?.refusal,
                bindings = calendarBinding?.shown.orEmpty(),
                bindingEnded = calendarBinding?.ended() == true,
                responseGoesToCalendar = calendarBinding?.answersThroughCalendar(dependencies.directory?.me) == true,
                cancelled = current.cancelled,
                bindingReadOnly = calendarLocked,
                calendarLock = calendarBinding?.lock(current.calendarLock, dependencies.directory?.me),
                habit = habitsEnabled && habit?.tracked == true,
                habitSaving = habit?.saving ?: false,
                canTrackHabit = habitsEnabled && current.kind == ItemKind.TASK,
                assignees = names?.views(current.assignees).orEmpty(),
                attribution = names?.attribution(current.createdBy, current.lastEditedBy),
                repeatRevision = repeatRevision,
                inMyDay = current.isInDayOf(dependencies.directory?.me).takeIf { dependencies.access != null },
                offersReminder = current.kind != ItemKind.TASK || current.isInDayOf(dependencies.directory?.me),
                parent = current.parent,
                canHaveSubtasks = current.kind == ItemKind.TASK && current.canJoinTaskTree,
                subtasks = subtasks?.shown.orEmpty(),
                saving = saving,
            )
        }
    }
}

/** The projects whose path holds [search], ignoring case; every project for a blank search. */
private fun List<ProjectRef>.matching(search: String): List<ProjectRef> = filter { it.path.pathMatches(search) }

/** The sheet with the project picker narrowed to [search] over [projects]. */
private fun ItemDetailsState.searching(search: String, projects: List<ProjectRef>): ItemDetailsState =
    copy(projectSearch = search, projectChoices = projects.matching(search))

/**
 * A [change] made in the sheet and the one that sets what the sheet [shown] where it writes, `null` when unknown. For a
 * repetition composed over another one than the sheet shows, [repeatVersion] is a version that still had it.
 */
private class SheetChange(val change: ItemChange, val shown: ItemChange?, val repeatVersion: String?) {

    /** [shown] when [item] holds something else there, because it was read again since. */
    fun shownInsteadOf(item: WorkItem): ItemChange? = shown?.takeIf { it != item.holding(change) }
}

/**
 * Writes [change] to [target], which the person saw with [over] instead of its own value, with [following] to the later
 * occurrences of its series too.
 */
private suspend fun ItemRepository.guardedUpdate(
    target: WorkItem,
    change: ItemChange,
    following: Boolean = false,
    over: ItemChange? = null,
): RepositoryResult<WorkItem> = try {
    if (following) updateFollowing(over?.let(target::applied) ?: target, change) else update(target, change, over)
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (_: Exception) {
    RepositoryResult.Failure(FailureKind.UNAVAILABLE)
}

/** [this] as it looks while the write of [change] is on its way. */
@Suppress("CyclomaticComplexMethod") // One branch per kind of change.
private fun WorkItem.applied(change: ItemChange): WorkItem = when (change) {
    is ItemChange.Title -> copy(title = change.text)
    is ItemChange.Done -> copy(status = if (change.done) TaskStatus.DONE else TaskStatus.NOT_DONE)
    ItemChange.WontDo -> copy(status = TaskStatus.WONT_DO)
    is ItemChange.Description -> copy(description = change.text)
    is ItemChange.Place -> copy(place = change.text)
    is ItemChange.Flagged -> copy(flagged = change.flagged)
    is ItemChange.Reminder -> copy(reminder = change.reminder)
    is ItemChange.Reschedule -> copy(schedule = change.schedule)
    is ItemChange.Assignees -> copy(assignees = change.userIds)
    is ItemChange.OwnValue -> withOwnValue(change)
    is ItemChange.Url -> copy(url = change.text)
    is ItemChange.Repeat -> withRepeat(change)
    is ItemChange.SeriesEnd -> copy(seriesEnd = change.date, repeatRule = repeatRule?.copy(until = change.date))
    ItemChange.SkipOccurrence,
    is ItemChange.Arrange,
    is ItemChange.Project,
    is ItemChange.Calendar,
    is ItemChange.Parent,
    is ItemChange.AddPerson,
    is ItemChange.RemovePerson,
    is ItemChange.RemoveFile,
    is ItemChange.Unlink,
    is ItemChange.Relink,
    -> this
}

private fun WorkItem.withRepeat(change: ItemChange.Repeat): WorkItem = copy(
    repeat = change.repeat,
    repeatRule = if (change.repeat == TaskRepeat.NONE) null else change.rule ?: repeatRule,
)

/**
 * What the calendar shows of [change] of this item, `null` for a change it does not draw; [following] for the later
 * occurrences of its series too.
 */
private fun WorkItem.calendarEdit(change: ItemChange, following: Boolean): CalendarItemEdit? = when (change) {
    is ItemChange.Title -> CalendarItemEdit(id, series, title = change.text, following = following)
    is ItemChange.Place -> CalendarItemEdit(id, series, place = change.text, following = following)
    is ItemChange.Reschedule -> change.schedule.toCalendarSchedule()?.let {
        CalendarItemEdit(id, series, schedule = it, following = following)
    }
    is ItemChange.Done,
    ItemChange.WontDo,
    is ItemChange.Description,
    is ItemChange.Flagged,
    is ItemChange.Reminder,
    is ItemChange.Assignees,
    is ItemChange.OwnValue,
    is ItemChange.Arrange,
    is ItemChange.Repeat,
    is ItemChange.SeriesEnd,
    ItemChange.SkipOccurrence,
    is ItemChange.Url,
    is ItemChange.Calendar,
    is ItemChange.Project,
    is ItemChange.Parent,
    is ItemChange.AddPerson,
    is ItemChange.RemovePerson,
    is ItemChange.RemoveFile,
    is ItemChange.Unlink,
    is ItemChange.Relink,
    -> null
}

/** The schedule as the calendar draws it; `null` without a day, or with a value that is not a day or a time. */
private fun Schedule.toCalendarSchedule(): CalendarSchedule? {
    val day = date?.let(CalendarDay::parse)
    val start = timeFrom?.let(ClockTime::parse)
    val end = timeTo?.let(ClockTime::parse)
    val last = endDate?.let(CalendarDay::parse)
    val read = listOf(timeFrom to start, timeTo to end, endDate to last)
        .all { (text, value) -> text == null || value != null }
    return if (day != null && read) CalendarSchedule(day, last, start, end) else null
}

/**
 * Tells the calendar how the write of [edit] ended: as [result] says, or, without one, that nothing waits for it any
 * more. A change the calendar does not draw tells nothing.
 */
private fun CalendarChanges.ended(edit: CalendarItemEdit?, result: RepositoryResult<WorkItem>?) {
    if (edit == null) return
    val step = when (result) {
        is RepositoryResult.Content -> CalendarItemEditStep.Ended(edit, result.value.series?.seriesId)
        is RepositoryResult.Failure -> CalendarItemEditStep.Failed(edit)
        null -> CalendarItemEditStep.Ended(edit, null)
    }
    edited(step)
}

/** Whether [change] of this occurrence of a repeating event asks if the later occurrences take it too. */
private fun WorkItem.asksScope(change: ItemChange): Boolean =
    kind == ItemKind.EVENT && series != null &&
        (change is ItemChange.Title || change is ItemChange.Place || change is ItemChange.Reschedule)

private fun WorkItem.toState(previous: ItemDetailsState): ItemDetailsState {
    val schedule: Schedule = schedule
    return previous.copy(
        phase = ItemDetailsPhase.CONTENT,
        failure = null,
        kind = kind,
        repeating = kind == ItemKind.EVENT && series != null,
        title = title,
        done = status == TaskStatus.DONE,
        skipped = status == TaskStatus.WONT_DO,
        missed = status == TaskStatus.MISSED,
        history = history(),
        description = description,
        place = place,
        flagged = flagged,
        reminder = reminder,
        date = schedule.date,
        endDate = schedule.endDate,
        timeFrom = schedule.timeFrom,
        timeTo = schedule.timeTo,
        allDay = kind == ItemKind.EVENT && schedule.timeFrom == null,
        lengthMinutes = ScheduleRules.lengthMinutes(schedule),
        repeat = repeat,
        repeatRule = repeatRule,
        seriesEnd = seriesEnd,
        canSkipOccurrence = canSkipOccurrence,
        project = project,
        people = people,
        files = files,
        hostEvents = hostEvents,
        company = company,
        projectLink = projectLink,
        peopleLink = peopleLink,
        calendar = calendar,
        alertMinutes = alertMinutes,
        travelMinutes = travelMinutes,
        url = url,
        response = response,
        privateNote = privateNote,
    )
}
