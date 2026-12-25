package cz.alldots.app.data

import io.ktor.http.HttpMethod
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Which value of a property a queued change of a space takes for the one its person saw, and how it is compared. */
class SeenValuesTest : QueueReplayFixture() {
    private val empty = QueueState(emptyList(), emptyMap(), emptyMap(), emptyList())

    private fun json(text: String): JsonObject = Json.parseToJsonElement(text).jsonObject

    private fun write(path: String, body: String, method: HttpMethod = HttpMethod.Patch, id: String = "w") =
        QueuedWrite.of(id, ApiRequest(method, path, body = body, space = SPACE_A), null, "queued $id")

    private fun title(text: String, version: String, id: String = "w") =
        write("/api/items/i1", """{"properties":{"name":"$text"},"ifVersion":"$version"}""", id = id)

    private fun kept(version: String, name: String, since: Long = 0) = KeptBody(
        json("""{"id":"i1","databaseId":"d1","version":"$version","properties":{"name":"$name"}}"""),
        since,
    )

    private fun seen(name: String) = mapOf<String, JsonElement>("name" to JsonPrimitive(name))

    @Test fun `a change keeps the value and the condition of the version its screen names`() {
        val seen = SeenValues(empty) { sequenceOf(kept("2", "Newer"), kept("1", "Shown")) }
        val write = seen.of(title("Mine", "1"), null)
        assertEquals(seen("Shown"), write.before)
        assertEquals("1", write.toRequest().namedVersion())
    }

    @Test fun `a change of a version nobody kept keeps its condition and is unknown`() {
        val write = SeenValues(empty) { sequenceOf(kept("2", "Newer")) }.of(title("Mine", "1"), null)
        assertEquals(emptyMap(), write.before)
        assertEquals(emptyMap(), write.over)
        assertEquals("1", write.toRequest().namedVersion())
    }

    @Test fun `a value the screen passes goes before the kept answer and takes the condition away`() {
        val shown = ShownValues(over = JsonObject(seen("On the screen")))
        val write = SeenValues(empty) { sequenceOf(kept("1", "Kept")) }.of(title("Mine", "1"), shown)
        assertEquals(emptyMap(), write.before)
        assertEquals(seen("On the screen"), write.over)
        assertNull(write.toRequest().namedVersion())
    }

    @Test fun `a change behind an own one that waits saw what that one did`() {
        val first = title("First", "1", "w1").copy(before = seen("Shown"))
        val queue = empty.copy(writes = listOf(first))
        val write = SeenValues(queue) { sequenceOf(kept("2", "Hidden")) }.of(title("Second", "2", "w2"), null)
        assertEquals(seen("Shown"), write.before)
        assertNull(write.toRequest().namedVersion())
    }

    @Test fun `the parent of a project listed after its child is its own`() {
        val list = json(
            """{"items":[{"id":"c","databaseId":"d","version":"1",""" +
                """"relations":{"parent":[{"id":"p","databaseId":"d"}]}},""" +
                """{"id":"p","databaseId":"d","version":"1","relations":{"parent":[{"id":"g","databaseId":"d"}]}}]}""",
        )
        val move = write("/api/items/p/relations/parent", """{"targetItemId":"x"}""", HttpMethod.Put)
        val write = SeenValues(empty) { sequenceOf(KeptBody(list, 0)) }.of(move, null)
        assertEquals(mapOf<String, JsonElement>("parent" to JsonPrimitive("g")), write.before)
    }

    @Test fun `a change made just after the server took the one before it saw what the server stored`() = runTest {
        val queue = layer().store.queue
        val first = title("First", "1", "w1")
        queue.append(account, first)
        queue.complete(account, first, null, StoredAnswer(seen("First, stored"), "1", "2"))
        val state = queue.append(account, title("Second", "1", "w2"))
        assertEquals(seen("First, stored"), state?.writes?.single()?.before)
    }

    private fun replaced(write: QueuedWrite, item: String, ids: Map<String, String> = emptyMap()) =
        ValueComparison(
            write.toRequest().resolved(ids),
            write,
            ids,
            json(item),
            SpaceDay("tasks", "2026-11-23", "Europe/Prague"),
        ).replaced()

    @Test fun `a project made on the device is known by the id the server gave it`() {
        val write = write("/api/items/i1/relations/project", """{"targetItemId":"p2"}""", HttpMethod.Put)
        val item = """{"id":"i1","databaseId":"d1","version":"1","relations":{"project":[{"id":"p-server"}]}}"""
        val made = mapOf<String, JsonElement>("project" to JsonPrimitive("n1"))
        val ids = mapOf("n1" to "p-server")
        assertEquals(emptyMap(), replaced(write.copy(before = made), item, ids))
        assertEquals(emptyMap(), replaced(write.copy(before = emptyMap(), over = made), item, ids))
        assertEquals(setOf("project"), replaced(write.copy(before = made), item).keys)
    }

    @Test fun `every form of no value is one value and numbers compare as numbers`() {
        val none = listOf("null", "\"\"", "[]", "false")
        fun passes(before: String, held: String) = replaced(
            write("/api/items/i1", """{"properties":{"x":"new"},"ifVersion":"1"}""")
                .copy(before = json("""{"x":$before}""")),
            """{"id":"i1","databaseId":"d1","version":"2","properties":{"x":$held}}""",
        ).isEmpty()
        for (before in none) for (held in none) assertTrue(passes(before, held), "$before and $held")
        assertTrue(passes("1", "1.0"))
        assertFalse(passes("1", "2"))
        assertFalse(passes("null", "\"text\""))
    }

    @Test fun `a time of an event of another zone that only reads like the own one is another member's`() {
        val body = """{"properties":{"date":"2026-11-23","timeFrom":"10:00","timeTo":"11:00","endDate":null}}"""
        val before = json("""{"date":"2026-11-23","timeFrom":"09:00","timeTo":"10:00","endDate":null}""")
        val item = """{"id":"i1","databaseId":"e","version":"2","properties":{"timeZone":"America/New_York",""" +
            """"date":"2026-11-23","timeFrom":"10:00","timeTo":"11:00"}}"""
        val write = write("/api/items/i1", body).copy(before = before)
        assertEquals(setOf("timeFrom", "timeTo"), replaced(write, item).keys)
    }
}
