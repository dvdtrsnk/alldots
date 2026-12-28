package cz.alldots.app.domain

import cz.alldots.app.core.MeetingTaskStatus

/** A task of an event; [detail] is the day it was finished on, or the name of the event it went to. */
data class MeetingTask(val id: String, val title: String, val status: MeetingTaskStatus, val detail: String?)

/** An action item of the event's transcripts the person may turn into a task. */
data class MeetingSuggestion(
    val transcriptId: String,
    val actionItemId: Int,
    val text: String,
    val ownerLabel: String?,
    val due: String?,
)

/** The tasks of an event, and the tasks its transcripts offer. */
interface MeetingRepository {
    /**
     * The id of the page of the event the calendar names [ref] (a stored event, an occurrence `<seriesId>@<day>` or
     * an event of a subscribed calendar), made the first time it is asked for. The page is the event the tasks,
     * notes and recordings of [ref] belong to, and stays the same when the event is moved, renamed or changed.
     */
    suspend fun page(ref: String): RepositoryResult<String>

    suspend fun tasks(eventId: String): RepositoryResult<List<MeetingTask>>

    suspend fun suggestions(eventId: String): RepositoryResult<List<MeetingSuggestion>>

    /**
     * Makes a task of [title] that the event hosts. A refusal leaves no task behind; after a failure with no answer from
     * the server ([cz.alldots.app.core.FailureKind.UNAVAILABLE]) the task may have been made without the event.
     */
    suspend fun addTask(eventId: String, title: String): RepositoryResult<Unit>

    suspend fun setDone(taskId: String, done: Boolean): RepositoryResult<Unit>
}
