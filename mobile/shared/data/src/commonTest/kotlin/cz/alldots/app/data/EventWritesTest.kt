package cz.alldots.app.data

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.WorkItem
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

class EventWritesTest {
    private val bodies = mutableListOf<String>()
    private val paths = mutableListOf<String>()

    private fun work(answer: String): WorkData {
        val engine = MockEngine { request ->
            paths += request.url.encodedPath
            bodies += request.body.toByteArray().decodeToString()
            respond(answer, HttpStatusCode.OK, headersOf(HttpHeaders.ContentType, "application/json"))
        }
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        return WorkData(AuthenticatedApi(ApiClient(engine), storage, onSessionRejected = {}))
    }

    @Test
    fun whatOnlyAnEventHasIsReadWithIt() = runTest {
        val event = """{"id":"e","databaseId":"d","version":"2","properties":{"name":"Zubar","date":"2026-10-15",
            "alertMinutes":15,"travelMinutes":30,"url":"https://zubar.test"},
            "relations":{"calendar":[{"id":"k","title":"Zdraví","color":"#FF2D55"}]}}"""

        val item = assertIs<RepositoryResult.Content<WorkItem>>(work(event).details.load(ItemKind.EVENT, "e")).value

        assertEquals(EntityRef("k", "Zdraví", "#FF2D55"), item.calendar)
        assertEquals(15 to 30, item.alertMinutes to item.travelMinutes)
        assertEquals("https://zubar.test", item.url)
    }

    @Test
    fun whatOnlyAnEventHasIsWrittenToItsPropertiesAndItsCalendar() = runTest {
        val event = """{"id":"e","databaseId":"d","version":"2","properties":{"name":"Zubar","date":"2026-10-15"}}"""
        val data = work(event)
        val item = assertIs<RepositoryResult.Content<WorkItem>>(data.details.load(ItemKind.EVENT, "e")).value
        bodies.clear()

        val changes = listOf(
            ItemChange.Alert(5),
            ItemChange.Alert(null),
            ItemChange.Travel(30),
            ItemChange.Url("https://a.test"),
            ItemChange.Url(""),
            ItemChange.Calendar("k2"),
        )
        changes.forEach { data.details.update(item, it) }

        val written = bodies.filter { it.isNotEmpty() }
        assertEquals(6, written.size)
        assertTrue(""""alertMinutes":5""" in written[0])
        assertTrue(""""alertMinutes":null""" in written[1])
        assertTrue(""""travelMinutes":30""" in written[2])
        assertTrue(""""url":"https://a.test"""" in written[3])
        assertTrue(""""url":null""" in written[4])
        assertEquals("""{"targetItemId":"k2"}""", written[5])
        assertTrue("/api/items/e/relations/calendar" in paths)
    }
}
