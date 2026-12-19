package cz.alldots.app.data

import io.ktor.http.HttpMethod
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

private val SCOPES = listOf(null, SPACE_A, SPACE_B)
private val ITEM = ApiRequest(HttpMethod.Get, "/api/items/i1")
private val OTHER_ITEM = ApiRequest(HttpMethod.Get, "/api/items/i2")
private val LIST = ApiRequest(HttpMethod.Post, "/api/databases/d1/query", body = "{}")

private const val VALUES = """{"values":{"notifications":true,"alarm":false,"manualOrder":2,"privateNote":null}}"""
private val PERSONAL = ApiRequest(HttpMethod.Put, "/api/items/i1/personal", body = VALUES)

private fun task(id: String) =
    """{"id":"$id","databaseId":"d1","properties":{"name":"Task $id","notifications":false,"manualOrder":9},""" +
        """"version":"v1"}"""

private fun properties(response: ApiResponse, id: String): JsonObject {
    val body = Json.parseToJsonElement(assertIs<ApiResponse.Success>(response).body).jsonObject
    val items = body["items"]?.jsonArray?.map { it.jsonObject } ?: listOf(body)
    return items.single { it["id"].toString() == "\"$id\"" }.getValue("properties").jsonObject
}

@OptIn(ExperimentalCoroutinesApi::class)
class SpacePersonalQueueTest : QueueReplayFixture() {
    private suspend fun readEverywhere(layer: OfflineLayer) = SCOPES.forEach { space ->
        layer.read(QUEUE_SESSION, ITEM.copy(space = space)) { success(task("i1")) }
        layer.read(QUEUE_SESSION, OTHER_ITEM.copy(space = space)) { success(task("i2")) }
        layer.read(QUEUE_SESSION, LIST.copy(space = space)) {
            success("""{"items":[${task("i1")},${task("i2")}],"nextCursor":null}""")
        }
    }

    @Test fun `the personal route is a queued route that is shown at once`() {
        val route = assertNotNull(QueuedRoute.of(HttpMethod.Put, "/api/items/i1/personal"))
        assertEquals(QueuedRoute.SET_PERSONAL, route)
        assertTrue(route.shownAtOnce)
        assertEquals("PUT /api/items/:id/personal", route.template)
        assertEquals(QueuedRoute.PATCH_ITEM, QueuedRoute.of(HttpMethod.Patch, "/api/items/i1"))
    }

    @Test fun `a personal write of a space is answered at once with the item as the member now has it`() = runTest {
        val layer = layer()
        readEverywhere(layer)
        offline(layer)

        val answer = layer.write(PERSONAL.copy(space = SPACE_A))

        val shown = properties(answer, "i1")
        assertEquals("true", shown.getValue("notifications").toString())
        assertEquals("2", shown.getValue("manualOrder").toString())
        assertEquals("\"Task i1\"", shown.getValue("name").toString())
        val queued = layer.queued().writes.map { HttpMethod.parse(it.method) to it.space }
        assertEquals(listOf(QueuedRoute.SET_PERSONAL.method to SPACE_A), queued)
    }

    @Test fun `a queued personal write shows in the kept answers of its space for its item only`() = runTest {
        val layer = layer()
        readEverywhere(layer)
        offline(layer)

        layer.write(PERSONAL.copy(space = SPACE_A))

        SCOPES.forEach { space ->
            val item = properties(layer.read(QUEUE_SESSION, ITEM.copy(space = space)) { UNANSWERED }, "i1")
            val listed = properties(layer.read(QUEUE_SESSION, LIST.copy(space = space)) { UNANSWERED }, "i1")
            val untouched = properties(layer.read(QUEUE_SESSION, OTHER_ITEM.copy(space = space)) { UNANSWERED }, "i2")
            val inList = properties(layer.read(QUEUE_SESSION, LIST.copy(space = space)) { UNANSWERED }, "i2")
            val own = if (space == SPACE_A) "2" else "9"
            assertEquals(own, item.getValue("manualOrder").toString(), "item in $space")
            assertEquals(own, listed.getValue("manualOrder").toString(), "list in $space")
            assertEquals("9", untouched.getValue("manualOrder").toString(), "other item in $space")
            assertEquals("9", inList.getValue("manualOrder").toString(), "other item listed in $space")
        }
    }

    @Test fun `a queued personal write is replayed to its space and to no other tenant`() = runTest {
        val layer = layer()
        readEverywhere(layer)
        offline(layer)
        layer.write(PERSONAL.copy(space = SPACE_A))
        layer.write(PERSONAL.copy(space = SPACE_B))

        val sender = FakeSender(account)
        layer.writes.attach(sender)
        runCurrent()

        assertEquals(
            listOf(SPACE_A, SPACE_B),
            sender.sent.map { it.space },
        )
        assertTrue(sender.sent.all { it.method == HttpMethod.Put && it.path == "/api/items/i1/personal" })
        assertTrue(sender.sent.all { it.body == VALUES })
        assertTrue(layer.queued().writes.isEmpty())
    }

    @Test fun `a personal write of the personal tenant is not shown in a space and a space's is not shown there`() =
        runTest {
            val layer = layer()
            readEverywhere(layer)
            offline(layer)

            layer.write(PERSONAL.copy(space = null))

            SCOPES.forEach { space ->
                val item = properties(layer.read(QUEUE_SESSION, ITEM.copy(space = space)) { UNANSWERED }, "i1")
                assertEquals(if (space == null) "2" else "9", item.getValue("manualOrder").toString(), "$space")
            }
        }
}
