package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MeetingTaskStatus

enum class MeetingPhase { LOADING, CONTENT, ERROR }

/** A task of the event; [detail] is the day it was finished on or the event it went to; [busy] while it is written. */
data class MeetingTaskRow(
    val id: String,
    val title: String,
    val status: MeetingTaskStatus,
    val detail: String?,
    val busy: Boolean,
)

/** An action item of the event's transcripts that can become a task. */
data class MeetingSuggestionRow(
    val transcriptId: String,
    val actionItemId: Int,
    val text: String,
    val ownerLabel: String?,
    val due: String?,
    val busy: Boolean,
)

data class MeetingPersonRow(val id: String, val name: String)

/**
 * The page of an event: when and where it is, the tasks it hosts, the tasks its transcripts suggest, its recordings,
 * who takes part, and its project and company (`#RRGGBB` [projectColor]). [date] and [endDate] are `YYYY-MM-DD`,
 * [timeFrom] and [timeTo] `HH:MM`; no [timeFrom] is an all-day event. [refreshing] is true while a
 * [MeetingAction.Refresh] reads again with the page on screen. [transcriptsEnabled] is whether the Transcripts
 * app module is switched on, which the suggestions, the recordings and the recorder depend on: while it is `false`
 * (also until the window has learned the app modules) neither list is read and both are empty. [refusedTask] is the
 * title of the new task the last change could not add; [writeFailure] alone can also mean that the change was made and
 * only the page could not be read again. [attendance] is who the meeting of an event of a shared space invites and how
 * each answered; `null` outside a space, until it is read, and for an event without attendees that the person cannot
 * invite to. [inSpace] is the page of an event of a shared space, which is on for
 * Transcripts, and [readOnly] a member of it who can only read. [pageRefused] is a page the server refused that member:
 * its phase is [MeetingPhase.ERROR], and the event shows only what its Podrobnosti hold. A [MeetingAction.Retry] reads
 * the page again and sets it again when the server still refuses.
 */
data class MeetingState(
    val phase: MeetingPhase = MeetingPhase.LOADING,
    val failure: FailureKind? = null,
    val refreshing: Boolean = false,
    val title: String = "",
    val place: String = "",
    val date: String? = null,
    val endDate: String? = null,
    val timeFrom: String? = null,
    val timeTo: String? = null,
    val projectName: String? = null,
    val projectColor: String? = null,
    val companyName: String? = null,
    val people: List<MeetingPersonRow> = emptyList(),
    val tasks: List<MeetingTaskRow> = emptyList(),
    val suggestions: List<MeetingSuggestionRow> = emptyList(),
    val recordings: List<RecordingRow> = emptyList(),
    val working: Boolean = false,
    val writeFailure: Failed? = null,
    val transcriptsEnabled: Boolean = false,
    val refusedTask: String? = null,
    val inSpace: Boolean = false,
    val readOnly: Boolean = false,
    val pageRefused: Boolean = false,
    val attendance: ItemAttendance? = null,
) {
    /** Whether the page lists people: of a space only when the event has an attendance or linked people. */
    val showsPeople: Boolean get() = !inSpace || attendance != null || people.isNotEmpty()

    /**
     * The organizer and the attendees of a shared event who are not among [people], by name or else address, each
     * once; an event of one's own lists its people alone.
     */
    val invitedNames: List<String>
        get() {
            val invited = attendance?.takeIf { inSpace } ?: return emptyList()
            val linked = people.map { it.id }.toSet()
            val listed = people.map { it.name }.toSet()
            val organizer = invited.organizer?.let { Guest(it.name, it.address, null) }
            val guests = listOfNotNull(organizer) + invited.attendees.map { Guest(it.name, it.address, it.personId) }
            // One entry per address; a guest without one is the same person as an addressed guest of that name.
            val (addressed, unaddressed) = guests.partition { it.address != null }
            val addressedNames = addressed.mapNotNull { it.name }.toSet()
            val byAddress = addressed.groupBy { it.address?.lowercase() }.values
            val byName = unaddressed.filter { it.name !in addressedNames }.groupBy { it.name }.values
            return (byAddress + byName)
                .filter { same -> same.none { it.personId in linked && it.personId != null || it.name in listed } }
                .mapNotNull { same -> same.firstNotNullOfOrNull { it.name } ?: same.first().address }
        }
}

private data class Guest(val name: String?, val address: String?, val personId: String?)

sealed interface MeetingAction {
    data object Retry : MeetingAction

    /** Reads again in place; the page stays on screen. */
    data object Refresh : MeetingAction

    /** Finishes the task, or opens it again when it is finished. */
    data class ToggleTask(val taskId: String) : MeetingAction

    /** Makes a task of [title] that the event hosts; a blank title makes nothing. */
    data class AddTask(val title: String) : MeetingAction

    /** Makes a task of an action item the transcripts suggest. */
    data class AddSuggestion(val transcriptId: String, val actionItemId: Int) : MeetingAction

    data class OpenTask(val taskId: String) : MeetingAction

    data class OpenRecording(val recordingId: String) : MeetingAction

    data object OpenNotes : MeetingAction

    data object OpenDetails : MeetingAction

    data object DismissFailure : MeetingAction
}

/** Where the page asks the app to go. */
sealed interface MeetingEffect {
    data class ShowTask(val taskId: String) : MeetingEffect

    data class ShowRecording(val recordingId: String) : MeetingEffect

    data class ShowNotes(val eventId: String) : MeetingEffect

    data class ShowDetails(val eventId: String) : MeetingEffect
}
