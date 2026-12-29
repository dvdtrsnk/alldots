package cz.alldots.app.data

import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.NewTask
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.TaskList
import cz.alldots.app.domain.TaskLists
import cz.alldots.app.domain.TaskRepository
import cz.alldots.app.domain.TaskScope
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.map
import cz.alldots.app.domain.spaceId
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope

/**
 * The tasks of the person's own tenant and of every shared project, over the tenant reads of [shared]. A new task is
 * created in the tenant it names, through [personal] or the repository [ofSpace] gives. The tasks of one space, the
 * rest of [TaskRepository], are those of the person's own tenant.
 */
class MergedTaskRepository(
    private val personal: TaskRepository,
    private val shared: SharedContent,
    private val ofSpace: (String) -> TaskRepository,
) : TaskRepository by personal, TaskLists {
    override suspend fun list(scope: TaskScope): RepositoryResult<TaskList> {
        val asked = shared.tenants.asking()
        return shared.sharedProjects.sharedProjects().then { projects -> listOver(scope, projects, asked) }
    }

    private suspend fun listOver(
        scope: TaskScope,
        projects: List<SharedProject>,
        asked: StoredSession?,
    ): RepositoryResult<TaskList> {
        val spaces = projects.map { Tenant.Space(it.space.id) }.distinct()
        val read = readAll(taskListQuery(scope), listOf<Tenant>(Tenant.Personal) + spaces)
        return read.getValue(Tenant.Personal).map { own ->
            val theirs = spaces.flatMap { tenant -> read.tasksOf(tenant) }.distinctBy { it.id }
            theirs.groupBy { it.tenant }.forEach { (tenant, tasks) ->
                shared.tenants.learn(tasks.map { it.id }, tenant, asked)
            }
            val held = theirs.mapTo(mutableSetOf()) { it.id }
            val mine = own.map { it.toWorkItem(ItemKind.TASK) }.filterNot { it.id in held }
            shared.tenants.learn(mine.map { it.id }, Tenant.Personal, asked)
            TaskList(mine + theirs, unavailable(projects, read))
        }
    }

    override suspend fun create(task: NewTask): RepositoryResult<WorkItem> {
        val repository = task.tenant.spaceId?.let(ofSpace) ?: personal
        val asked = shared.tenants.asking()
        return repository.create(task).map { created ->
            // The repository of a space does not name it, and one made in a space the person did not choose does.
            val tenant = created.tenant.takeIf { it != Tenant.Personal } ?: task.tenant
            shared.tenants.learn(listOf(created.id), tenant, asked)
            created.copy(tenant = tenant)
        }
    }

    private fun Map<Tenant, RepositoryResult<List<ItemDto>>>.tasksOf(tenant: Tenant): List<WorkItem> {
        val found = (get(tenant) as? RepositoryResult.Content)?.value.orEmpty()
        return found.map { it.toWorkItem(ItemKind.TASK).copy(tenant = tenant) }
    }

    private fun unavailable(
        projects: List<SharedProject>,
        read: Map<Tenant, RepositoryResult<List<ItemDto>>>,
    ): List<String> = projects.filter { read[Tenant.Space(it.space.id)] is RepositoryResult.Failure }.map { it.name }

    /** Every page of [query] of each tenant of [from], up to as many tasks as one tenant's list holds. */
    private suspend fun readAll(
        query: ItemQuery,
        from: List<Tenant>,
    ): Map<Tenant, RepositoryResult<List<ItemDto>>> {
        val ids = coroutineScope {
            from.map { tenant -> async { tenant to shared.reads.databaseId(tenant, WorkKeys.TASKS) } }.awaitAll()
        }
        val results = mutableMapOf<Tenant, RepositoryResult<List<ItemDto>>>()
        val found = mutableMapOf<Tenant, MutableList<ItemDto>>()
        var pending = ids.mapNotNull { (tenant, id) ->
            when (id) {
                is RepositoryResult.Content -> TaskPage(tenant, id.value, cursor = null)
                is RepositoryResult.Failure -> {
                    results[tenant] = id
                    null
                }
            }
        }
        while (pending.isNotEmpty()) {
            val answers = shared.reads.send(pending.map { it.request(query) })
            pending = pending.zip(answers).mapNotNull { (page, answer) ->
                when (val decoded = answer.decode<ItemPageDto>()) {
                    is RepositoryResult.Failure -> {
                        results[page.tenant] = decoded
                        null
                    }
                    is RepositoryResult.Content -> {
                        val items = found.getOrPut(page.tenant, ::mutableListOf)
                        items += decoded.value.items
                        val next = decoded.value.nextCursor?.takeIf { items.size < ItemsApi.MAX_ITEMS }
                        if (next == null) {
                            results[page.tenant] = RepositoryResult.Content(items.take(ItemsApi.MAX_ITEMS))
                        }
                        next?.let { page.copy(cursor = it) }
                    }
                }
            }
        }
        return results
    }

    private data class TaskPage(val tenant: Tenant, val databaseId: String, val cursor: String?) {
        fun request(query: ItemQuery) = TenantRequest(
            tenant,
            HttpMethod.Post,
            "/api/databases/$databaseId/query",
            body = query.copy(cursor = cursor, limit = ItemsApi.PAGE_SIZE).toJson(),
        )
    }
}
