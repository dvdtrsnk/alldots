package cz.alldots.app.data

import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.NewTask
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.TaskRepository
import cz.alldots.app.domain.TaskScope
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.map
import cz.alldots.app.domain.then
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The query of the task list [scope], the same bytes for every tenant it is asked of. */
internal fun taskListQuery(scope: TaskScope, assignee: String? = null): ItemQuery =
    ItemQuery(filter = TaskFilters.forScope(scope, assignee), relations = WorkKeys.listRelations)

/** The task lists, read from the `tasks` database of the generic item API. */
internal class HttpTaskRepository(
    private val items: ItemsApi,
    private val writes: ItemWrites,
) : TaskRepository {
    override suspend fun tasks(scope: TaskScope, assignee: String?): RepositoryResult<List<WorkItem>> =
        items.databaseId(WorkKeys.TASKS).then { database ->
            items.queryAll(database, taskListQuery(scope, assignee)).map { found ->
                found.map { it.toWorkItem(ItemKind.TASK) }
            }
        }

    override suspend fun create(task: NewTask): RepositoryResult<WorkItem> =
        items.databaseId(WorkKeys.TASKS).then { database ->
            val properties = buildJsonObject {
                put(WorkKeys.NAME, task.title)
                put(WorkKeys.STATUS, "notDone")
                if (task.date != null) put(WorkKeys.DATE, task.date)
                if (task.timeFrom != null) put(WorkKeys.TIME_FROM, task.timeFrom)
                if (task.flagged) put(WorkKeys.FLAGGED, true)
                if (task.description.isNotEmpty()) put(WorkKeys.DESCRIPTION, task.description)
                task.assignees?.let { put(WorkKeys.ASSIGNEES, JsonArray(it.map(::JsonPrimitive))) }
            }
            val relations = buildMap {
                task.projectId?.let { put(WorkKeys.PROJECT, listOf(it)) }
                task.parentId?.let { put(WorkKeys.PARENT, listOf(it)) }
            }
            writes.create(database, properties, relations)
        }.then { created ->
            items.get(created.id, WorkKeys.listRelations).map { it.toWorkItem(ItemKind.TASK) }
        }
}
