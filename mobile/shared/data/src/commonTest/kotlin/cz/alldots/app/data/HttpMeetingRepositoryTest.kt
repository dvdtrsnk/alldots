package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.MeetingTaskStatus
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.MeetingSuggestion
import cz.alldots.app.domain.MeetingTask
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.WorkItem
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull

private const val MEETING_TASKS_DB = "db-tasks"

private const val CREATED = """{"id":"new","databaseId":"db-tasks","properties":{},"version":"1"}"""

private const val MEETING_TASKS = """{"eventId":"e1","tasks":[
 {"taskId":"t1","title":"Open","state":{"kind":"open"}},
 {"taskId":"t2","title":"Late","state":{"kind":"missed"}},
 {"taskId":"t3","title":"Done","state":{"kind":"done"}},
 {"taskId":"t4","title":"Other day","state":{"kind":"doneElsewhere","completedOn":"2026-10-14"}},
 {"taskId":"t5","title":"Other event","state":{"kind":"doneElsewhere","eventName":"Standup"}},
 {"taskId":"t6","title":"Moved","state":{"kind":"moved","lastEventName":"Review"}},
 {"taskId":"t7","title":"Strange","state":{"kind":"future"}}],
 "counts":{"open":2,"total":7}}"""

private fun aTask(version: String = "v1") = WorkItem(ItemKind.TASK, "t1", version, "Task", Schedule(null, null, null))

private class RecordingItems(private val loaded: RepositoryResult<WorkItem>) : ItemRepository {
    val log = mutableListOf<String>()

    override suspend fun load(kind: ItemKind, id: String): RepositoryResult<WorkItem> {
        log += "load:$kind:$id"
        return loaded
    }

    override suspend fun update(item: WorkItem, change: ItemChange, over: ItemChange?): RepositoryResult<WorkItem> {
        log += "update:${item.version}:$change"
        return RepositoryResult.Content(item)
    }

    override suspend fun delete(kind: ItemKind, id: String): RepositoryResult<Unit> = error("not used")
}

class HttpMeetingRepositoryTest {
    private fun recorder(items: String = "") = Recorder { request ->
        when (request.url.encodedPath) {
            "/api/events/pages/s1@2026-10-14" -> json("""{"eventId":"o1"}""", HttpStatusCode.Created)
            "/api/events/pages/gone" -> json("""{"error":{"code":"not_found"}}""", HttpStatusCode.NotFound)
            "/api/events/e1/tasks" -> json(MEETING_TASKS)
            "/api/events/e1/transcript-action-items" -> json(items.ifEmpty { "[]" })
            "/api/databases" -> json("""{"databases":[{"id":"$MEETING_TASKS_DB","key":"tasks","name":"Tasks"}]}""")
            "/api/databases/$MEETING_TASKS_DB/items" -> json(CREATED, HttpStatusCode.Created)
            "/api/tasks/new/host-events/e1" -> json("""{"taskId":"new","hostEvents":[]}""")
            else -> json("{}", HttpStatusCode.NotFound)
        }
    }

    private fun repository(
        recorder: Recorder,
        items: ItemRepository = RecordingItems(RepositoryResult.Content(aTask())),
    ) =
        HttpMeetingRepository(recorder.api, ItemsApi(recorder.api), ItemWrites(recorder.api), items)

    @Test
    fun `the page of a calendar event is the event the server names for it`() = runTest {
        val recorder = recorder()

        val page = repository(recorder).page("s1@2026-10-14")

        assertEquals(RepositoryResult.Content("o1"), page)
        assertEquals(HttpMethod.Post, recorder.requests.single().method)
    }

    @Test
    fun `an event without a page is not found`() = runTest {
        assertEquals(RepositoryResult.Failure(FailureKind.NOT_FOUND), repository(recorder()).page("gone"))
    }

    @Test
    fun `the tasks of an event carry how each stands in it`() = runTest {
        val tasks = assertIs<RepositoryResult.Content<List<MeetingTask>>>(repository(recorder()).tasks("e1")).value

        assertEquals(
            listOf(
                MeetingTaskStatus.OPEN,
                MeetingTaskStatus.MISSED,
                MeetingTaskStatus.DONE,
                MeetingTaskStatus.DONE_ELSEWHERE,
                MeetingTaskStatus.DONE_ELSEWHERE,
                MeetingTaskStatus.MOVED,
                MeetingTaskStatus.OPEN,
            ),
            tasks.map { it.status },
        )
        assertEquals(listOf(null, null, null, "2026-10-14", "Standup", "Review", null), tasks.map { it.detail })
        assertEquals("Late", tasks[1].title)
    }

    @Test
    fun `the suggestions are the open action items of the event's transcripts`() = runTest {
        val recorder = recorder(
            """[{"transcriptId":"tr1","actionItemId":0,"text":"Send","ownerSpeaker":"S1","ownerLabel":"David",
                "due":"2026-10-23","startsAt":12.0,"state":"open"},
               {"transcriptId":"tr1","actionItemId":2,"text":"Wire","ownerSpeaker":null,"ownerLabel":null,
                "due":null,"startsAt":null,"state":"open"}]""",
        )

        val found = assertIs<RepositoryResult.Content<List<MeetingSuggestion>>>(
            repository(recorder).suggestions("e1"),
        ).value

        assertEquals(
            listOf(
                MeetingSuggestion("tr1", 0, "Send", "David", "2026-10-23"),
                MeetingSuggestion("tr1", 2, "Wire", null, null),
            ),
            found,
        )
        assertEquals("/api/events/e1/transcript-action-items", recorder.requests.single().url.encodedPath)
    }

    @Test
    fun `an event that is gone is not found and an answer that is not a list is invalid`() = runTest {
        val gone = repository(Recorder { json("{}", HttpStatusCode.NotFound) })
        val broken = repository(Recorder { json("""{"tasks":"x"}""") })

        assertEquals(RepositoryResult.Failure(FailureKind.NOT_FOUND), gone.tasks("e1"))
        assertEquals(RepositoryResult.Failure(FailureKind.NOT_FOUND), gone.suggestions("e1"))
        assertEquals(RepositoryResult.Failure(FailureKind.INVALID_DATA), broken.tasks("e1"))
    }

    @Test
    fun `a new task is made in the tasks database and hosted by the event`() = runTest {
        val recorder = recorder()

        val result = repository(recorder).addTask("e1", "Book room")

        assertEquals(RepositoryResult.Content(Unit), result)
        val create = recorder.requests[recorder.requests.lastIndex - 1]
        assertEquals(HttpMethod.Post, create.method)
        assertEquals("/api/databases/$MEETING_TASKS_DB/items", create.url.encodedPath)
        val body = recorder.bodyJson(recorder.requests.lastIndex - 1)
        assertEquals("Book room", body["properties"]?.jsonObject?.get("name")?.jsonPrimitive?.content)
        assertEquals("notDone", body["properties"]?.jsonObject?.get("status")?.jsonPrimitive?.content)
        assertNull(body["relations"], "the relation is the Tasks module's own to write")
        val host = recorder.requests.last()
        assertEquals(HttpMethod.Put, host.method)
        assertEquals("/api/tasks/new/host-events/e1", host.url.encodedPath)
    }

    /** The calls after the task was made, when the server answers the hosting with [answer] and lists [hosted], or no list. */
    private suspend fun afterHosting(
        answer: HttpStatusCode,
        hosted: String?,
    ): Pair<RepositoryResult<Unit>, List<String>> {
        val failing = Recorder { request ->
            when (request.url.encodedPath) {
                "/api/databases" -> json("""{"databases":[{"id":"$MEETING_TASKS_DB","key":"tasks","name":"Tasks"}]}""")
                "/api/databases/$MEETING_TASKS_DB/items" -> json(CREATED, HttpStatusCode.Created)
                "/api/tasks/new/host-events/e1" -> json("{}", answer)
                "/api/events/e1/tasks" ->
                    if (hosted == null) json("{}", HttpStatusCode.BadGateway) else json("""{"tasks":[$hosted]}""")
                else -> json("{}")
            }
        }
        val result = repository(failing).addTask("e1", "Book room")
        return result to failing.requests.drop(3).map { "${it.method.value} ${it.url.encodedPath}" }
    }

    @Test
    fun `a task the event refuses is deleted again`() = runTest {
        val refusals = mapOf(
            HttpStatusCode.NotFound to FailureKind.NOT_FOUND,
            HttpStatusCode.UnprocessableEntity to FailureKind.REJECTED,
        )
        for ((status, kind) in refusals) {
            assertEquals(
                RepositoryResult.Failure(kind) to listOf("DELETE /api/items/new"),
                afterHosting(status, hosted = ""),
            )
        }
    }

    @Test
    fun `a hosting without a clear answer asks the event and deletes a task it does not tell of`() = runTest {
        val asked = listOf("GET /api/events/e1/tasks")
        assertEquals(
            RepositoryResult.Failure(FailureKind.UNAVAILABLE) to asked + "DELETE /api/items/new",
            afterHosting(HttpStatusCode.BadGateway, hosted = ""),
        )
        assertEquals(
            RepositoryResult.Failure(FailureKind.UNAVAILABLE) to asked,
            afterHosting(HttpStatusCode.BadGateway, hosted = null),
        )
        assertEquals(
            RepositoryResult.Content(Unit) to asked,
            afterHosting(HttpStatusCode.BadGateway, """{"taskId":"new","state":{"kind":"open"}}"""),
        )
    }

    @Test
    fun `a task that was made is put into the event also when the caller is gone`() = runTest {
        val made = CompletableDeferred<Unit>()
        val hosting = CompletableDeferred<Unit>()
        val server = Recorder { request ->
            when (request.url.encodedPath) {
                "/api/databases" -> json("""{"databases":[{"id":"$MEETING_TASKS_DB","key":"tasks","name":"Tasks"}]}""")
                "/api/databases/$MEETING_TASKS_DB/items" -> json(CREATED, HttpStatusCode.Created)
                "/api/tasks/new/host-events/e1" -> {
                    made.complete(Unit)
                    hosting.await()
                    json("{}", HttpStatusCode.NotFound)
                }
                else -> json("{}")
            }
        }
        var answered = false
        val adding = launch {
            repository(server).addTask("e1", "Book room")
            answered = true
        }
        made.await()
        adding.cancel()
        hosting.complete(Unit)
        adding.join()

        assertEquals("/api/items/new", server.requests.last().url.encodedPath)
        assertEquals(false, answered)
    }

    @Test
    fun `a task cannot be made when the server has no tasks database`() = runTest {
        val noTasks = Recorder { request ->
            if (request.url.encodedPath == "/api/databases") json("""{"databases":[]}""") else json("{}")
        }

        assertEquals(RepositoryResult.Failure(FailureKind.NOT_FOUND), repository(noTasks).addTask("e1", "x"))
        assertEquals(1, noTasks.requests.size)
    }

    @Test
    fun `finishing a task loads it and writes the change that names its version`() = runTest {
        val items = RecordingItems(RepositoryResult.Content(aTask("v7")))

        assertEquals(RepositoryResult.Content(Unit), repository(recorder(), items).setDone("t1", done = true))
        assertEquals(RepositoryResult.Content(Unit), repository(recorder(), items).setDone("t1", done = false))

        assertEquals(
            listOf(
                "load:TASK:t1",
                "update:v7:${ItemChange.Done(true)}",
                "load:TASK:t1",
                "update:v7:${ItemChange.Done(false)}",
            ),
            items.log,
        )
    }

    @Test
    fun `a task that cannot be loaded is not written`() = runTest {
        val items = RecordingItems(RepositoryResult.Failure(FailureKind.NOT_FOUND))

        assertEquals(RepositoryResult.Failure(FailureKind.NOT_FOUND), repository(recorder(), items).setDone("t1", true))
        assertEquals(listOf("load:TASK:t1"), items.log)
    }

    @Test
    fun `the page of a space's event is made and read and its task is made in the space`() = runTest {
        val space = "/api/spaces/$SPACE_A"
        val recorder = Recorder { request ->
            when (request.url.encodedPath.removePrefix(space)) {
                "/api/events/pages/s1@2026-10-14" -> json("""{"eventId":"o1"}""", HttpStatusCode.Created)
                "/api/events/o1/tasks" -> json(MEETING_TASKS)
                "/api/events/o1/transcript-action-items" -> json("[]")
                "/api/databases" -> json("""{"databases":[{"id":"$MEETING_TASKS_DB","key":"tasks","name":"Tasks"}]}""")
                "/api/databases/$MEETING_TASKS_DB/items" -> json(CREATED, HttpStatusCode.Created)
                "/api/tasks/new/host-events/o1" -> json("{}")
                else -> json("{}", HttpStatusCode.NotFound)
            }
        }
        val api = recorder.api.inSpace(SPACE_A)
        val meetings = HttpMeetingRepository(
            api, ItemsApi(api), ItemWrites(api), RecordingItems(RepositoryResult.Content(aTask())),
        )

        assertEquals(RepositoryResult.Content("o1"), meetings.page("s1@2026-10-14"))
        assertIs<RepositoryResult.Content<List<MeetingTask>>>(meetings.tasks("o1"))
        assertEquals(RepositoryResult.Content(emptyList()), meetings.suggestions("o1"))
        assertEquals(RepositoryResult.Content(Unit), meetings.addTask("o1", "Book room"))

        assertEquals(
            listOf(
                HttpMethod.Post to "$space/api/events/pages/s1@2026-10-14",
                HttpMethod.Get to "$space/api/events/o1/tasks",
                HttpMethod.Get to "$space/api/events/o1/transcript-action-items",
                HttpMethod.Get to "$space/api/databases",
                HttpMethod.Post to "$space/api/databases/$MEETING_TASKS_DB/items",
                HttpMethod.Put to "$space/api/tasks/new/host-events/o1",
            ),
            recorder.requests.map { it.method to it.url.encodedPath },
        )
    }
}
