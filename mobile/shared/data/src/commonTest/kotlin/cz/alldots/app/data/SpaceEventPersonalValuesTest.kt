package cz.alldots.app.data

import cz.alldots.app.core.EventResponse
import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.WorkItem
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

private const val EVENTS_ID = "db-event"
private const val EVENT = "e1"
private const val WIRE_SPACE = "/api/spaces/$SPACE_A"

private fun property(id: String, key: String, type: String, personal: Boolean) =
    """{"id":"$id","key":"$key","type":"$type","name":"$key","owner":"user","filterable":false,""" +
        """"personal":$personal,"config":{}}"""

private val SCHEMA = """{
  "tenant":{"timezone":"UTC","today":"2026-12-19"},
  "databases":[
    {"databaseId":"$EVENTS_ID","key":"events","name":"Events","properties":[
      ${property("a1", "name", "title", false)},
      ${property("a2", "place", "text", false)},
      ${property("a3", "alertMinutes", "number", true)},
      ${property("a4", "travelMinutes", "number", true)},
      ${property("a5", "response", "select", true)},
      ${property("a6", "privateNote", "longText", true)}
    ]}
  ]
}"""

private const val EVENT_JSON =
    """{"id":"$EVENT","databaseId":"$EVENTS_ID","version":"3","properties":{"name":"Review","date":"2026-12-24",""" +
        """"alertMinutes":15,"travelMinutes":30,"response":"tentative","privateNote":"Bring the model"}}"""

private fun json(vararg pairs: Pair<String, JsonElement>) = JsonObject(mapOf(*pairs))

private data class EventWrite(val method: String, val path: String, val body: JsonObject)

class SpaceEventPersonalValuesTest {
    private fun recorder() = Recorder { request ->
        val path = request.url.encodedPath
        when {
            path.endsWith("/api/schema") -> json(SCHEMA)
            path.contains("/api/items/$EVENT") -> json(EVENT_JSON)
            else -> respond("", HttpStatusCode.NotFound)
        }
    }

    private fun repository(recorder: Recorder, inSpace: Boolean): HttpItemRepository {
        val api = if (inSpace) recorder.api.inSpace(SPACE_A) else recorder.api
        return HttpItemRepository(ItemsApi(api), ItemWrites(api)) { "2026-12-19" }
    }

    private fun event() =
        WorkItem(ItemKind.EVENT, EVENT, "v1", "Review", Schedule("2026-12-24", null, null))

    private fun Recorder.writes(prefix: String): List<EventWrite> = requests.indices
        .filter { requests[it].method != HttpMethod.Get }
        .map { EventWrite(requests[it].method.value, requests[it].url.encodedPath.removePrefix(prefix), bodyJson(it)) }

    private fun personal(vararg values: Pair<String, JsonElement>) =
        EventWrite("PUT", "/api/items/$EVENT/personal", json("values" to json(*values)))

    @Test fun `the member's alert, travel time, answer and private note go only to the personal route of the space`() =
        runTest {
            val cases = listOf(
                ItemChange.Alert(10) to personal("alertMinutes" to JsonPrimitive(10)),
                ItemChange.Alert(null) to personal("alertMinutes" to JsonNull),
                ItemChange.Travel(45) to personal("travelMinutes" to JsonPrimitive(45)),
                ItemChange.Response(EventResponse.DECLINED) to personal("response" to JsonPrimitive("declined")),
                ItemChange.Response(null) to personal("response" to JsonNull),
                ItemChange.PrivateNote("Mine") to personal("privateNote" to JsonPrimitive("Mine")),
            )
            cases.forEach { (change, expected) ->
                val recorder = recorder()

                val answer = repository(recorder, inSpace = true).update(event(), change)

                assertIs<RepositoryResult.Content<*>>(answer, "$change")
                assertEquals(listOf(expected), recorder.writes(WIRE_SPACE), "$change")
                assertTrue(recorder.requests.all { it.url.encodedPath.startsWith("$WIRE_SPACE/api/") }, "$change")
                assertTrue(recorder.requests.none { "/api/events/" in it.url.encodedPath }, "$change")
            }
        }

    @Test fun `a change of the event's own fields in a space is still the item write`() =
        runTest {
            val recorder = recorder()

            repository(recorder, inSpace = true).update(event(), ItemChange.Place("Berlin"))

            assertEquals(
                listOf(
                    EventWrite(
                        "PATCH",
                        "/api/items/$EVENT",
                        json(
                            "properties" to json("place" to JsonPrimitive("Berlin")),
                            "ifVersion" to JsonPrimitive("v1"),
                        ),
                    ),
                ),
                recorder.writes(WIRE_SPACE),
            )
        }

    @Test fun `an event of a space reads the member's own values and no request goes to the events routes`() = runTest {
        val recorder = recorder()

        val loaded = repository(recorder, inSpace = true).load(ItemKind.EVENT, EVENT)

        val item = assertIs<RepositoryResult.Content<WorkItem>>(loaded).value
        assertEquals(15, item.alertMinutes)
        assertEquals(30, item.travelMinutes)
        assertEquals(EventResponse.TENTATIVE, item.response)
        assertEquals("Bring the model", item.privateNote)
        assertTrue(recorder.requests.none { "/api/events/" in it.url.encodedPath })
    }

    @Test fun `an unknown answer and a missing value read as none`() = runTest {
        val recorder = Recorder {
            json("""{"id":"$EVENT","databaseId":"$EVENTS_ID","version":"1","properties":{"response":"maybe"}}""")
        }

        val item = assertIs<RepositoryResult.Content<WorkItem>>(
            repository(recorder, inSpace = true).load(ItemKind.EVENT, EVENT),
        ).value

        assertEquals(null, item.response)
        assertEquals(null, item.alertMinutes)
        assertEquals("", item.privateNote)
    }

    @Test fun `in the personal tenant the alert goes in the one item write and no schema is read`() = runTest {
        val recorder = recorder()

        repository(recorder, inSpace = false).update(event(), ItemChange.Alert(10))

        assertEquals(
            listOf(
                EventWrite(
                    "PATCH",
                    "/api/items/$EVENT",
                    json("properties" to json("alertMinutes" to JsonPrimitive(10)), "ifVersion" to JsonPrimitive("v1")),
                ),
            ),
            recorder.writes(""),
        )
        assertEquals(0, recorder.requests.count { it.url.encodedPath.endsWith("/api/schema") })
    }
}
