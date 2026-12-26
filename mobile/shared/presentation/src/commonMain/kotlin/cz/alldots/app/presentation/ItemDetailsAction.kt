package cz.alldots.app.presentation

import cz.alldots.app.core.EventResponse
import cz.alldots.app.core.LinkedValue
import cz.alldots.app.core.RepeatRule
import cz.alldots.app.core.TaskReminder
import cz.alldots.app.core.TaskRepeat

sealed interface ItemDetailsAction {
    /** Loads the item again behind the failure screen. */
    data object Retry : ItemDetailsAction
    data object DismissNotice : ItemDetailsAction

    /** Loads the projects and people a person can pick, once. */
    data object LoadChoices : ItemDetailsAction

    /** A text typed into a field; [shown] is the one the field showed when typing began, unless the sheet shows it. */
    sealed interface Typed : ItemDetailsAction {
        val shown: String?
    }
    data class SetTitle(val title: String, override val shown: String? = null) : Typed
    data object ToggleDone : ItemDetailsAction

    /** Tracks the repeating task as a habit, or stops. A task that does not repeat starts repeating every day. */
    data class SetHabit(val on: Boolean) : ItemDetailsAction

    /** The quick second tap on the check mark: the task will not be done. */
    data object Skip : ItemDetailsAction
    data class SetDescription(val text: String, override val shown: String? = null) : Typed
    data class SetPlace(val text: String, override val shown: String? = null) : Typed
    data class SetFlagged(val flagged: Boolean) : ItemDetailsAction

    /** How a task reminds of itself at its time; an event and a task without a day ignore it. */
    data class SetReminder(val reminder: TaskReminder) : ItemDetailsAction

    /** A new day; `null` removes the day (and so the times) of a task. An event always has a day. */
    data class SetDate(val date: String?) : ItemDetailsAction

    /** The start switch of a task: on starts at 9:00, off removes start and end. */
    data class SetTimed(val timed: Boolean) : ItemDetailsAction

    /** The end switch of a task: on ends half an hour after the start, off removes the end. */
    data class SetEnded(val ended: Boolean) : ItemDetailsAction
    data class SetTimeFrom(val time: String) : ItemDetailsAction
    data class SetTimeTo(val time: String) : ItemDetailsAction

    /** The all-day switch of an event. */
    data class SetAllDay(val allDay: Boolean) : ItemDetailsAction
    /** A preset; [TaskRepeat.CUSTOM] is set with [SetRepeatRule]. */
    data class SetRepeat(val repeat: TaskRepeat) : ItemDetailsAction

    /**
     * A rule the person composed in the custom repeat editor, which opened with the repetition numbered [revision]
     * ([ItemDetailsState.repeatRevision]); `null` for the one shown.
     */
    data class SetRepeatRule(val rule: RepeatRule, val revision: Int? = null) : ItemDetailsAction

    /** The last day of a repeating event's series, `YYYY-MM-DD`; `null` repeats it without an end. */
    data class SetSeriesEnd(val date: String?) : ItemDetailsAction

    /**
     * The answer to [ItemDetailsState.askingScope]: the change waiting for it is written to this occurrence alone or
     * to it and every later occurrence of its series.
     */
    data class ApplyScope(val scope: CalendarChangeScope) : ItemDetailsAction

    /** The question of [ItemDetailsState.askingScope] was cancelled: the change waiting for it is dropped. */
    data object CancelScope : ItemDetailsAction

    /** Moves a repeating task to its next day without keeping this one, unlike [Skip] (won't do). */
    data object SkipOccurrence : ItemDetailsAction

    /**
     * Narrows [ItemDetailsState.projectChoices] to the projects whose path ("Parent > Child") holds [text], ignoring
     * case, so a project is found by its own name and by the name of any project above it; blank shows them all.
     */
    data class SearchProjects(val text: String) : ItemDetailsAction

    /** Searches the person's own people available to bring into this project. */
    data class SearchOwnPeople(val text: String) : ItemDetailsAction

    /** `null` is no project. */
    data class SelectProject(val projectId: String?) : ItemDetailsAction
    data class TogglePerson(val personId: String) : ItemDetailsAction
    data class RemoveFile(val fileId: String) : ItemDetailsAction

    /**
     * Assigns a task of a space to exactly these members, from the member picker; an empty list assigns none. [shown]
     * are the ones the picker opened with.
     */
    data class SetAssignees(val userIds: List<String>, val shown: List<String>? = null) : ItemDetailsAction

    /** What only the member has of an event of a space. */
    sealed interface OwnOfEvent : ItemDetailsAction

    /** The member's own answer to an event of a space; `null` takes it back. */
    data class SetResponse(val response: EventResponse?) : OwnOfEvent

    /** The member's private note on an event of a space. */
    data class SetPrivateNote(val text: String) : OwnOfEvent

    /** Puts the item of a space in the member's day or takes it out, as the member's `timelineVisibility`. */
    data class SetInMyDay(val on: Boolean) : ItemDetailsAction

    /** Stops the project or the people following their source. */
    data class Unlink(val value: LinkedValue) : ItemDetailsAction

    /** Makes the project or the people follow their source again. */
    data class Relink(val value: LinkedValue) : ItemDetailsAction

    /**
     * A new start of an event on [date], at [time] (`HH:mm`) unless it is `null`; the event lasts as long as it did,
     * past midnight and over days too.
     */
    data class SetStart(val date: String, val time: String?) : ItemDetailsAction

    /**
     * A new end of an event on [date], at [time] unless it is `null`; it stays after the start. Without a [date] it is
     * the first such time after the start, or on the last day of an event of a day or longer.
     */
    data class SetEnd(val date: String?, val time: String?) : ItemDetailsAction

    /** The minutes before its start an event alerts; `null` is no alert. In a space the value is the member's own. */
    data class SetAlert(val minutes: Int?) : ItemDetailsAction

    /** The minutes of travel before an event; `null` is none. In a space the value is the member's own. */
    data class SetTravel(val minutes: Int?) : ItemDetailsAction

    /** The link of an event; empty is none. */
    data class SetUrl(val url: String, override val shown: String? = null) : Typed

    /** Puts an event on the calendar [calendarId]. */
    data class SelectCalendar(val calendarId: String) : ItemDetailsAction

    /** Moves the item to the trash. */
    data object Delete : ItemDetailsAction

    /** Deletes an occurrence of a repeating event and every later one, by ending its series before its day. */
    data object DeleteFollowing : ItemDetailsAction

    /**
     * Answers an event's meeting with [reply]: with [onlyOccurrence] this occurrence of a recurring event alone, else
     * the whole meeting (all its events). An event that is not recurring is always answered whole.
     */
    data class AnswerAttendance(val reply: AttendanceReply, val onlyOccurrence: Boolean) : ItemDetailsAction

    /**
     * Invites [invitees] to an event's meeting: with [onlyOccurrence] this occurrence of a recurring event alone, else
     * all its events. [mailboxId] is the mailbox an event that invites by mail sends the invitations from.
     */
    data class Invite(
        val invitees: List<Invitee>,
        val onlyOccurrence: Boolean,
        val mailboxId: String?,
    ) : ItemDetailsAction

    /** Removes the attendee with the address [address], with [onlyOccurrence] from this occurrence alone. */
    data class RemoveAttendee(val address: String, val onlyOccurrence: Boolean) : ItemDetailsAction

    /** What is done with the tasks below the task. */
    sealed interface Subtasks : ItemDetailsAction

    /** Reads the tasks below the task and keeps following them; a sheet that never asks shows none. */
    data object LoadSubtasks : Subtasks

    /** A new task below the task, on its day and in its project; a blank title adds nothing. */
    data class AddSubtask(val title: String) : Subtasks

    /** Finishes a task below the task, or opens a closed one again. */
    data class ToggleSubtask(val taskId: String) : Subtasks

    /** Opens the People item [personId] of an attendee. */
    data class OpenPerson(val personId: String) : ItemDetailsAction

    /** Reads the projects of the space [spaceId], which the share sheet picks one of. */
    data class LoadShareProjects(val spaceId: String) : ItemDetailsAction

    /**
     * Moves the personal event into the space [spaceId], under its project [projectId] when there is one; with
     * [privateDetails] the space keeps neither the description nor the link.
     */
    data class ShareToSpace(
        val spaceId: String,
        val projectId: String?,
        val privateDetails: Boolean,
    ) : ItemDetailsAction

    /** Closes the message of [ItemDetailsState.shareRefusal]. */
    data object DismissShareRefusal : ItemDetailsAction

    /** Merges the personal event into the space event of the proposal [proposalId]. */
    data class AcceptMerge(val proposalId: String) : ItemDetailsAction

    /** Keeps the personal event and the space event of the proposal [proposalId] apart. */
    data class DismissMerge(val proposalId: String) : ItemDetailsAction

    /** Closes the message of [ItemDetailsState.mergeRefusal]. */
    data object DismissMergeRefusal : ItemDetailsAction

    /** Moves the item the shown offer is about to the other tenant. */
    data object ConfirmMove : ItemDetailsAction

    /** Takes down what is shown of a move. */
    data object DismissMove : ItemDetailsAction

    /** Brings the person of [ItemDetailsState.bring] into the shared project and adds the copy to the item. */
    data object ConfirmBring : ItemDetailsAction

    /** Writes the person's own link instead, which only they see. */
    data object LinkOnlyForMe : ItemDetailsAction

    data object DismissBring : ItemDetailsAction
}

sealed interface ItemDetailsEffect {
    /** The item is in the trash: the sheet closes. */
    data object Deleted : ItemDetailsEffect

    /** Shows the People item [personId]. */
    data class ShowPerson(val personId: String) : ItemDetailsEffect

    /**
     * The personal event moved or was merged into the space [spaceId], where it is the event [eventId]: its sheet
     * closes.
     */
    data class SharedToSpace(val spaceId: String, val eventId: String) : ItemDetailsEffect

    /** The item [itemId] is in another tenant now, [spaceId] `null` for the personal one: the sheet is replaced. */
    data class Moved(val itemId: String, val spaceId: String?) : ItemDetailsEffect
}
