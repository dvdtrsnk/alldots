package cz.alldots.app.presentation

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.EventLock
import cz.alldots.app.core.EventMergeRefusal
import cz.alldots.app.core.EventResponse
import cz.alldots.app.core.EventShareRefusal
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.LockRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.RepeatRule
import cz.alldots.app.core.TaskReminder
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.core.ValueLink

enum class ItemDetailsPhase { LOADING, CONTENT, ERROR }

/** What a member's calendar is to a space event: the one it is synced with, a copy that follows it, or an invitation. */
enum class ItemBindingRole { SOURCE_OF_TRUTH, OBSERVER, ATTENDEE }

/** A calendar a space event is bound to: [member] is the member whose calendar it is, `null` when they cannot be named. */
data class ItemBinding(val role: ItemBindingRole, val member: MemberView?)

/** Why the repeat of an occurrence of a repeating task cannot be changed from its details. */
enum class RepeatLock { DONE, SKIPPED, MISSED }

/** Whether the project and people a person can pick are loaded; they load when the first picker opens. */
enum class ChoicesPhase { IDLE, LOADING, READY, ERROR }

/**
 * The Podrobnosti sheet of a task or an event. Times are `HH:mm` and days `yyyy-MM-dd`; a missing [timeFrom] is an
 * item that lasts all day ([allDay] is only for events: a task without a time has none). [lengthMinutes] is derived
 * from start and end. Fields the other kind does not have stay at their empty value. [notice] is a failed write, with
 * no kind when nobody expected the failure; the sheet shows what the server holds again.
 *
 * [repeatRule] of an event is the rule of its series and [seriesEnd] the series' last day. A change of the title,
 * the place or the time of an occurrence of a repeating event waits for the answer to [askingScope]: whether it is
 * for this occurrence alone or for the later ones too.
 *
 * [attendance] is who an event's meeting invites and how each answered, `null` for a task, for an event without
 * attendees that the person cannot invite to, and until it is read. [sentAnswer] is the person's answer to it that was sent and that no read has
 * returned yet; the attendance shows it until a read returns it or the sheet is left.
 */
data class ItemDetailsState(
    val phase: ItemDetailsPhase = ItemDetailsPhase.LOADING,
    val failure: FailureKind? = null,
    val kind: ItemKind = ItemKind.TASK,
    val title: String = "",
    val done: Boolean = false,
    /** The person decided not to do the task: a cross where a done task has a check. */
    val skipped: Boolean = false,
    /**
     * An occurrence of a repeating task that was not done on its day, which the nightly job closed: it is history, and
     * its series goes on from the open occurrence.
     */
    val missed: Boolean = false,
    /** What happened to the task, oldest first; empty for a task that never moved. */
    val history: List<ItemHistoryEntry> = emptyList(),
    val description: String = "",
    val place: String = "",
    val flagged: Boolean = false,
    /** How a task reminds of itself at its time (or at 9:00 without one); always [TaskReminder.OFF] for an event. */
    val reminder: TaskReminder = TaskReminder.OFF,
    val date: String? = null,
    val endDate: String? = null,
    val timeFrom: String? = null,
    val timeTo: String? = null,
    val allDay: Boolean = false,
    val lengthMinutes: Int? = null,
    val repeat: TaskRepeat = TaskRepeat.NONE,
    /**
     * The rule of a repeating task, for its label and the custom editor, or of an event's series; `null` when it does
     * not repeat.
     */
    val repeatRule: RepeatRule? = null,
    /** Grows whenever a read brings another repetition, so an editor that is open can name the one it opened with. */
    val repeatRevision: Int = 0,
    val seriesEnd: String? = null,
    /** An open occurrence of a repeating task, which can move to its next day. */
    val canSkipOccurrence: Boolean = false,
    val project: ProjectRef? = null,
    val people: List<EntityRef> = emptyList(),
    val files: List<EntityRef> = emptyList(),
    val hostEvents: List<EntityRef> = emptyList(),
    val company: EntityRef? = null,
    val projectLink: ValueLink? = null,
    val peopleLink: ValueLink? = null,
    val choices: ChoicesPhase = ChoicesPhase.IDLE,
    /** The projects the person can pick, those whose path holds [projectSearch] when it is not blank. */
    val projectChoices: List<ProjectRef> = emptyList(),
    val projectSearch: String = "",
    val personChoices: List<EntityRef> = emptyList(),
    /**
     * In a shared project, the person's own people that have no copy there; they are listed after [personChoices], and
     * choosing one asks [bring] first.
     */
    val ownPersonChoices: List<EntityRef> = emptyList(),
    val bring: BringQuestion? = null,
    val notice: Failed? = null,
    val attendance: ItemAttendance? = null,
    /** An occurrence of a repeating event: deleting it asks whether the later occurrences go too. */
    val repeating: Boolean = false,
    val askingScope: Boolean = false,
    val sentAnswer: AttendanceReply? = null,
    /** A task can be tracked as a habit; an event cannot. */
    val canTrackHabit: Boolean = false,
    /** The repeating task is tracked as a habit, which counts its streaks over the days it is scheduled on. */
    val habit: Boolean = false,
    /** The habit switch is being saved. */
    val habitSaving: Boolean = false,
    /** The task this task is a subtask of; `null` for a task at the top and for an event. */
    val parent: EntityRef? = null,
    /** A task that can have subtasks: the server keeps repeating tasks out of task trees. */
    val canHaveSubtasks: Boolean = false,
    /** The tasks below the task, each under its parent; empty until [ItemDetailsAction.LoadSubtasks] asked for them. */
    val subtasks: List<SubtaskRow> = emptyList(),
    /** The calendar of an event. */
    val calendar: EntityRef? = null,
    /** Minutes before the start an event alerts, `null` for no alert; in a space the member's own value. */
    val alertMinutes: Int? = null,
    /** Minutes of travel before an event, `null` for none; in a space the member's own value. */
    val travelMinutes: Int? = null,
    /** The link of an event. */
    val url: String = "",
    /**
     * Something the person did in the sheet is being written (a change of the item or its habit, of a subtask or of who
     * comes, or the deletion); without a connection only until the device has queued it.
     */
    val saving: Boolean = false,
    /** The item is one of a shared space, which offers no habit, attendance or Semp. */
    val inSpace: Boolean = false,
    /** The member can only read: the sheet offers no edit but the values that are the member's own. */
    val readOnly: Boolean = false,
    /**
     * The member's own values cover the whole series but the occurrences changed on their own: they can only read, and
     * the item is an occurrence that is not stored, which only a write of the space would give values of its own.
     */
    val ownValuesOfSeries: Boolean = false,
    /** The members a task of a space is assigned to, by name; always empty for an event and outside a space. */
    val assignees: List<MemberView> = emptyList(),
    /** Who created the item and who last changed it, in a space; `null` outside one or when neither is named. */
    val attribution: Attribution? = null,
    /**
     * The member's answer to an event of a space (`null` before they gave one) and their private note on it, which only
     * they see and write. Empty for a task and outside a space.
     */
    val response: EventResponse? = null,
    val privateNote: String = "",
    /** Whether the item of a space is in the member's day by the rule and their value; `null` outside a space. */
    val inMyDay: Boolean? = null,
    /** The personal event is on a writable calendar of an internet account, so it can move into a space. */
    val canShare: Boolean = false,
    /** The spaces the person is an owner or an editor of, to move the event into; empty until they are read. */
    val shareSpaces: List<ShareSpace> = emptyList(),
    /** The space whose projects [shareProjects] lists, `null` before one was asked for. */
    val shareProjectsSpaceId: String? = null,
    val shareProjects: List<ProjectRef> = emptyList(),
    val shareProjectsPhase: ChoicesPhase = ChoicesPhase.IDLE,
    /** The event is being moved into a space. */
    val sharing: Boolean = false,
    /** Why the server refused to move the event; the event is as it was. */
    val shareRefusal: EventShareRefusal? = null,
    /** The space events this personal event looks like, which the person may merge it into; empty until read. */
    val mergeProposals: List<ItemMergeProposal> = emptyList(),
    /** The event is being merged into a space event, or was: no proposal can be decided and no edit made. */
    val merging: Boolean = false,
    /** Why the server refused to merge the event; both events are as they were. */
    val mergeRefusal: EventMergeRefusal? = null,
    /** The calendars the event of a space is bound to, the source of truth first; empty for an event with none. */
    val bindings: List<ItemBinding> = emptyList(),
    /** The event has bindings and none follows a calendar as its source of truth any more. */
    val bindingEnded: Boolean = false,
    /** The person's answer to the event is sent through their own calendar, where they hold its invitation. */
    val responseGoesToCalendar: Boolean = false,
    /** The provider of the calendar deleted or cancelled the event. */
    val cancelled: Boolean = false,
    /**
     * The fields the calendar holds cannot be edited (name, date, times, time zone, place, description, link,
     * repetition, calendar, guests, trash and restore): a calendar keeps them from this person, or the event of a space
     * has not said yet whether one does. Everything else of the sheet stays as the person's role allows.
     */
    val bindingReadOnly: Boolean = false,
    /** Why the event's calendar decides; `null` for a person whose calendar lets them change the event. */
    val calendarLock: EventLock? = null,
    /**
     * The server refused a change of the event because it is synced with another member's calendar: the last one, or one
     * made before that waited for the server.
     */
    val bindingRefused: Boolean = false,
    /** The server refused a change of the event because its calendar decides about it, also one made before. */
    val refusal: LockRefusal? = null,
    /**
     * The IANA name of the space's zone, in which the days and times of the item are; `null` in the personal tenant,
     * until it is read, and while the person's zone is known to be the same.
     */
    val timezone: String? = null,
    /** Whether the person is reminded of the item: not of a task that is not in their day. */
    val offersReminder: Boolean = true,
    /** The move of the item to a project of another tenant. */
    val move: ItemMoveView = ItemMoveView(),
) {
    /**
     * The habit switch is offered: a task that does not repeat starts repeating with the habit, which a person who only
     * reads the project cannot do, while the habit of a repeating task is each person's own.
     */
    val takesHabitSwitch: Boolean get() = !habitSaving && (repeat != TaskRepeat.NONE || !readOnly)

    /**
     * A done, skipped or missed occurrence of a repeating task is history: its series is changed from the open one, so
     * its repeat is shown and cannot be changed here. `null` when it can.
     */
    val repeatLock: RepeatLock?
        get() = when {
            repeat == TaskRepeat.NONE -> null
            missed -> RepeatLock.MISSED
            done -> RepeatLock.DONE
            skipped -> RepeatLock.SKIPPED
            else -> null
        }
}
