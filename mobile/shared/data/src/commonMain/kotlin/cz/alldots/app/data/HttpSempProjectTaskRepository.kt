package cz.alldots.app.data

import cz.alldots.app.core.SempTaskField
import cz.alldots.app.core.SempTaskRule
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempProjectTask
import cz.alldots.app.domain.SempProjectTaskRepository
import cz.alldots.app.domain.SempTaskChange
import cz.alldots.app.domain.SempTaskDraft
import cz.alldots.app.domain.SempTaskTrigger
import cz.alldots.app.domain.SempTaskWrite
import cz.alldots.app.domain.map
import io.ktor.http.HttpMethod
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put

private const val VALIDATION_CODE = "validation_failed"
private const val RUNNING_CODE = "heartbeat_running"
private const val EVENT_KIND = "onItemEvent"

/** The fields of a task as the server names them in a refusal. */
private val FIELDS =
    mapOf("name" to SempTaskField.NAME, "rule" to SempTaskField.RULE, "task" to SempTaskField.TASK)

@Serializable
internal data class SempTaskListDto(val rows: List<SempTaskDto>)

@Serializable
internal data class SempTaskDto(
    val id: String,
    val name: String,
    val rule: JsonObject? = null,
    val ruleLabel: String = "",
    val enabled: Boolean = false,
    val threadId: String? = null,
    val lastOccurrence: SempLastOccurrenceDto? = null,
    val task: String = "",
)

@Serializable
internal data class SempLastOccurrenceDto(val at: String, val status: String, val errorSummary: String? = null)

@Serializable
internal data class SempEnabledBody(val enabled: Boolean)

/**
 * The automatic tasks of a project's agent, which the server calls heartbeats. An edit is not answered with the label
 * of the new rule, so whoever shows it reads the list again.
 */
class HttpSempProjectTaskRepository(private val api: AuthenticatedApi) : SempProjectTaskRepository {

    override suspend fun tasks(projectId: String): RepositoryResult<List<SempProjectTask>> =
        api.send(HttpMethod.Get, listPath(projectId)).decode<SempTaskListDto>().map { list ->
            list.rows.map { it.toDomain() }
        }

    override suspend fun createTask(
        projectId: String,
        draft: SempTaskDraft,
    ): RepositoryResult<SempTaskWrite<SempProjectTask>> {
        val body = buildJsonObject {
            put("name", draft.name)
            put("rule", draft.rule.toJson())
            put("task", draft.task)
        }
        return api.send(HttpMethod.Post, listPath(projectId), body = body.toString())
            .written { decode<SempTaskDto>().map { it.toDomain() } }
    }

    override suspend fun editTask(taskId: String, change: SempTaskChange): RepositoryResult<SempTaskWrite<Unit>> {
        val body = buildJsonObject {
            change.name?.let { put("name", it) }
            change.rule?.let { put("rule", it.toJson()) }
            change.task?.let { put("task", it) }
        }
        return api.send(HttpMethod.Patch, "/api/heartbeats/$taskId", body = body.toString()).written { ignoreBody() }
    }

    override suspend fun setTaskEnabled(taskId: String, enabled: Boolean): RepositoryResult<Unit> =
        api.send(HttpMethod.Patch, "/api/heartbeats/$taskId", body = ApiJson.encodeToString(SempEnabledBody(enabled)))
            .ignoreBody()

    override suspend fun runTask(taskId: String): RepositoryResult<SempTaskTrigger> {
        val answer = api.send(HttpMethod.Post, "/api/heartbeats/$taskId/trigger")
        return if (answer is ApiResponse.Failure && answer.errorCode() == RUNNING_CODE) {
            RepositoryResult.Content(SempTaskTrigger.ALREADY_RUNNING)
        } else {
            answer.ignoreBody().map { SempTaskTrigger.STARTED }
        }
    }

    private fun listPath(projectId: String) = "/api/projects/$projectId/heartbeats"
}

/** A success read by [success]; a refusal that names a field of the task is told apart from any other failure. */
private fun <T> ApiResponse.written(
    success: ApiResponse.() -> RepositoryResult<T>,
): RepositoryResult<SempTaskWrite<T>> {
    val field = (this as? ApiResponse.Failure)
        ?.takeIf { it.errorCode() == VALIDATION_CODE }
        ?.detailsText("field")
        ?.let(FIELDS::get)
    return if (field == null) {
        success().map { SempTaskWrite.Done(it) }
    } else {
        RepositoryResult.Content(SempTaskWrite.Refused(field))
    }
}

private fun SempTaskRule.toJson(): JsonObject = buildJsonObject {
    when (val rule = this@toJson) {
        is SempTaskRule.DailyTime -> {
            put("kind", "dailyTime")
            put("at", rule.at)
        }
        is SempTaskRule.Weekly -> {
            put("kind", "weekly")
            put("days", JsonArray(rule.weekdays.sorted().map { JsonPrimitive(WEEKDAYS[it - 1]) }))
            put("at", rule.at)
        }
        is SempTaskRule.EveryDays -> {
            put("kind", "everyNDays")
            put("n", rule.days)
            put("at", rule.at)
        }
        is SempTaskRule.Interval -> {
            put("kind", "interval")
            put("minutes", rule.minutes)
        }
    }
}

/** The rule this document stands for, or `null` for a kind the app does not edit or a shape it does not know. */
private fun JsonObject.toRule(): SempTaskRule? {
    val at = text("at")
    return when (text("kind")) {
        "dailyTime" -> at?.let { SempTaskRule.DailyTime(it) }
        "weekly" -> weekdays()?.let { days -> at?.let { SempTaskRule.Weekly(days, it) } }
        "everyNDays" -> count("n")?.let { days -> at?.let { SempTaskRule.EveryDays(days, it) } }
        "interval" -> count("minutes")?.let { SempTaskRule.Interval(it) }
        else -> null
    }
}

private fun JsonObject.count(key: String): Int? = (get(key) as? JsonPrimitive)?.intOrNull

private fun JsonObject.weekdays(): List<Int>? {
    val names = (get("days") as? JsonArray)?.map { (it as? JsonPrimitive)?.contentOrNull } ?: return null
    return names.map { WEEKDAYS.indexOf(it) + 1 }.takeIf { days -> days.none { it == 0 } }
}

private fun SempTaskDto.toDomain() = SempProjectTask(
    id = id,
    name = name,
    ruleLabel = ruleLabel,
    enabled = enabled,
    threadId = threadId,
    lastAt = lastOccurrence?.at,
    lastFailed = lastOccurrence?.status == "failed",
    lastWaiting = lastOccurrence?.status == "waiting_approval",
    lastErrorSummary = lastOccurrence?.errorSummary,
    task = task,
    rule = rule?.toRule(),
    onEvent = rule?.text("kind") == EVENT_KIND,
)
