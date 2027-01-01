package cz.alldots.app.domain

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.EventLock
import cz.alldots.app.core.EventResponse
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.LinkedValue
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.RepeatRule
import cz.alldots.app.core.TaskReminder
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.core.TimelineVisibility
import cz.alldots.app.core.ValueLink

/** When something happens: a [date] with an optional start and end time (no start time means all day). */
data class Schedule(
    val date: String?,
    val timeFrom: String?,
    val timeTo: String?,
    val endDate: String? = null,
)

/**
 * A task or an event as the shared Podrobnosti sheet and the task lists show it. Fields that only one kind has are
 * empty for the other: tasks have a [status], a [flagged] mark, a [reminder], an [effectiveDate] and a [repeat];
 * events have a [place], an [endDate] and a [company]. [version] is what the next write must name (`ifVersion`).
 */
data class WorkItem(
    val kind: ItemKind,
    val id: String,
    val version: String,
    val title: String,
    val schedule: Schedule,
    val description: String = "",
    val status: TaskStatus = TaskStatus.NOT_DONE,
    val effectiveDate: String? = null,
    val flagged: Boolean = false,
    /** A task's place among the tasks of its day, lower first; `null` for a task never put in place by hand. */
    val manualOrder: Double? = null,
    val reminder: TaskReminder = TaskReminder.OFF,
    val repeat: TaskRepeat = TaskRepeat.NONE,
    /**
     * The rule of a repeating task, or of the series of an event, `null` when it does not repeat or the server sent a
     * rule the app cannot read. An event's rule ends on its series' [seriesEnd].
     */
    val repeatRule: RepeatRule? = null,
    val place: String = "",
    val project: ProjectRef? = null,
    /** The task this task is a subtask of, `null` for a task at the top. */
    val parent: EntityRef? = null,
    val people: List<EntityRef> = emptyList(),
    val files: List<EntityRef> = emptyList(),
    val hostEvents: List<EntityRef> = emptyList(),
    val company: EntityRef? = null,
    val projectLink: ValueLink? = null,
    val peopleLink: ValueLink? = null,
    val trail: TaskTrail? = null,
    /** Where the item stands in a series: the series and the day it is the occurrence of; `null` for no series. */
    val series: SeriesPlace? = null,
    /** The last day the series of a repeating event occurs on (`YYYY-MM-DD`), `null` for a series without an end. */
    val seriesEnd: String? = null,
    /** The user ids of the members a task of a space is assigned to. */
    val assignees: List<String> = emptyList(),
    /** The user id of the member who created the item and of the one who last changed it; `null` for neither known. */
    val createdBy: String? = null,
    val lastEditedBy: String? = null,
    /** The calendar an event is on. */
    val calendar: EntityRef? = null,
    /** How many minutes before its start an event alerts, `null` for no alert; in a space the member's own value. */
    val alertMinutes: Int? = null,
    /** The minutes of travel before an event, `null` for none; in a space the member's own value. */
    val travelMinutes: Int? = null,
    /** The link of an event. */
    val url: String = "",
    /**
     * The member's own values of an event of a shared space: their answer to it (`null` before they gave one) and their
     * private note.
     */
    val response: EventResponse? = null,
    val privateNote: String = "",
    /** The member's own value of whether the item of a space is in their day; `null` leaves it to the rule. */
    val timelineVisibility: TimelineVisibility? = null,
    /** An event of a space the provider of its calendar deleted or cancelled. */
    val cancelled: Boolean = false,
    /** The tenant the item was read from; the personal tenant for an item read outside a space. */
    val tenant: Tenant = Tenant.Personal,
    /** Why the calendar of an event of a space keeps this person from changing what it holds; `null` when it does not. */
    val calendarLock: EventLock? = null,
) {
    /** An occurrence the calendar projects but the server has not stored, named `series@YYYY-MM-DD`. */
    val isUnstoredOccurrence: Boolean get() = isUnstoredOccurrenceId(id)

    /** The event that carries the rule of this event's series: the series itself or the one it is an occurrence of. */
    val seriesEventId: String?
        get() = when {
            kind != ItemKind.EVENT || repeatRule == null -> null
            else -> series?.seriesId ?: id
        }

    /**
     * Whether this task can skip to its series' next day: an open, stored occurrence of a repeating task. The server
     * skips only a stored occurrence, and one the calendar projects is not stored until it is changed.
     */
    val canSkipOccurrence: Boolean
        get() = kind == ItemKind.TASK && repeatRule != null && status == TaskStatus.NOT_DONE && !isUnstoredOccurrence

    /** Whether this task may be a subtask or have subtasks: the server keeps repeating tasks out of task trees. */
    val canJoinTaskTree: Boolean get() = repeat == TaskRepeat.NONE

    /** Whether a tick finishes the item; a tick on one that is done or was given up opens it again. */
    val finishesOnTick: Boolean get() = status == TaskStatus.NOT_DONE || status == TaskStatus.MISSED
}

/**
 * Whether the item is in the day of the member [userId]: their own value of it, else the rule, which holds every event
 * and a task assigned to them, with others or alone, or to nobody. An unknown [userId] leaves nothing out.
 */
fun WorkItem.isInDayOf(userId: String?): Boolean = when (timelineVisibility) {
    TimelineVisibility.SHOWN -> true
    TimelineVisibility.HIDDEN -> false
    null -> kind == ItemKind.EVENT || assignees.isEmpty() || userId == null || userId in assignees
}

/** An occurrence's place in its series: the series' id and the rule day (`YYYY-MM-DD`) it stands for. */
data class SeriesPlace(val seriesId: String, val occurrenceDate: String)

/** One thing that happened to a task, as the server notes it in the trail (`kind` as stored). */
data class TrailLogEntry(
    val kind: String,
    val day: String? = null,
    val fromDay: String? = null,
    val from: String? = null,
    val to: String? = null,
    val eventName: String? = null,
)

/** What the server keeps of a task's way through the days: the day it was first planned for, how it ended, its log. */
data class TaskTrail(
    val since: String?,
    val completedOn: String?,
    val firstFrom: String?,
    val firstTo: String?,
    val log: List<TrailLogEntry>,
)

/** Which tasks a list asks for; each is a superset of the one before it. */
enum class TaskScope { TODAY, PLANNED, ALL }

/** What a person can change on a task or an event; the repository turns each into writes. */
sealed interface ItemChange {
    data class Title(val text: String) : ItemChange
    data class Done(val done: Boolean) : ItemChange

    /** The task will not be done: it closes like a done one, on its day, and a series goes on to its next day. */
    data object WontDo : ItemChange
    data class Description(val text: String) : ItemChange
    data class Place(val text: String) : ItemChange
    data class Flagged(val flagged: Boolean) : ItemChange

    /** The link of an event; an empty [text] takes it away. */
    data class Url(val text: String) : ItemChange

    /** A change of a relation that holds one target, [targetId]; `null` for none. */
    sealed interface OneTarget : ItemChange {
        val targetId: String?
    }

    /** Puts an event on another calendar. */
    data class Calendar(val calendarId: String) : OneTarget {
        override val targetId: String get() = calendarId
    }

    /** How a task reminds of itself at its time. */
    data class Reminder(val reminder: TaskReminder) : ItemChange
    data class Reschedule(val schedule: Schedule) : ItemChange

    /** Puts a task at [order] among the tasks of its day, and on the day of [schedule] when it names one. */
    data class Arrange(val order: Double, val schedule: Schedule? = null) : ItemChange
    /** A preset, or [TaskRepeat.CUSTOM] with the [rule] the person composed. */
    data class Repeat(val repeat: TaskRepeat, val rule: RepeatRule? = null) : ItemChange

    /** The last day of a repeating event's series (`YYYY-MM-DD`); `null` repeats it without an end. */
    data class SeriesEnd(val date: String?) : ItemChange

    /** Moves a repeating task to its next day and keeps no record of this one, unlike [WontDo]. */
    data object SkipOccurrence : ItemChange

    /** `null` is no project. */
    data class Project(val projectId: String?) : OneTarget {
        override val targetId: String? get() = projectId
    }

    /** Makes a task a subtask of the task [parentId]; `null` puts it at the top. */
    data class Parent(val parentId: String?) : OneTarget {
        override val targetId: String? get() = parentId
    }
    data class AddPerson(val personId: String) : ItemChange
    data class RemovePerson(val personId: String) : ItemChange
    data class RemoveFile(val fileId: String) : ItemChange
    /** Assigns a task of a space to exactly these members; an empty list assigns none. */
    data class Assignees(val userIds: List<String>) : ItemChange

    /**
     * A value that belongs to the member alone on an item of a space, where nobody else sees or changes it. In the
     * personal tenant an event has its alert and travel time as any other property.
     */
    sealed interface OwnValue : ItemChange

    /** The alert of an event, minutes before its start; `null` for none. */
    data class Alert(val minutes: Int?) : OwnValue

    /** The travel time before an event, in minutes; `null` for none. */
    data class Travel(val minutes: Int?) : OwnValue

    /** The member's own answer to an event of a space; `null` takes it back. */
    data class Response(val response: EventResponse?) : OwnValue

    /** The member's private note on an event of a space. */
    data class PrivateNote(val text: String) : OwnValue

    /** Whether the item of a space is in the member's day: `true` writes `shown`, `false` `hidden`. */
    data class InMyDay(val shown: Boolean) : OwnValue
    data class Unlink(val value: LinkedValue) : ItemChange
    data class Relink(val value: LinkedValue) : ItemChange
}

/**
 * The change that sets what this item holds where [change] writes: it puts back what [change] replaces, and says what
 * the person who makes [change] saw. `null` for a change that cannot be taken back as one write.
 */
@Suppress("CyclomaticComplexMethod") // One branch per change.
fun WorkItem.inverse(change: ItemChange): ItemChange? = when (change) {
    is ItemChange.Title -> ItemChange.Title(title)
    is ItemChange.Done -> ItemChange.Done(status == TaskStatus.DONE).takeIf { status != TaskStatus.WONT_DO }
    is ItemChange.Description -> ItemChange.Description(description)
    is ItemChange.Place -> ItemChange.Place(place)
    is ItemChange.Flagged -> ItemChange.Flagged(flagged)
    is ItemChange.Reminder -> ItemChange.Reminder(reminder)
    is ItemChange.Reschedule -> ItemChange.Reschedule(schedule)
    is ItemChange.Assignees -> ItemChange.Assignees(assignees)
    is ItemChange.Alert -> ItemChange.Alert(alertMinutes)
    is ItemChange.Travel -> ItemChange.Travel(travelMinutes)
    is ItemChange.Url -> ItemChange.Url(url)
    is ItemChange.Calendar -> calendar?.let { ItemChange.Calendar(it.id) }
    is ItemChange.Response -> ItemChange.Response(response)
    is ItemChange.PrivateNote -> ItemChange.PrivateNote(privateNote)
    ItemChange.WontDo,
    is ItemChange.InMyDay,
    is ItemChange.Arrange,
    is ItemChange.Repeat,
    is ItemChange.SeriesEnd,
    ItemChange.SkipOccurrence,
    is ItemChange.Project,
    is ItemChange.Parent,
    is ItemChange.AddPerson,
    is ItemChange.RemovePerson,
    is ItemChange.RemoveFile,
    is ItemChange.Unlink,
    is ItemChange.Relink,
    -> null
}

/**
 * The change that sets what this item holds where [change] writes: also the end of its series, and a status that no
 * single write puts back.
 */
fun WorkItem.holding(change: ItemChange): ItemChange? = when {
    change is ItemChange.SeriesEnd -> ItemChange.SeriesEnd(seriesEnd)
    change is ItemChange.Done || change is ItemChange.WontDo -> when (status) {
        TaskStatus.NOT_DONE -> ItemChange.Done(false)
        TaskStatus.DONE -> ItemChange.Done(true)
        TaskStatus.WONT_DO -> ItemChange.WontDo
        TaskStatus.MISSED -> null
    }
    else -> inverse(change)
}

/** What a person can pick for the project and the people of an item. */
data class Choices(val projects: List<ProjectRef>, val people: List<EntityRef>)

/**
 * A task to create: it lands on [date] (`null` is no date), at [timeFrom] (only with a day) when it has one, and in
 * [projectId] when one is named.
 */
data class NewTask(
    val title: String,
    val date: String?,
    val projectId: String?,
    val timeFrom: String? = null,
    val flagged: Boolean = false,
    val description: String = "",
    /** The task the new one is a subtask of, `null` for a task at the top. */
    val parentId: String? = null,
    /** The tenant the task is created in. */
    val tenant: Tenant = Tenant.Personal,
    /** Whom the person assigned it to, empty for nobody; `null` when they did not choose. */
    val assignees: List<String>? = null,
)

/**
 * Who a new task of [tenant] is assigned to: whom the person [chosen], else [me] in a shared project and nobody in
 * the personal tenant.
 */
fun assigneesOfNew(chosen: List<String>?, tenant: Tenant, me: String?): List<String> =
    chosen ?: listOfNotNull(me.takeIf { tenant != Tenant.Personal })

/** Whether [id] names an occurrence the calendar projects but the server has not stored, `series@YYYY-MM-DD`. */
fun isUnstoredOccurrenceId(id: String): Boolean = '@' in id
