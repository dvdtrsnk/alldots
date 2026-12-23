package cz.alldots.app.data

import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.NewTask
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.TaskRepository
import cz.alldots.app.domain.TaskScope
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.map
import cz.alldots.app.domain.then
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The task lists, read from the `tasks` database of the generic item API. */
internal class HttpTaskRepository(
    private val items: ItemsApi,
    private val writes: ItemWrites,
) : TaskRepository {
    override suspend fun tasks(scope: TaskScope, assignee: String?): RepositoryResult<List<WorkItem>> =
        items.databaseId(WorkKeys.TASKS).then { database ->
            val query = ItemQuery(filter = TaskFilters.forScope(scope, assignee), relations = WorkKeys.listRelations)
            items.queryAll(database, query).map { found -> found.map { it.toWorkItem(ItemKind.TASK) } }
        }

    override suspend fun todayOfMember(userId: String): RepositoryResult<List<WorkItem>> =
        items.databaseId(WorkKeys.TASKS).then { database ->
            val query = ItemQuery(filter = TaskFilters.todayOfMember(userId), relations = WorkKeys.listRelations)
            items.queryAll(database, query).map { found -> found.map { it.toWorkItem(ItemKind.TASK) } }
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
