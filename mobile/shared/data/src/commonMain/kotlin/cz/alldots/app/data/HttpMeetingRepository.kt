package cz.alldots.app.data

import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.MeetingTaskStatus
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.MeetingRepository
import cz.alldots.app.domain.MeetingSuggestion
import cz.alldots.app.domain.MeetingTask
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** `POST /api/events/pages/:ref`. */
@Serializable
internal data class EventPageDto(val eventId: String)

/** `GET /api/events/:id/tasks`. */
@Serializable
internal data class MeetingTasksDto(val tasks: List<MeetingTaskDto> = emptyList())

@Serializable
internal data class MeetingTaskDto(val taskId: String, val title: String = "", val state: MeetingTaskStateDto)

/** A task's standing in the event: the [kind] and, for the two kinds that finished elsewhere, where to. */
@Serializable
internal data class MeetingTaskStateDto(
    val kind: String,
    val completedOn: String? = null,
    val eventName: String? = null,
    val lastEventName: String? = null,
)

/** One element of `GET /api/events/:id/transcript-action-items`. */
@Serializable
internal data class MeetingSuggestionDto(
    val transcriptId: String,
    val actionItemId: Int,
    val text: String = "",
    val ownerLabel: String? = null,
    val due: String? = null,
)

/**
 * The tasks of an event over the event routes of the server. A task is made in the tasks database and then put into the
 * event by the route of its own, because the server takes `Tasks.hostEvents` from no item write; it is finished through
 * the same item write the Podrobnosti sheet uses.
 */
internal class HttpMeetingRepository(
    private val api: AuthenticatedApi,
    private val items: ItemsApi,
    private val writes: ItemWrites,
    private val details: ItemRepository,
) : MeetingRepository {

    override suspend fun page(ref: String): RepositoryResult<String> =
        api.send(HttpMethod.Post, "/api/events/pages/$ref").decode<EventPageDto>().map { it.eventId }

    override suspend fun tasks(eventId: String): RepositoryResult<List<MeetingTask>> =
        api.send(HttpMethod.Get, "/api/events/$eventId/tasks").decode<MeetingTasksDto>()
            .map { found -> found.tasks.map { it.toTask() } }

    override suspend fun suggestions(eventId: String): RepositoryResult<List<MeetingSuggestion>> =
        api.send(HttpMethod.Get, "/api/events/$eventId/transcript-action-items")
            .decode<List<MeetingSuggestionDto>>()
            .map { found ->
                found.map { MeetingSuggestion(it.transcriptId, it.actionItemId, it.text, it.ownerLabel, it.due) }
            }

    override suspend fun addTask(eventId: String, title: String): RepositoryResult<Unit> {
        val made = items.databaseId(WorkKeys.TASKS).then { database ->
            val properties = buildJsonObject {
                put(WorkKeys.NAME, title)
                put(WorkKeys.STATUS, "notDone")
            }
            writes.create(database, properties)
        }
        // A task that was made must not stay outside the event because the screen closed.
        val hosted = withContext(NonCancellable) { made.then { task -> host(eventId, task.id) } }
        currentCoroutineContext().ensureActive()
        return hosted
    }

    /**
     * Puts the task just made into the event. Without an answer the server may have taken it, so the event is asked. A
     * task the event refused or does not hold is deleted again, or adding it once more would leave two of them; one the
     * event could not be asked about may be in it and stays.
     */
    private suspend fun host(eventId: String, taskId: String): RepositoryResult<Unit> {
        val put = api.send(HttpMethod.Put, "/api/tasks/$taskId/host-events/$eventId")
        val hosted = put.ignoreBody()
        if (hosted is RepositoryResult.Content) return hosted
        val held = if (put.isRefused()) emptyList() else (tasks(eventId) as? RepositoryResult.Content)?.value
        val isHosted = held?.any { it.id == taskId }
        if (isHosted == false) writes.delete(taskId)
        return if (isHosted == true) RepositoryResult.Content(Unit) else hosted
    }

    override suspend fun setDone(taskId: String, done: Boolean): RepositoryResult<Unit> =
        details.load(ItemKind.TASK, taskId).then { task -> details.update(task, ItemChange.Done(done)) }.map { }
}

private fun MeetingTaskDto.toTask(): MeetingTask = when (state.kind) {
    "missed" -> MeetingTask(taskId, title, MeetingTaskStatus.MISSED, null)
    "done" -> MeetingTask(taskId, title, MeetingTaskStatus.DONE, null)
    "doneElsewhere" -> MeetingTask(
        taskId,
        title,
        MeetingTaskStatus.DONE_ELSEWHERE,
        state.completedOn ?: state.eventName,
    )
    "moved" -> MeetingTask(taskId, title, MeetingTaskStatus.MOVED, state.lastEventName)
    else -> MeetingTask(taskId, title, MeetingTaskStatus.OPEN, null)
}
