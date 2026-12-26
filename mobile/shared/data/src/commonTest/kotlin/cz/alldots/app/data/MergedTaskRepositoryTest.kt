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
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

private fun taskJson(id: String, name: String) =
    """{"id":"$id","databaseId":"d","version":"1","properties":{"name":"$name"}}"""

private fun taskPage(vararg items: String, next: String? = null) =
    """{"items":[${items.joinToString(",")}],"nextCursor":${next?.let { "\"$it\"" }}}"""

private class CreatingTasks(private val created: String) : TaskRepository {
    val titles = mutableListOf<String>()

    override suspend fun tasks(scope: TaskScope, assignee: String?) = error("not used")

    override suspend fun create(task: NewTask): RepositoryResult<WorkItem> {
        titles += task.title
        return RepositoryResult.Content(WorkItem(ItemKind.TASK, created, "1", task.title, Schedule(null, null, null)))
    }
}

class MergedTaskRepositoryTest {
    private var spaces = listOf(spaceJson(SPACE_A, "Alfa"), spaceJson(SPACE_B, "Beta"), spaceJson(MANUAL, null))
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

    @Test fun `every tenant is asked with the body the warm-up sends`() = runTest {
        list()
        val merged = queries().map { recorder.bodyJson(it) }
        val before = queries().size

        HttpTaskRepository(ItemsApi(recorder.api), ItemWrites(recorder.api)).tasks(TaskScope.TODAY)

        assertEquals(3, merged.size)
        assertEquals(List(3) { recorder.bodyJson(queries()[before]) }, merged)
        assertTrue(recorder.requests.none { MANUAL in it.url.encodedPath })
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

    @Test fun `without a shared project no request goes to a space`() = runTest {
        spaces = listOf(spaceJson(MANUAL, null))
        val offering = recorder.sharedContent()
        val refusing = recorder.sharedContent(offersSpaces = false)

        list(offering)
        list(refusing)

        assertTrue(recorder.requests.none { it.url.encodedPath.startsWith("/api/spaces/") })
        assertEquals(1, recorder.requests.count { it.url.encodedPath == "/api/spaces" })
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

    private companion object {
        const val MANUAL = "cccccccc-3333-4333-8333-cccccccccccc"
    }

    @Test fun `an unread list of shared projects fails the answer`() = runTest {
        spaces = listOf("unreadable")

        assertIs<RepositoryResult.Failure>(repository().list(TaskScope.TODAY))
    }
}
