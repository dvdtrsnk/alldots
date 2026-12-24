package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CalendarCatalogRepository
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CalendarEdit
import cz.alldots.app.domain.CalendarInfo
import cz.alldots.app.domain.CalendarKind
import cz.alldots.app.domain.EditCalendars
import cz.alldots.app.domain.InternetAccount
import cz.alldots.app.domain.InternetAccountRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SyncAccountCalendars
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

/** The colours a calendar or a choice of a property can take, in the order they are offered. */
internal val CALENDAR_SWATCHES: List<CalendarSwatch> = listOf(
    CalendarSwatch("red", "#FF3B30"),
    CalendarSwatch("orange", "#FF9500"),
    CalendarSwatch("yellow", "#FFCC00"),
    CalendarSwatch("green", "#34C759"),
    CalendarSwatch("teal", "#30B0C7"),
    CalendarSwatch("blue", "#007AFF"),
    CalendarSwatch("indigo", "#5856D6"),
    CalendarSwatch("purple", "#AF52DE"),
    CalendarSwatch("pink", "#FF2D55"),
    CalendarSwatch("brown", "#A2845E"),
    CalendarSwatch("gray", "#8E8E93"),
)

private fun initialListState() = CalendarListState(
    phase = CalendarListPhase.LOADING,
    failure = null,
    calendars = emptyList(),
    accounts = emptyList(),
    swatches = CALENDAR_SWATCHES,
    detailId = null,
    impact = null,
    busy = false,
    problem = false,
    problemFailure = null,
)

/**
 * The calendars sheet: which calendars show, their colours and notifications, and adding and removing calendars.
 * Every change is written at once and the list is read again, so the sheet shows what the server has; a calendar the
 * server refuses to change is not changed here either. A change made while another is written waits for it
 * ([CalendarListWrites]). Deleting asks the server what it would cancel first. A change
 * the server reports ([serverChanges]) reads the list again unless a read or a write of the sheet is under way.
 *
 * The calendars of internet accounts are shown under their account, whose name, provider and calendar status are read
 * from [accounts] with the list; when they cannot be read, the calendars are still shown. Pulling the list to refresh
 * also asks for the accounts' calendars to be synced ([syncAccounts]).
 *
 * The calendar of each active space follows in a section named by the space. The member shows, hides and mutes it for
 * themselves only, so it offers no rename, colour, add or delete. A space [lostSpaces] names leaves the list at once.
 */
@Suppress("TooManyFunctions") // The one owner of the list: each way it changes is a function.
class CalendarListViewModel internal constructor(
    private val repository: CalendarCatalogRepository,
    private val edits: EditCalendars,
    private val changes: CalendarChanges,
    serverChanges: Flow<Unit>,
    private val accounts: InternetAccountRepository,
    private val syncAccounts: SyncAccountCalendars,
    lostSpaces: Flow<String> = emptyFlow(),
) : ScreenViewModel<CalendarListState, CalendarListAction, CalendarListEffect>(initialListState()) {
    private var infos: List<CalendarInfo> = emptyList()
    private var job: Job? = null

    /** Whether [job] is a write that is not answered yet, and not a read of the list. */
    private var isWriting = false
    private val writes = CalendarListWrites { state.value }
    private var seenRevision = changes.revision.value

    init {
        load()
        viewModelScope.launch { lostSpaces.collect(::dropSpace) }
        reloadOnChanges(serverChanges) { if (job?.isActive != true) load() }
        viewModelScope.launch {
            changes.revision.collect { revision ->
                if (revision != seenRevision) {
                    seenRevision = revision
                    // A write of this sheet reads the list itself once it is answered; reading now would cancel it.
                    if (!state.value.busy) load()
                }
            }
        }
    }

    override fun onAction(action: CalendarListAction) {
        if (isClosed) return
        when (action) {
            CalendarListAction.Retry -> load()
            CalendarListAction.Refresh -> refresh()
            is CalendarListAction.Change -> writes.send { change(action) }
            is CalendarListAction.Visibility -> writes.send { show(action) }
            is CalendarListAction.OpenDetail -> update { it.copy(detailId = action.calendarId) }
            CalendarListAction.CloseDetail -> update { it.copy(detailId = null) }
            is CalendarListAction.Add -> writes.send { add(action.name) }
            is CalendarListAction.RequestDelete -> writes.send { requestDelete(action.calendarId) }
            CalendarListAction.ConfirmDelete -> confirmDelete()
            CalendarListAction.CancelDelete -> update { it.copy(impact = null) }
            CalendarListAction.OpenSleep -> emit(CalendarListEffect.OpenSleep)
            CalendarListAction.DismissProblem -> {
                update { it.copy(problem = false, problemFailure = null) }
                writes.next()
            }
        }
    }

    private fun change(action: CalendarListAction.Change) {
        val calendar = infos.withId(writes.idOf(action.calendarId)) ?: return
        run { edits.edit(calendar, action.toEdit(calendar)) }
    }

    /** Reads the list. A write under way does it itself once it is answered; reading now would cancel it. */
    private fun load() {
        if (isWriting) return
        job?.cancel()
        if (infos.isEmpty()) update { it.copy(phase = CalendarListPhase.LOADING, failure = null) }
        job = viewModelScope.launch {
            val result = guarded { repository.calendars() }
            ensureActive()
            when (result) {
                is RepositoryResult.Content -> {
                    val hasAccounts = result.value.any { it.kind == CalendarKind.ACCOUNT }
                    val known = if (hasAccounts) accounts.accountsOrNone() else null
                    writes.follow(result.value, repository::lastingId)
                    ensureActive()
                    show(result.value, known)
                }
                is RepositoryResult.Failure -> failed(result.kind)
                null -> failed(null)
            }
        }
    }

    /** Asks for the accounts' calendars to be synced and reads the list again, unless a read or a write runs. */
    private fun refresh() {
        requestAccountSync(syncAccounts)
        if (job?.isActive != true) load()
    }

    /** The space is gone: its calendars leave the list at once, and the list is read again without them. */
    private fun dropSpace(spaceId: String) {
        val owner = Tenant.Space(spaceId)
        if (infos.none { it.tenant == owner }) return
        infos = infos.filterNot { it.tenant == owner }
        update {
            it.copy(
                calendars = it.calendars.filterNot { row -> row.spaceId == spaceId },
                spaces = it.spaces.filterNot { section -> section.id == spaceId },
                detailId = it.detailId?.takeIf { id -> infos.withId(writes.idOf(id)) != null },
            )
        }
        load()
    }

    private fun show(calendars: List<CalendarInfo>, known: List<InternetAccount>?) {
        infos = calendars
        update {
            it.copy(
                phase = CalendarListPhase.CONTENT,
                failure = null,
                calendars = calendars.map { calendar -> calendar.toRow() },
                accounts = sectionsOf(calendars, known.orEmpty()),
                spaces = spaceSectionsOf(calendars),
                busy = false,
                detailId = it.detailId?.let(writes::idOf)?.takeIf { id -> calendars.withId(id) != null },
            )
        }
        writes.next()
    }

    private fun failed(kind: FailureKind?) {
        update {
            if (infos.isEmpty()) {
                it.copy(phase = CalendarListPhase.ERROR, failure = kind, busy = false)
            } else {
                it.copy(busy = false, problem = true, problemFailure = kind)
            }
        }
    }

    private fun show(action: CalendarListAction.Visibility) {
        val hidden: (CalendarInfo) -> Boolean = when (action) {
            is CalendarListAction.SetAllHidden -> { _ -> action.hidden }
            is CalendarListAction.ShowOnly -> infos.hiddenBut(writes.idOf(action.calendarId))
        }
        val targets = infos.filter { it.hidden != hidden(it) }
        if (targets.isEmpty()) return
        run {
            val results = targets.map { edits.edit(it, CalendarEdit(hidden = hidden(it))) }
            results.firstOrNull { it is RepositoryResult.Failure } ?: RepositoryResult.Content(Unit)
        }
    }

    private fun add(name: String) {
        val used = infos.map { it.color.uppercase() }.toSet()
        val color = (CALENDAR_SWATCHES.firstOrNull { it.hex !in used } ?: CALENDAR_SWATCHES.first()).hex
        val open = { id: String ->
            writes.added(id)
            update { it.copy(detailId = id) }
        }
        run(then = open) { edits.create(name, color) }
    }

    private fun requestDelete(calendarId: String) {
        val id = writes.idOf(calendarId)
        val calendar = infos.withId(id)
        if (calendar == null || !calendar.isDeletable) return
        writes.asks()
        viewModelScope.launch {
            val result = guarded { repository.cancellationImpact(id) }
            ensureActive()
            when (result) {
                is RepositoryResult.Content -> update {
                    val impact = result.value
                    val shown = CalendarImpact(id, impact.eventCount, impact.recipientCount, impact.cancellationCount)
                    it.copy(impact = shown)
                }
                is RepositoryResult.Failure -> failed(result.kind)
                null -> failed(null)
            }
            writes.answered()
        }
    }

    private fun confirmDelete() {
        val impact = state.value.impact ?: return
        update { it.copy(impact = null, detailId = null) }
        writes.send { infos.withId(writes.idOf(impact.calendarId))?.let { run { edits.delete(it) } } }
    }

    /** Runs a write and reads the list again; [then] sees what the write answered, for example a new id. */
    private fun <T> run(then: (T) -> Unit = {}, operation: suspend () -> RepositoryResult<T>) {
        update { it.copy(busy = true, problem = false, problemFailure = null) }
        job?.cancel()
        isWriting = true
        job = viewModelScope.launch {
            val result = guarded(operation)
            ensureActive()
            isWriting = false
            when (result) {
                is RepositoryResult.Content -> {
                    then(result.value)
                    load()
                }
                is RepositoryResult.Failure -> failed(result.kind)
                null -> failed(null)
            }
        }
    }
}

/** What a change to one calendar writes: the field it names, from the calendar as it is now. */
private fun CalendarListAction.Change.toEdit(calendar: CalendarInfo): CalendarEdit = when (this) {
    is CalendarListAction.Change.ToggleHidden -> CalendarEdit(hidden = !calendar.hidden)
    is CalendarListAction.Change.Rename -> CalendarEdit(name = name)
    is CalendarListAction.Change.SetColor -> CalendarEdit(color = color)
    is CalendarListAction.Change.SetNotify -> CalendarEdit(notify = notify)
    is CalendarListAction.Change.UseRemoteColor -> CalendarEdit(useRemoteColor = true)
}

/** Hides every calendar but [id]; one that is gone changes nothing. */
private fun List<CalendarInfo>.hiddenBut(id: String): (CalendarInfo) -> Boolean =
    if (withId(id) == null) CalendarInfo::hidden else { calendar -> calendar.id != id }

private fun List<CalendarInfo>.withId(id: String): CalendarInfo? = firstOrNull { it.id == id }

/** The internet accounts, or `null` when they could not be read; the sections then show no names. */
private suspend fun InternetAccountRepository.accountsOrNone(): List<InternetAccount>? =
    (guarded { accounts() } as? RepositoryResult.Content)?.value

/**
 * One section per account that has calendars in the list: the accounts in the order they are read, then any account
 * the list names that was not among them. Calendars whose account the server did not name share one last section,
 * whose id is empty.
 */
private fun sectionsOf(calendars: List<CalendarInfo>, known: List<InternetAccount>): List<CalendarAccountSection> {
    val ids = calendars.filter { it.kind == CalendarKind.ACCOUNT }.map { it.accountId.orEmpty() }.distinct()
    val byId = known.associateBy { it.mailbox.id }
    val order = known.map { it.mailbox.id }.filter { it in ids } + ids.filter { it !in byId }
    return order.map { id ->
        val account = byId[id]
        CalendarAccountSection(
            id = id,
            name = account?.mailbox?.name,
            provider = account?.mailbox?.provider,
            status = account?.calendarService(),
            address = account?.mailbox?.primaryAddress,
        )
    }
}

/** One section per space that has a calendar in the list, in the order the list brings them. */
private fun spaceSectionsOf(calendars: List<CalendarInfo>): List<CalendarSpaceSection> =
    calendars.mapNotNull { calendar ->
        (calendar.tenant as? Tenant.Space)?.let { CalendarSpaceSection(it.id, calendar.spaceName.orEmpty()) }
    }.distinctBy { it.id }

private fun CalendarInfo.toRow(): CalendarRow = CalendarRow(
    id = id,
    name = name,
    color = color,
    hidden = hidden,
    notify = notify,
    group = if (tenant is Tenant.Space) CalendarGroup.SPACE else when (kind) {
        CalendarKind.OWN -> CalendarGroup.OWN
        CalendarKind.SYSTEM -> CalendarGroup.SYSTEM
        CalendarKind.SUBSCRIPTION -> CalendarGroup.SUBSCRIPTION
        CalendarKind.ACCOUNT -> CalendarGroup.ACCOUNT
    },
    systemKey = systemKey,
    isDefault = isDefault,
    canRename = tenant == Tenant.Personal && (kind == CalendarKind.OWN || kind == CalendarKind.ACCOUNT),
    canDelete = tenant == Tenant.Personal && kind == CalendarKind.OWN && !isDefault,
    accountId = accountId.orEmpty().takeIf { kind == CalendarKind.ACCOUNT },
    readOnly = readOnly,
    remoteName = remoteName,
    remoteColor = remoteColor,
    usesRemoteColor = usesRemoteColor,
    takesNewEvents = takesNewEvents,
    spaceId = (tenant as? Tenant.Space)?.id,
    canRecolor = tenant == Tenant.Personal,
)

private val CalendarInfo.isDeletable: Boolean
    get() = kind == CalendarKind.OWN && !isDefault && tenant == Tenant.Personal
