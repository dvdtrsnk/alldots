package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/**
 * A counter every write of the calendar data raises, so a screen that shows data another screen changes (the
 * calendars sheet hides a calendar, an invitation is accepted) reloads without the two knowing each other. The
 * entries created are told as well ([created]), as they will look once read, so a screen can show one at once, and so
 * are the changes another screen makes to an item ([edits]), so the calendar shows them before the server answers.
 */
class CalendarChanges {
    private val mutableRevision = MutableStateFlow(0)
    val revision: StateFlow<Int> = mutableRevision.asStateFlow()
    private val mutableCreated = MutableSharedFlow<CalendarEntry>(extraBufferCapacity = BUFFER)

    /** Each entry created from now on, told once its write answered. */
    val created: SharedFlow<CalendarEntry> = mutableCreated.asSharedFlow()

    fun changed() {
        mutableRevision.update { it + 1 }
    }

    /** [entry] was created; it is shown the way the next read will show it. */
    fun created(entry: CalendarEntry) {
        mutableCreated.tryEmit(entry)
    }

    private val mutableEdits = MutableSharedFlow<CalendarItemEditStep>(extraBufferCapacity = BUFFER)

    /** Each step of the changes made from now on to an item outside the calendar, as each is made and answered. */
    val edits: SharedFlow<CalendarItemEditStep> = mutableEdits.asSharedFlow()

    fun edited(step: CalendarItemEditStep) {
        mutableEdits.tryEmit(step)
    }

    private companion object {
        const val BUFFER = 16
    }
}

/**
 * A change of the title, the place or the times of the item [itemId] made outside the calendar, as the item editor
 * makes it; [series] is the occurrence of a series the item is, as it was before the change. A `null` field is left as
 * it is. [following] gives the change to the later occurrences of the series too.
 */
class CalendarItemEdit(
    val itemId: String,
    val series: SeriesPlace?,
    val title: String? = null,
    val place: String? = null,
    val schedule: CalendarSchedule? = null,
    val following: Boolean = false,
)

/** What became of a [CalendarItemEdit]. */
sealed interface CalendarItemEditStep {
    val edit: CalendarItemEdit

    /** The change is made and its write is on its way. */
    data class Made(override val edit: CalendarItemEdit) : CalendarItemEditStep

    /**
     * Its write ended, or nothing waits for it any more: what the server holds is read from now on. [seriesId] is the
     * series that holds the occurrence afterwards, which a change for the later occurrences may have split off; `null`
     * when it is not known.
     */
    data class Ended(override val edit: CalendarItemEdit, val seriesId: String?) : CalendarItemEditStep

    /** Its write did not happen. */
    data class Failed(override val edit: CalendarItemEdit) : CalendarItemEditStep
}

/** The colour of what a shared project holds when neither it nor the person's area gives one. */
const val SHARED_EVENT_COLOR = "#FF9500"

/**
 * A calendar of the tenant: the container of events, or one Alldots fills itself (tasks, birthdays, sleep). [version]
 * is the token an edit sends as `ifVersion`.
 *
 * A calendar of an internet account ([CalendarKind.ACCOUNT]) belongs to [accountId], whose name and primary address
 * are [accountName] and [accountAddress] when the server gave them, and carries the name and colour the provider gives
 * it ([remoteName], [remoteColor]). [name] and [color] are what the person set here, or the
 * provider's when nothing was set; [usesRemoteColor] says the colour is the provider's. A [readOnly] calendar takes no
 * new events. A calendar of a space ([tenant]) is shown, hidden and muted by each member for themselves only, and
 * takes new events unless the member only reads the space ([memberReadOnly]).
 */
data class CalendarInfo(
    val id: String,
    val name: String,
    val color: String,
    val notify: Boolean,
    val hidden: Boolean,
    val isDefault: Boolean,
    val kind: CalendarKind,
    val systemKey: String?,
    val version: String,
    val accountId: String? = null,
    val accountName: String? = null,
    val accountAddress: String? = null,
    val readOnly: Boolean = false,
    val remoteName: String? = null,
    val remoteColor: String? = null,
    val usesRemoteColor: Boolean = false,
    /** The tenant the calendar is in; a space's calendar is named [spaceName]. */
    val tenant: Tenant = Tenant.Personal,
    val spaceName: String? = null,
    val memberReadOnly: Boolean = false,
    /** The root of the shared project whose calendar this is; `null` for a calendar of no shared project. */
    val sharedProjectId: String? = null,
) {
    /**
     * Whether a new event can be put on it: an own calendar or a writable one of an internet account of the person's
     * own tenant, or an own calendar of a space the member may write to.
     */
    val takesNewEvents: Boolean
        get() = when (tenant) {
            Tenant.Personal -> kind == CalendarKind.OWN || (kind == CalendarKind.ACCOUNT && !readOnly)
            is Tenant.Space -> kind == CalendarKind.OWN && !memberReadOnly
        }
}

/**
 * Where a calendar comes from: made by the person, filled by Alldots, a subscription to a feed, or synced from an
 * internet account.
 */
enum class CalendarKind { OWN, SYSTEM, SUBSCRIPTION, ACCOUNT }

/** What deleting a calendar cancels: its events, the people who were invited and the cancellations sent. */
data class CalendarCancellationImpact(val eventCount: Int, val recipientCount: Int, val cancellationCount: Int)

/**
 * The fields of a calendar a person may change; a `null` field stays as it is. [useRemoteColor] clears the colour set
 * here, so an account calendar shows the provider's colour again.
 */
data class CalendarEdit(
    val name: String? = null,
    val color: String? = null,
    val notify: Boolean? = null,
    val hidden: Boolean? = null,
    val useRemoteColor: Boolean = false,
)

/**
 * What the timeline of a window is shown with: the entries, the calendars they belong to and the new invitations.
 * [unavailableSpaces] are the names of the spaces whose timeline could not be read: their entries are left out.
 */
data class CalendarWindow(
    val timeline: CalendarTimeline,
    val calendars: List<CalendarInfo>,
    val pendingInvitations: Int,
    val unavailableSpaces: List<String> = emptyList(),
)

/** The writes that put a task into the events it is done in, finish or give it up there, and take it out again. */
interface EventTaskRepository {
    /** Puts a task into an event; the task is shown there until the event ends. Occurrences are stored first. */
    suspend fun putTaskInEvent(task: CalendarEntry, event: CalendarEntry): RepositoryResult<Unit>

    /** Marks [task] done in [event], one of the events it sits in, ended or not. */
    suspend fun completeTaskInEvent(
        task: CalendarEntry,
        event: CalendarEntry,
        over: String? = null,
    ): RepositoryResult<Unit>

    /** Marks [task] as one the person will not do, in [event], one of the events it sits in. */
    suspend fun skipTaskInEvent(
        task: CalendarEntry,
        event: CalendarEntry,
        over: String? = null,
    ): RepositoryResult<Unit> = RepositoryResult.Failure(FailureKind.REJECTED)

    /** Takes [task] out of every event it sits in and gives it [schedule], in one write. */
    suspend fun pullTaskOutOfEvents(task: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<Unit> =
        RepositoryResult.Failure(FailureKind.REJECTED)
}

/** The calendar timeline and the writes that move, finish, copy and remove its events and tasks. */
@Suppress("TooManyFunctions") // The one port of the calendar: each write of an entry is a function.
interface CalendarRepository : EventTaskRepository {
    /** Everything on the calendar from [from] to [to], both days included (at most 93 days). */
    suspend fun window(from: CalendarDay, to: CalendarDay): RepositoryResult<CalendarWindow>

    /**
     * Changes the schedule of a stored entry, or of a series occurrence, which is stored first. [over] is the schedule
     * the person saw the entry at when they moved it, passed when [entry] was read again since: in a space the move is
     * refused when another member moved it.
     */
    suspend fun reschedule(
        entry: CalendarEntry,
        schedule: CalendarSchedule,
        over: CalendarSchedule? = null,
    ): RepositoryResult<Unit>

    /**
     * [schedule], given to [entry], as the tenant of the entry stores it: what a write that goes past this repository,
     * such as an undo, has to send.
     */
    suspend fun storedSchedule(entry: CalendarEntry, schedule: CalendarSchedule): CalendarSchedule = schedule

    /**
     * Marks a task done or open again; an occurrence of a series is stored first. [over] is the status the person saw,
     * passed when the task holds another by now: in a space the write is refused when another member set it. The other
     * writes of a task's status take it too.
     */
    suspend fun setTaskDone(entry: CalendarEntry, done: Boolean, over: String? = null): RepositoryResult<Unit>

    /**
     * Marks a task as one the person will not do (`wontDo`): it closes on its day like a done task. An occurrence of a
     * series is stored first. A repository that cannot say so refuses.
     */
    suspend fun skipTask(entry: CalendarEntry, over: String? = null): RepositoryResult<Unit> =
        RepositoryResult.Failure(FailureKind.REJECTED)

    /** Sets the time of the day [trace] stands for, and of every later day of the task's chain. */
    suspend fun setTraceDayTime(trace: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<Unit> =
        RepositoryResult.Failure(FailureKind.REJECTED)

    /** Copies an event or a task to [schedule]; answers the id of the copy. */
    suspend fun duplicate(entry: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<String>

    /** Moves an event or a task to the trash, from which it can be restored for 30 days. */
    suspend fun delete(entry: CalendarEntry): RepositoryResult<Unit>

    /**
     * Ends the series of [entry], an occurrence of a repeating event, before its day: it and every later occurrence
     * are gone. A repository that cannot end a series refuses.
     */
    suspend fun deleteFollowing(entry: CalendarEntry): RepositoryResult<Unit> =
        RepositoryResult.Failure(FailureKind.REJECTED)

    /**
     * Gives [entry], an occurrence of a repeating event, and every later occurrence of its series [schedule]: the
     * later ones move by as many days and to the same times. Answers the id of the series that holds them afterwards:
     * a new one, or the series itself when its first occurrence moved it as a whole. A repository that cannot split a
     * series refuses. [over] is what [reschedule] takes.
     */
    suspend fun rescheduleFollowing(
        entry: CalendarEntry,
        schedule: CalendarSchedule,
        over: CalendarSchedule? = null,
    ): RepositoryResult<String> = RepositoryResult.Failure(FailureKind.REJECTED)

    /** Creates an event or a task; answers its id. */
    suspend fun create(draft: NewCalendarItem): RepositoryResult<String>

    /** The day by which the tenant of [draft] counts its first occurrence, which in another zone can be another day. */
    suspend fun firstOccurrenceOf(draft: NewCalendarItem): CalendarDay = draft.schedule.date
}

/**
 * What a person types into the new item sheet; the schedule is judged by the server's write rules. [place],
 * [calendarId], [url], [alertMinutes] and [travelMinutes] belong to an event, [flagged] to a task; [notes] and
 * [repeat] to both. [alertMinutes] counts the minutes before the start, [travelMinutes] the travel before it.
 * [repeatEnd] is the last day a repeating event occurs on, `null` for a series without an end. [tenant] is where the
 * item is created: the personal tenant, or a space, whose calendar [calendarId] names for an event. [projectId] is the
 * project of that tenant the item is created in, and [projectColor] the colour it is shown with until it is read.
 * [submissionKey] names the person's submission: the server creates at most one item per key, so sending the same
 * form again with the same key after a failure cannot create a second one.
 */
data class NewCalendarItem(
    val kind: CalendarEntryKind,
    val title: String,
    val schedule: CalendarSchedule,
    val place: String?,
    val calendarId: String?,
    val notes: String? = null,
    val url: String? = null,
    val alertMinutes: Int? = null,
    val travelMinutes: Int? = null,
    val repeat: CalendarRepeat = CalendarRepeat.NEVER,
    val flagged: Boolean = false,
    val submissionKey: String,
    val repeatEnd: CalendarDay? = null,
    val tenant: Tenant = Tenant.Personal,
    val projectId: String? = null,
    val projectColor: String? = null,
    /** Who a task of a shared project is given to, when the person chose; `null` leaves it to the server. */
    val assignees: List<String>? = null,
) {
    companion object {

        /** An alert comes at most four weeks before the start, as the server allows. */
        const val MAX_ALERT_MINUTES = 40_320

        /** Travel takes at least a minute and at most a day. */
        val TRAVEL_MINUTES = 1..1_440
    }
}

/**
 * How a new item repeats from its day: every day, Monday to Friday, on its weekday, on its day of the month, or on
 * its date every year.
 */
enum class CalendarRepeat {
    NEVER,
    DAILY,
    WEEKDAYS,
    WEEKLY,
    MONTHLY,
    YEARLY,
    ;

    /** Whether a new item of [kind] can repeat like this: an event repeats at most monthly. */
    fun fits(kind: CalendarEntryKind): Boolean = this != YEARLY || kind != CalendarEntryKind.EVENT
}

/** The calendars list, the colours, visibility and notifications of each, and adding and removing calendars. */
interface CalendarCatalogRepository {
    suspend fun calendars(): RepositoryResult<List<CalendarInfo>>

    suspend fun edit(calendar: CalendarInfo, change: CalendarEdit): RepositoryResult<Unit>

    suspend fun create(name: String, color: String): RepositoryResult<String>

    suspend fun cancellationImpact(calendarId: String): RepositoryResult<CalendarCancellationImpact>

    suspend fun delete(calendarId: String): RepositoryResult<Unit>

    /**
     * The id the calendar [id] has now. One added without a connection has an id of this device until the server
     * created it, and is listed under the server's id from then on.
     */
    suspend fun lastingId(id: String): String = id
}
