package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.CalendarCatalogRepository
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.CalendarInfo
import cz.alldots.app.domain.CalendarKind
import cz.alldots.app.domain.CalendarRepeat
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.ClockTime
import cz.alldots.app.domain.CreateCalendarItem
import cz.alldots.app.domain.NewCalendarItem
import cz.alldots.app.domain.NewCalendarItemOutcome
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.ScheduleEditing
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.spaceId
import cz.alldots.app.domain.tenant
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid

enum class NewItemPhase { LOADING, EDITING, SAVING, FAILED }

/** What a new item is: an event on a calendar, or a task. */
enum class NewItemKind { EVENT, TASK }

/**
 * How a new item repeats from its day: every day, Monday to Friday, on its weekday, on its day of the month or every
 * year on its date. [NewItemRepeats] names the ones an item of a kind can have.
 */
enum class NewItemRepeat { NEVER, DAILY, WEEKDAYS, WEEKLY, MONTHLY, YEARLY }

/** The repeats the form offers. */
object NewItemRepeats {
    /** The repeats a new item of [kind] can have, in the order a menu lists them. */
    fun of(kind: NewItemKind): List<NewItemRepeat> =
        NewItemRepeat.entries.filter { it.toDomain().fits(kind.toDomain()) }
}

/**
 * What a calendar's name is shown with when another calendar offered has the same name: nothing ([NONE]), the own
 * calendars' title ([OWN]), its account's name ([ACCOUNT_NAME]) or, when that name is missing or another account has
 * it too, its account's address ([ACCOUNT_ADDRESS]). The calendar of a space is always shown with the space's name
 * ([SPACE]).
 */
enum class NewItemCalendarQualifier { NONE, OWN, ACCOUNT_NAME, ACCOUNT_ADDRESS, SPACE }

/**
 * The internet account calendars are synced from, with its name and primary address when the server gave them. The
 * calendars whose account the server did not name share one with an empty [id].
 */
data class NewItemAccount(val id: String, val name: String?, val address: String?)

/** A shared space the member may add to: a new item put in it is the space's. */
data class NewItemSpace(val id: String, val name: String)

/**
 * A calendar a new event can be put on; [account] is `null` for an own calendar, and [space] is the space a calendar of
 * a space belongs to, `null` for one of the person's own tenant.
 */
data class NewItemCalendar(
    val id: String,
    val name: String,
    val color: String,
    val isDefault: Boolean,
    val account: NewItemAccount? = null,
    val qualifier: NewItemCalendarQualifier = NewItemCalendarQualifier.NONE,
    val space: NewItemSpace? = null,
)

/**
 * The calendars of one source: the own ones when [account] and [space] are both `null`, else those of one internet
 * account or those of one space.
 */
data class NewItemCalendarGroup(val account: NewItemAccount?, val calendars: List<NewItemCalendar>) {
    val space: NewItemSpace?
        get() = calendars.firstOrNull()?.space
}

/**
 * The new item sheet. [groups] are the calendars a new event can be put on, by where they come from: the own ones
 * first, then the writable ones of each internet account in the order the list names them, then the calendar of each
 * space without a shared project the member may add to; no group is empty. [calendars] are the same calendars in one
 * list, and [spaces] the spaces a new task can be put in. [projects] are the projects a new item can be put in, shared
 * ones too, but none the member only reads. [defaultDay] is the day the sheet was opened for.
 * [failure] explains [NewItemPhase.FAILED]: [FailureKind.REJECTED] is a form the rules refused before the server was
 * asked (no title, an end before the start). The server refusing a form the rules let through says nothing about what
 * to change, so it is an unexpected failure (`null`).
 */
data class NewItemState(
    val phase: NewItemPhase,
    val failure: FailureKind?,
    val groups: List<NewItemCalendarGroup>,
    val defaultDay: String,
    val projects: List<ProjectRef> = emptyList(),
) {
    val calendars: List<NewItemCalendar>
        get() = groups.flatMap { it.calendars }

    val spaces: List<NewItemSpace>
        get() = groups.mapNotNull { it.space }
}

sealed interface NewItemAction {
    /**
     * Creates the item. [startMinutes] and [endMinutes] are times of day and are read only when [timed]; the end only
     * when [hasEnd]. [place] and [calendarId] apply to an event; an empty [calendarId] is the default calendar.
     * [projectId] is the project of the new item and decides its tenant: with one of a shared tenant [calendarId] and
     * [spaceId] are not read. Without a project an event is created in the tenant of its calendar, and a task in the
     * space [spaceId], or in the person's own tasks when it is empty.
     * [endDay] is the last day of an event that lasts several days, empty for one that ends on [day]. [url],
     * [alertMinutes] (minutes before the start) and [travelMinutes] belong to an event, [flagged] to a task; `null`
     * is no alert or no travel time. [repeatEnd] is the last day a repeating event occurs on, empty for no end.
     */
    data class Create(
        val kind: NewItemKind,
        val title: String,
        val day: String,
        val timed: Boolean,
        val startMinutes: Int,
        val hasEnd: Boolean,
        val endMinutes: Int,
        val place: String,
        val calendarId: String,
        val endDay: String = "",
        val notes: String = "",
        val url: String = "",
        val alertMinutes: Int? = null,
        val travelMinutes: Int? = null,
        val repeat: NewItemRepeat = NewItemRepeat.NEVER,
        val flagged: Boolean = false,
        val repeatEnd: String = "",
        val spaceId: String = "",
        val projectId: String = "",
    ) : NewItemAction

    /** The person changed a field: an earlier failure no longer applies. */
    data object Edited : NewItemAction
}

sealed interface NewItemEffect {
    /** The item exists, in the space [spaceId] or in the person's own tenant; the sheet closes. */
    data class Created(val itemId: String, val spaceId: String? = null) : NewItemEffect
}

/**
 * The form that adds an event or a task to the calendar. What is typed stays in the native fields and is handed over
 * by [NewItemAction.Create]; the title, the kind and the schedule are checked by the domain before the server is
 * asked, so a form that cannot work fails at once.
 *
 * Each submission carries a key the server creates at most one item for. The same form handed over again after a
 * failure keeps its key, so a retry after a lost answer cannot add the item twice; an edit or a different form starts
 * a new submission. A created item stays in [NewItemPhase.SAVING] while the sheet closes, so no further create runs
 * on this ViewModel.
 */
class NewCalendarItemViewModel internal constructor(
    day: String,
    private val catalog: CalendarCatalogRepository,
    private val create: CreateCalendarItem,
    private val undo: CalendarUndo? = null,
    private val projects: suspend () -> RepositoryResult<List<ProjectRef>> = { RepositoryResult.Content(emptyList()) },
) : ScreenViewModel<NewItemState, NewItemAction, NewItemEffect>(
    NewItemState(NewItemPhase.LOADING, null, emptyList(), day),
) {
    private var job: Job? = null

    /** The form of the current submission and its key; `null` until a form is handed over and after an edit. */
    private var submission: Pair<NewItemAction.Create, String>? = null

    init {
        loadCalendars()
    }

    override fun onAction(action: NewItemAction) {
        if (isClosed) return
        when (action) {
            is NewItemAction.Create -> if (state.value.phase != NewItemPhase.SAVING) save(action)
            NewItemAction.Edited -> {
                submission = null
                if (state.value.phase == NewItemPhase.FAILED) {
                    update { it.copy(phase = NewItemPhase.EDITING, failure = null) }
                }
            }
        }
    }

    private fun loadCalendars() {
        job?.cancel()
        job = viewModelScope.launch {
            val offered = async { guarded { projects() } }
            val result = guarded { catalog.calendars() }
            val found = (offered.await() as? RepositoryResult.Content)?.value.orEmpty().filterNot { it.readOnly }
            ensureActive()
            update {
                when (result) {
                    is RepositoryResult.Content -> it.copy(
                        phase = NewItemPhase.EDITING,
                        groups = newItemGroups(
                            result.value.filter { it.takesNewEvents && it.sharedProjectId == null },
                        ),
                    )
                    // The form still works without the list: the server puts the event on the default calendar.
                    is RepositoryResult.Failure -> it.copy(phase = NewItemPhase.EDITING)
                    null -> it.copy(phase = NewItemPhase.EDITING)
                }.copy(projects = found)
            }
        }
    }

    private fun save(action: NewItemAction.Create) {
        val key = submission?.takeIf { it.first == action }?.second ?: newSubmissionKey()
        submission = action to key
        val draft = action.placement(state.value)?.let { action.toDraft(key, it) }
        if (draft == null) {
            update { it.copy(phase = NewItemPhase.FAILED, failure = FailureKind.REJECTED) }
            return
        }
        update { it.copy(phase = NewItemPhase.SAVING, failure = null) }
        job?.cancel()
        job = viewModelScope.launch {
            val result = guarded { create(draft) }
            ensureActive()
            when (result) {
                is RepositoryResult.Content -> when (val outcome = result.value) {
                    is NewCalendarItemOutcome.Created -> {
                        undo?.created(action.kind, outcome.itemId, action.repeat != NewItemRepeat.NEVER)
                        emit(NewItemEffect.Created(outcome.itemId, draft.tenant.spaceId))
                    }
                    NewCalendarItemOutcome.BreaksRules ->
                        update { it.copy(phase = NewItemPhase.FAILED, failure = FailureKind.REJECTED) }
                }
                is RepositoryResult.Failure -> {
                    val failure = result.kind.takeUnless { it == FailureKind.REJECTED }
                    update { it.copy(phase = NewItemPhase.FAILED, failure = failure) }
                }
                null -> update { it.copy(phase = NewItemPhase.FAILED, failure = null) }
            }
        }
    }
}

/**
 * The calendars in their groups: the own ones, then one group per account in the order its first calendar is listed,
 * then one per space in the order its first calendar is listed. A calendar of the person's own tenant whose name
 * another one has too is given the qualifier that tells them apart.
 */
private fun newItemGroups(calendars: List<CalendarInfo>): List<NewItemCalendarGroup> {
    val personal = calendars.filter { it.tenant == Tenant.Personal }
    val accounts = personal.filter { it.kind == CalendarKind.ACCOUNT }
        .map { NewItemAccount(it.accountId.orEmpty(), it.accountName, it.accountAddress) }
        .distinctBy { it.id }
    val sharedNames = accounts.mapNotNull { it.name?.comparable() }.groupingBy { it }.eachCount()
        .filterValues { it > 1 }.keys
    val repeatedNames = personal.groupingBy { it.name.comparable() }.eachCount().filterValues { it > 1 }.keys
    fun choice(calendar: CalendarInfo, account: NewItemAccount?): NewItemCalendar {
        val qualifier = when {
            calendar.name.comparable() !in repeatedNames -> NewItemCalendarQualifier.NONE
            account == null -> NewItemCalendarQualifier.OWN
            account.address != null && (account.name == null || account.name.comparable() in sharedNames) ->
                NewItemCalendarQualifier.ACCOUNT_ADDRESS
            else -> NewItemCalendarQualifier.ACCOUNT_NAME
        }
        return NewItemCalendar(calendar.id, calendar.name, calendar.color, calendar.isDefault, account, qualifier)
    }
    val own = personal.filter { it.kind != CalendarKind.ACCOUNT }.map { choice(it, null) }
    val byAccount = accounts.map { account ->
        val members = personal.filter { it.kind == CalendarKind.ACCOUNT && it.accountId.orEmpty() == account.id }
        NewItemCalendarGroup(account, members.map { choice(it, account) })
    }
    val bySpace = calendars.mapNotNull { calendar -> (calendar.tenant as? Tenant.Space)?.let { calendar to it } }
        .groupBy({ it.second.id }, { it.first })
        .map { (spaceId, members) ->
            val space = NewItemSpace(spaceId, members.first().spaceName.orEmpty())
            NewItemCalendarGroup(
                null,
                members.map {
                    NewItemCalendar(
                        id = it.id,
                        name = it.name,
                        color = it.color,
                        isDefault = it.isDefault,
                        qualifier = NewItemCalendarQualifier.SPACE,
                        space = space,
                    )
                },
            )
        }
    return listOfNotNull(NewItemCalendarGroup(null, own).takeIf { own.isNotEmpty() }) + byAccount + bySpace
}

/** Where an item is created: in [tenant], on the calendar [calendarId] names there, in [project]. */
private class Placement(val tenant: Tenant, val calendarId: String?, val project: ProjectRef? = null)

/**
 * Where [this] creates its item: the tenant of its project, or without one that of [tenantWithoutProject]. A shared
 * tenant puts an event on its own calendar, so none is named there. `null` for a project that is not offered.
 */
private fun NewItemAction.Create.placement(state: NewItemState): Placement? {
    val named = calendarId.takeIf { it.isNotEmpty() }
    return if (projectId.isEmpty()) {
        tenantWithoutProject(state.groups)?.let { Placement(it, named) }
    } else {
        state.projects.firstOrNull { it.id == projectId }?.let { project ->
            val own = named?.takeIf { id -> state.calendars.none { it.id == id && it.space != null } }
            Placement(project.tenant, own.takeIf { project.tenant == Tenant.Personal }, project)
        }
    }
}

/**
 * The space of an event's calendar, or the space a task names; the personal tenant otherwise. `null` for a task that
 * names a space the member cannot add to.
 */
private fun NewItemAction.Create.tenantWithoutProject(groups: List<NewItemCalendarGroup>): Tenant? {
    val calendars = groups.flatMap { it.calendars }
    val space = if (kind == NewItemKind.EVENT) {
        calendars.firstOrNull { it.id == calendarId }?.space
    } else {
        calendars.firstNotNullOfOrNull { it.space?.takeIf { space -> space.id == spaceId } }
    }
    return when {
        space != null -> Tenant.Space(space.id)
        kind == NewItemKind.TASK && spaceId.isNotEmpty() -> null
        else -> Tenant.Personal
    }
}

private fun String.comparable(): String = trim().lowercase()

@OptIn(ExperimentalUuidApi::class)
private fun newSubmissionKey(): String = Uuid.random().toString()

/** The item the form describes as the submission [submissionKey], or `null` for a schedule that cannot be one. */
private fun NewItemAction.Create.toDraft(submissionKey: String, placement: Placement): NewCalendarItem? {
    val isEvent = kind == NewItemKind.EVENT
    val schedule = schedule(isEvent)
    val ends = isEvent && repeat != NewItemRepeat.NEVER && repeatEnd.isNotEmpty()
    val seriesEnd = if (ends) CalendarDay.parse(repeatEnd) else null
    // An end that is no day, or one before the first occurrence, cannot end the series.
    val endFits = !ends || (seriesEnd != null && schedule != null && seriesEnd >= schedule.date)
    if (schedule == null || !endFits) return null
    return NewCalendarItem(
        kind = kind.toDomain(),
        title = title,
        schedule = schedule,
        place = place.takeIf { it.isNotBlank() },
        calendarId = placement.calendarId,
        notes = notes,
        url = url.takeIf { isEvent },
        alertMinutes = alertMinutes.takeIf { isEvent },
        travelMinutes = travelMinutes.takeIf { isEvent },
        repeat = repeat.toDomain(),
        flagged = flagged && !isEvent,
        submissionKey = submissionKey,
        repeatEnd = seriesEnd,
        tenant = placement.tenant,
        projectId = placement.project?.id,
        projectColor = placement.project?.color,
    )
}

/**
 * The schedule the form describes, or `null` for a day that is no day, an end day before the first, or an end time
 * not after the start on the same day. Only an event ends on a later day.
 */
private fun NewItemAction.Create.schedule(isEvent: Boolean): CalendarSchedule? {
    val first = CalendarDay.parse(day)
    val last = if (isEvent && endDay.isNotEmpty()) CalendarDay.parse(endDay) else first
    return if (first != null && last != null && last >= first) times(first, last) else null
}

/** The times of a schedule from [first] to [last], or `null` when the end is not after the start. */
private fun NewItemAction.Create.times(first: CalendarDay, last: CalendarDay): CalendarSchedule? {
    val start = if (timed) ScheduleEditing.snap(startMinutes).coerceAtMost(ClockTime.DAY_MINUTES - 1) else null
    val end = if (timed && hasEnd) ScheduleEditing.snap(endMinutes) else null
    val orderly = start == null || end == null || last > first || end > start
    val endDate = last.takeIf { it > first }
    return if (orderly) CalendarSchedule(first, endDate, start?.let(::ClockTime), end?.let(::ClockTime)) else null
}

private fun NewItemKind.toDomain(): CalendarEntryKind = when (this) {
    NewItemKind.EVENT -> CalendarEntryKind.EVENT
    NewItemKind.TASK -> CalendarEntryKind.TASK
}

private fun NewItemRepeat.toDomain(): CalendarRepeat = when (this) {
    NewItemRepeat.NEVER -> CalendarRepeat.NEVER
    NewItemRepeat.DAILY -> CalendarRepeat.DAILY
    NewItemRepeat.WEEKDAYS -> CalendarRepeat.WEEKDAYS
    NewItemRepeat.WEEKLY -> CalendarRepeat.WEEKLY
    NewItemRepeat.MONTHLY -> CalendarRepeat.MONTHLY
    NewItemRepeat.YEARLY -> CalendarRepeat.YEARLY
}
