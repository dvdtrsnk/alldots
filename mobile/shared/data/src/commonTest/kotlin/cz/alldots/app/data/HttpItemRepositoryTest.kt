package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.RepeatFrequency
import cz.alldots.app.core.RepeatRule
import cz.alldots.app.core.StoredSession
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.WorkItem
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

private const val SERVER = "https://s.example"
private const val TODAY = "2026-12-20"
private const val DATABASES = """{"databases":[{"id":"db-task","name":"Tasks","key":"tasks"}],"nextCursor":null}"""

class HttpItemRepositoryTest {

    private val requests = mutableListOf<HttpRequestData>()
    private val bodies = mutableListOf<String>()

    private fun repository(
        handler: suspend MockRequestHandleScope.(HttpRequestData) -> HttpResponseData,
    ): HttpItemRepository {
        val storage = InMemorySessionStorage().apply { save(StoredSession(SERVER, "tok")) }
        val engine = MockEngine { request ->
            requests += request
            bodies += request.body.toByteArray().decodeToString()
            handler(request)
        }
        val api = AuthenticatedApi(ApiClient(engine), storage) {}
        return HttpItemRepository(ItemsApi(api), ItemWrites(api)) { TODAY }
    }

    private fun MockRequestHandleScope.json(body: String) =
        respond(body, HttpStatusCode.OK, headersOf(HttpHeaders.ContentType, "application/json"))

    private fun task(id: String, status: String, date: String) =
        """{"id":"$id","databaseId":"db-task","version":"3","properties":{"name":"Water","status":"$status",""" +
            """"date":"$date","seriesId":"s1","occurrenceDate":"$date"}}"""

    private fun ruled(id: String, status: String, date: String) =
        task(id, status, date).replace(
            """"occurrenceDate":"$date"}""",
            """"occurrenceDate":"$date","recurrence":{"preset":"daily","mode":"fixed","rule":{"kind":"days"}}}""",
        )

    private fun reads(rows: String): suspend MockRequestHandleScope.(HttpRequestData) -> HttpResponseData = { request ->
        when (request.url.encodedPath) {
            "/api/databases" -> json(DATABASES)
            "/api/databases/db-task/query" -> json("""{"items":[$rows],"nextCursor":null}""")
            "/api/items/open1" -> json(task("open1", "notDone", "2026-12-12"))
            "/api/items/late1" -> json(task("late1", "done", "2026-12-19"))
            "/api/items/cur1" -> json(ruled("cur1", "notDone", "2026-12-13"))
            else -> respond("", HttpStatusCode.NotFound)
        }
    }

    @Test fun `an unstored task occurrence reads as the open occurrence of its series moved to its day`() = runTest {
        val rows = task("done1", "done", "2026-12-05") + "," + task("open1", "notDone", "2026-12-12")
        val result = repository(reads(rows)).load(ItemKind.TASK, "s1@2026-12-26")

        val item = assertIs<RepositoryResult.Content<*>>(result).value as cz.alldots.app.domain.WorkItem
        assertEquals("s1@2026-12-26", item.id)
        assertEquals("2026-12-26", item.schedule.date)
        assertEquals("Water", item.title)
        assertEquals("/api/items/open1", requests.last().url.encodedPath)
        val filter = Json.parseToJsonElement(bodies[1]).jsonObject["filter"]!!.jsonObject
        assertEquals("seriesId", filter["property"]?.jsonPrimitive?.content)
        assertEquals("s1", filter["value"]?.jsonPrimitive?.content)
        val sort = Json.parseToJsonElement(bodies[1]).jsonObject["sort"]!!.jsonArray.single().jsonObject
        assertEquals("date", sort["property"]?.jsonPrimitive?.content)
        assertEquals("desc", sort["direction"]?.jsonPrimitive?.content)
    }

    @Test fun `it reads as the earliest open occurrence that carries the series rule`() = runTest {
        // A later open occurrence stored in the calendar, and one stored without the rule, are not the current one.
        val rows = listOf(
            ruled("later1", "notDone", "2026-12-21"),
            task("bare1", "notDone", "2026-12-09"),
            ruled("cur1", "notDone", "2026-12-13"),
        ).joinToString(",")
        val result = repository(reads(rows)).load(ItemKind.TASK, "s1@2026-12-26")

        assertIs<RepositoryResult.Content<*>>(result)
        assertEquals("/api/items/cur1", requests.last().url.encodedPath)
    }

    @Test fun `without an open occurrence it reads as the latest one reopened`() = runTest {
        val rows = task("done1", "done", "2026-12-05") + "," + task("late1", "done", "2026-12-19")
        val result = repository(reads(rows)).load(ItemKind.TASK, "s1@2026-12-26")

        val item = assertIs<RepositoryResult.Content<*>>(result).value as cz.alldots.app.domain.WorkItem
        assertEquals("/api/items/late1", requests.last().url.encodedPath)
        assertEquals(TaskStatus.NOT_DONE, item.status)
    }

    @Test fun `an unstored task occurrence before today reads as missed from today on as open`() = runTest {
        val rows = task("done1", "done", "2026-12-05") + "," + task("late1", "done", "2026-12-19")
        val statuses = listOf("2026-12-19", TODAY, "2026-12-21").map { day ->
            val result = repository(reads(rows)).load(ItemKind.TASK, "s1@$day")
            (assertIs<RepositoryResult.Content<*>>(result).value as WorkItem).status
        }

        assertEquals(listOf(TaskStatus.MISSED, TaskStatus.NOT_DONE, TaskStatus.NOT_DONE), statuses)
    }

    @Test fun `a task series with no stored occurrence is not found`() = runTest {
        val result = repository(reads("")).load(ItemKind.TASK, "s1@2026-12-26")

        assertEquals(FailureKind.NOT_FOUND, assertIs<RepositoryResult.Failure>(result).kind)
    }

    @Test fun `an event occurrence still reads its series item`() = runTest {
        val repo = repository { json(task("ev1", "notDone", "2026-12-12").replace("db-task", "db-ev")) }
        repo.load(ItemKind.EVENT, "ev1@2026-12-26")

        assertEquals("/api/items/ev1", requests.single().url.encodedPath)
    }

    @Test fun `an event expands the relations an event has and not the parent of a task`() = runTest {
        val repo = repository { json(task("ev1", "notDone", "2026-12-12").replace("db-task", "db-ev")) }
        repo.load(ItemKind.EVENT, "ev1")

        val expanded = requests.first().url.parameters.names().filter { it.startsWith("relations.") }.toSet()
        assertEquals(
            setOf(
                "relations.project",
                "relations.people",
                "relations.files",
                "relations.company",
                "relations.calendar",
            ),
            expanded,
        )
        assertEquals("kind,readOnly", requests.first().url.parameters["relations.calendar"])
    }

    @Test fun `an event is on a writable account calendar only when its calendar is an account's that takes changes`() =
        runTest {
            val cases = listOf(
                """{"kind":"account","readOnly":false}""" to true,
                """{"kind":"account"}""" to true,
                """{"kind":"account","readOnly":true}""" to false,
                """{"kind":"own"}""" to false,
                """{"kind":"subscription","readOnly":true}""" to false,
            )
            for ((properties, writable) in cases) {
                val body = """{"id":"ev1","databaseId":"db-ev","version":"3","properties":{"name":"Meet"},""" +
                    """"relations":{"calendar":[{"id":"c1","title":"Work","properties":$properties}]}}"""
                val repo = repository { json(body) }
                val item = assertIs<RepositoryResult.Content<WorkItem>>(repo.load(ItemKind.EVENT, "ev1")).value

                assertEquals(writable, item.onWritableAccountCalendar, properties)
            }
        }

    @Test fun `an event without a calendar relation is not on one`() = runTest {
        val repo = repository { json(task("ev1", "notDone", "2026-12-12").replace("db-task", "db-ev")) }

        val item = assertIs<RepositoryResult.Content<WorkItem>>(repo.load(ItemKind.EVENT, "ev1")).value

        assertEquals(false, item.onWritableAccountCalendar)
    }

    @Test fun `an event the provider cancelled reads as cancelled and anything else does not`() = runTest {
        val cases = listOf(
            Triple(ItemKind.EVENT, """"cancelled":true""", true),
            Triple(ItemKind.EVENT, """"cancelled":false""", false),
            Triple(ItemKind.EVENT, """"other":1""", false),
            Triple(ItemKind.TASK, """"cancelled":true""", false),
        )
        for ((kind, property, cancelled) in cases) {
            val body = """{"id":"ev1","databaseId":"db-ev","version":"3","properties":{"name":"Meet",$property}}"""
            val item = assertIs<RepositoryResult.Content<WorkItem>>(repository { json(body) }.load(kind, "ev1")).value

            assertEquals(cancelled, item.cancelled, "$kind $property")
        }
    }

    private suspend fun changed(change: ItemChange): Pair<HttpRequestData, String> {
        val repo = repository { request ->
            if (request.url.encodedPath.startsWith("/api/tasks/")) {
                json("{}")
            } else {
                json(ruled("cur1", "notDone", "2026-12-13"))
            }
        }
        val item = assertIs<RepositoryResult.Content<WorkItem>>(repo.load(ItemKind.TASK, "cur1")).value
        assertIs<RepositoryResult.Content<WorkItem>>(repo.update(item, change))
        val index = requests.indexOfFirst { it.url.encodedPath.startsWith("/api/tasks/") }
        return requests[index] to bodies[index]
    }

    @Test fun `skipping an occurrence posts the skip of its task with no body`() = runTest {
        val (request, body) = changed(ItemChange.SkipOccurrence)

        assertEquals(HttpMethod.Post, request.method)
        assertEquals("/api/tasks/cur1/recurrence/skip", request.url.encodedPath)
        assertEquals("", body)
    }

    @Test fun `a custom repeat puts the rule of its own as the task's recurrence`() = runTest {
        val rule = RepeatRule(RepeatFrequency.WEEKLY, interval = 2, weekdays = listOf(5, 1), count = 6)
        val (request, body) = changed(ItemChange.Repeat(TaskRepeat.CUSTOM, rule))

        assertEquals(HttpMethod.Put, request.method)
        assertEquals("/api/tasks/cur1/recurrence", request.url.encodedPath)
        assertEquals(
            Json.parseToJsonElement(
                """{"mode":"fixed","rule":{"kind":"weekdays","days":["mon","fri"],"interval":2,"count":6}}""",
            ),
            Json.parseToJsonElement(body),
        )
    }
}
