package cz.alldots.app.domain

import cz.alldots.app.core.SempTaskField
import cz.alldots.app.core.SempTaskRule

/**
 * An automatic task of a project. [rule] is `null` for a kind the app does not edit; [ruleLabel] is the server's text
 * of any rule, in the person's language. [onEvent] marks a task that an event starts.
 * [task] is what the agent is told to do. [threadId] is `null` in a space.
 */
data class SempProjectTask(
    val id: String,
    val name: String,
    val ruleLabel: String,
    val enabled: Boolean,
    val threadId: String?,
    val lastAt: String?,
    val lastFailed: Boolean,
    val lastWaiting: Boolean,
    val lastErrorSummary: String?,
    val task: String,
    val rule: SempTaskRule?,
    val onEvent: Boolean,
)

/** Whether the server runs an automatic task on request: one that is on and that no event starts. */
fun sempTaskCanRun(enabled: Boolean, onEvent: Boolean): Boolean = enabled && !onEvent

/** A new automatic task. */
data class SempTaskDraft(val name: String, val rule: SempTaskRule, val task: String)

/** What an edit of an automatic task changes; `null` leaves the field as it is. */
data class SempTaskChange(val name: String? = null, val rule: SempTaskRule? = null, val task: String? = null)

/** The answer to a write of an automatic task: done, or refused because of one [Refused.field] of it. */
sealed interface SempTaskWrite<out T> {
    data class Done<T>(val value: T) : SempTaskWrite<T>
    data class Refused(val field: SempTaskField) : SempTaskWrite<Nothing>
}

/** How a run on request was taken; [ALREADY_RUNNING] when another run of the task waits or is under way. */
enum class SempTaskTrigger { STARTED, ALREADY_RUNNING }

/** The automatic tasks of a project's agent. One is switched off, never deleted. */
interface SempProjectTaskRepository {
    suspend fun tasks(projectId: String): RepositoryResult<List<SempProjectTask>>

    /** Creates a task and answers it as the list shows it. */
    suspend fun createTask(projectId: String, draft: SempTaskDraft): RepositoryResult<SempTaskWrite<SempProjectTask>>

    suspend fun editTask(taskId: String, change: SempTaskChange): RepositoryResult<SempTaskWrite<Unit>>

    suspend fun setTaskEnabled(taskId: String, enabled: Boolean): RepositoryResult<Unit>

    /** Runs the automatic task [taskId] now. */
    suspend fun runTask(taskId: String): RepositoryResult<SempTaskTrigger>
}
