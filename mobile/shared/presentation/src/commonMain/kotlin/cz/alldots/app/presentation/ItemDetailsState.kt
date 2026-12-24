package cz.alldots.app.presentation

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.RepeatRule
import cz.alldots.app.core.TaskReminder
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.core.ValueLink

enum class ItemDetailsPhase { LOADING, CONTENT, ERROR }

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
    /** Minutes before the start an event alerts, `null` for no alert. */
    val alertMinutes: Int? = null,
    /** Minutes of travel before an event, `null` for none. */
    val travelMinutes: Int? = null,
    /** The link of an event. */
    val url: String = "",
    /**
     * Something the person did in the sheet is being written (a change of the item or its habit, of a subtask or of who
     * comes, or the deletion); without a connection only until the device has queued it.
     */
    val saving: Boolean = false,
) {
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
