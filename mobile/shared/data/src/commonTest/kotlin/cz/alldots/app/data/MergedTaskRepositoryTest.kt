package cz.alldots.app.data

import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.NewTask
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.TaskList
import cz.alldots.app.domain.TaskRepository
import cz.alldots.app.domain.TaskScope
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

private fun taskJson(id: String, name: String) =
    """{"id":"$id","databaseId":"d","version":"1","properties":{"name":"$name"}}"""

private fun taskPage(vararg items: String, next: String? = null) =
    """{"items":[${items.joinToString(",")}],"nextCursor":${next?.let { "\"$it\"" }}}"""

private class CreatingTasks(private val created: String) : TaskRepository {
    val titles = mutableListOf<String>()

    override suspend fun tasks(scope: TaskScope) = error("not used")

    override suspend fun create(task: NewTask): RepositoryResult<WorkItem> {
        titles += task.title
        val item = WorkItem(ItemKind.TASK, created, "1", task.title, Schedule(null, null, null), tenant = task.tenant)
        return RepositoryResult.Content(item)
    }
}

class MergedTaskRepositoryTest {
    private var spaces = listOf(spaceJson(SPACE_A, "Alfa"), spaceJson(SPACE_B, "Beta"))
    private var failing = setOf<String?>()
    private val pages = mutableMapOf<String?, List<String>>()

    private val recorder: Recorder = sharedProjectsRecorder({ spaces }) { space, path, request ->
        val database = "db-${space ?: "own"}"
        when {
            space in failing -> failure()
            path == "/api/databases" -> json("""{"databases":[{"id":"$database","key":"tasks"}]}""")
            path == "/api/databases/$database/query" -> {
                val asked = recorder.requests.count { it.url.encodedPath == request.url.encodedPath }
                json(pages[space]?.getOrNull(asked - 1) ?: taskPage())
            }
            else -> failure()
        }
    }

    private val own = CreatingTasks("new-own")
    private val theirs = mutableMapOf<String, CreatingTasks>()
    private val shared by lazy { recorder.sharedContent() }

    private fun repository(content: SharedContent = shared) = MergedTaskRepository(own, content) { space ->
        theirs.getOrPut(space) { CreatingTasks("new-$space") }
    }

    private suspend fun list(content: SharedContent = shared): TaskList =
        assertIs<RepositoryResult.Content<TaskList>>(repository(content).list(TaskScope.TODAY)).value

    private fun queries() =
        recorder.requests.indices.filter { recorder.requests[it].url.encodedPath.endsWith("/query") }

    @Test fun `a task made in the space of a project the device did not know is returned from there`() = runTest {
        val task = "50000000-0000-4000-8000-000000000001"
        lateinit var server: Recorder
        server = sharedProjectsRecorder({ spaces }) { space, path, request ->
            val database = "db-${space ?: "own"}"
            val item = """{"id":"$task","databaseId":"$database","version":"1","properties":{"name":"Paint"}}"""
            when {
                path == "/api/databases" -> json("""{"databases":[{"id":"$database","key":"tasks"}]}""")
                path == "/api/schema" -> json("""{"databases":[{"databaseId":"$database","key":"tasks"}]}""")
                request.method == HttpMethod.Post -> respond(
                    item,
                    HttpStatusCode.Created,
                    headersOf(
                        HttpHeaders.ContentType to listOf("application/json"),
                        MOVED_HEADER to listOf(SPACE_A),
                    ),
                )
                space == SPACE_A -> json(item)
                else -> json(
                    """{"error":{"code":"item_moved","details":{"itemId":"$task","spaceId":"$SPACE_A"}}}""",
                    HttpStatusCode.Gone,
                )
            }
        }
        val personal = HttpTaskRepository(ItemsApi(server.api), ItemWrites(server.api))
        val repository = MergedTaskRepository(personal, server.sharedContent()) { error("not used") }

        val created = repository.create(NewTask("Paint", date = null, projectId = "p1", tenant = Tenant.Personal))

        assertEquals(Tenant.Space(SPACE_A), assertIs<RepositoryResult.Content<WorkItem>>(created).value.tenant)
        assertEquals(1, server.requests.count { it.method == HttpMethod.Post })
    }

    @Test fun `every tenant is asked with the body the warm-up sends`() = runTest {
        list()
        val merged = queries().map { recorder.bodyJson(it) }
        val before = queries().size

        HttpTaskRepository(ItemsApi(recorder.api), ItemWrites(recorder.api)).tasks(TaskScope.TODAY)

        assertEquals(3, merged.size)
        assertEquals(List(3) { recorder.bodyJson(queries()[before]) }, merged)
    }

    @Test fun `the pages of every tenant are followed and each task has its tenant`() = runTest {
        pages[null] = listOf(taskPage(taskJson("p1", "one"), next = "c"), taskPage(taskJson("p2", "two")))
        pages[SPACE_A] = listOf(taskPage(taskJson("a1", "three"), next = "c"), taskPage(taskJson("a2", "four")))

        val tasks = list().tasks

        assertEquals(
            listOf(
                "p1" to Tenant.Personal,
                "p2" to Tenant.Personal,
                "a1" to Tenant.Space(SPACE_A),
                "a2" to Tenant.Space(SPACE_A),
            ),
            tasks.map { it.id to it.tenant },
        )
        assertEquals(
            listOf<Tenant?>(Tenant.Personal, Tenant.Space(SPACE_A)),
            listOf("p2", "a2").map { shared.tenants.of(it) },
        )
    }

    @Test fun `an id in two tenants counts once as the shared one has it`() = runTest {
        pages[null] = listOf(taskPage(taskJson("moved", "stale")))
        pages[SPACE_B] = listOf(taskPage(taskJson("moved", "current")))

        val task = list().tasks.single()

        assertEquals("current" to Tenant.Space(SPACE_B), task.title to task.tenant)
        assertEquals(Tenant.Space(SPACE_B), shared.tenants.of("moved"))
    }

    @Test fun `an id two shared projects answer counts once and keeps the tenant of the row`() = runTest {
        pages[SPACE_A] = listOf(taskPage(taskJson("moved", "kept")))
        pages[SPACE_B] = listOf(taskPage(taskJson("moved", "other")))

        val task = list().tasks.single()

        assertEquals("kept" to Tenant.Space(SPACE_A), task.title to task.tenant)
        assertEquals(Tenant.Space(SPACE_A), shared.tenants.of("moved"))
    }

    @Test fun `a shared project that fails is named and empties nothing else`() = runTest {
        pages[null] = listOf(taskPage(taskJson("p1", "one")))
        pages[SPACE_B] = listOf(taskPage(taskJson("b1", "two")))
        failing = setOf(SPACE_A)

        val answer = list()

        assertEquals(listOf("p1", "b1"), answer.tasks.map { it.id })
        assertEquals(listOf("Alfa"), answer.unavailableProjects)
    }

    @Test fun `a failed personal tenant fails the list`() = runTest {
        failing = setOf(null)

        assertIs<RepositoryResult.Failure>(repository().list(TaskScope.ALL))
    }

    @Test fun `a task is created in the tenant it names`() = runTest {
        val repository = repository()
        val cases = listOf(
            Tenant.Personal to "new-own",
            Tenant.Space(SPACE_A) to "new-$SPACE_A",
            Tenant.Space(SPACE_B) to "new-$SPACE_B",
        )

        cases.forEach { (tenant, id) ->
            val created = repository.create(NewTask(id, date = null, projectId = null, tenant = tenant))

            val item = assertIs<RepositoryResult.Content<WorkItem>>(created).value
            assertEquals(id to tenant, item.id to item.tenant)
            assertEquals(tenant, shared.tenants.of(id))
        }
        assertEquals(listOf("new-own"), own.titles)
        assertEquals(listOf("new-$SPACE_A"), theirs.getValue(SPACE_A).titles)
    }

    @Test fun `an unread list of shared projects fails the answer`() = runTest {
        spaces = listOf("unreadable")

        assertIs<RepositoryResult.Failure>(repository().list(TaskScope.TODAY))
    }
}
