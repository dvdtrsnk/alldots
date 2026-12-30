package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import io.ktor.http.HttpMethod
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

private const val GONE = "11111111-0000-4000-8000-00000000d0d0"
private const val STAYS = "11111111-0000-4000-8000-0000000057a1"
private const val NAME = "Vanished"

private fun read(path: String, space: String? = SPACE_A) = ApiRequest(HttpMethod.Get, path, space = space)

private fun query(path: String) = ApiRequest(HttpMethod.Post, path, body = "{}", space = SPACE_A)

@OptIn(ExperimentalCoroutinesApi::class)
class RemovedItemTest : QueueReplayFixture() {
    private suspend fun OfflineLayer.keep(request: ApiRequest, body: String) =
        read(QUEUE_SESSION, request) { success(body) }

    private suspend fun OfflineLayer.kept(request: ApiRequest): String? =
        store.answers.answer(account, request.key())?.body

    @Test fun `a gone subproject and person leave every name of them and the lists keep their rows`() = runTest {
        val layer = layer()
        var told = 0
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler), CoroutineStart.UNDISPATCHED) {
            layer.keptMayHaveChanged.collect { told += 1 }
        }
        val project = """{"id":"$GONE","name":"$NAME","color":null}"""
        val target = """[{"id":"$GONE","title":"$NAME"}]"""
        val lists = listOf(
            read("/api/calendar/timeline") to
                """{"items":[{"kind":"task","id":"$STAYS","title":"Kept","project":$project},""" +
                """{"kind":"birthday","id":"birthday:$GONE:2026","personId":"$GONE","title":"$NAME"}]}""",
            query("/api/databases/tasks/query") to
                """{"items":[{"id":"$STAYS","databaseId":"tasks","properties":{},""" +
                """"relations":{"project":$target}}]}""",
        )
        val others = listOf(
            query("/api/databases/tasks/facets") to
                """{"facets":[{"property":"project","values":[{"value":"$GONE","label":"$NAME","count":1}]}]}""",
            read("/api/transcripts/$STAYS") to
                """{"id":"$STAYS","context":{"people":[{"personId":"$GONE","name":"$NAME"}]}}""",
        )
        (lists + others).forEach { (request, body) -> layer.keep(request, body) }
        runCurrent()
        val before = told

        layer.removeItem(account, GONE, SPACE_A)
        runCurrent()

        lists.forEach { (request, _) ->
            val body = checkNotNull(layer.kept(request)) { request.path }
            assertTrue(STAYS in body && NAME !in body, body)
        }
        (lists + others).forEach { (request, _) -> assertTrue(NAME !in layer.kept(request).orEmpty()) }
        assertTrue(told > before, "the reminders are not told to plan again")
    }

    @Test fun `a choice of a facet names its item, a choice that is a key does not`() {
        val body = """{"facets":[{"property":"project","values":[{"value":"$GONE","label":"$NAME","count":1},""" +
            """{"value":"done","label":"Done","count":2}]}]}"""

        assertEquals(setOf(GONE), itemsNamedIn(body))
    }

    @Test fun `a 404 of an item the device made and has not sent leaves its page and text`() = runTest {
        val layer = layer()
        layer.write(create.copy(space = SPACE_A))
        val made = checkNotNull(layer.queued().writes.single().newId)
        layer.store.pages.keep(account, KeptPage(made, null, null, "Typed", SPACE_A))

        layer.removeItem(account, made, SPACE_A)

        assertEquals("Typed", layer.store.pages.page(account, made, SPACE_A)?.local)
        assertTrue(layer.queued().failures.isEmpty())
    }

    @Test fun `a waiting change of a value of a gone item is listed once after the replay`() = runTest {
        val layer = layer()
        layer.write(patch.copy(space = SPACE_A))
        layer.removeItem(account, "i1", SPACE_A)
        assertEquals(1, layer.queued().writes.size)

        layer.writes.attach(
            FakeSender(account).apply { answer = { failure(404, FailureKind.NOT_FOUND) } },
        )
        runCurrent()

        assertTrue(layer.queued().writes.isEmpty())
        assertEquals(1, layer.queued().failures.size)
    }

    @Test fun `an answer asked for before the removal and arriving after it is not kept`() = runTest {
        val layer = layer()
        val answer = CompletableDeferred<ApiResponse>()
        val request = query("/api/databases/tasks/query")
        val reading = async { layer.read(QUEUE_SESSION, request) { answer.await() } }
        runCurrent()

        layer.removeItem(account, GONE, SPACE_A)
        answer.complete(success("""{"items":[{"id":"$GONE","properties":{"name":"$NAME"}}]}"""))

        assertIs<ApiResponse.Success>(reading.await())
        assertEquals(null, layer.kept(request))
    }

    @Test fun `a deleted item stays in the kept trash list`() = runTest {
        val layer = layer()
        val request = read("/api/trash/items")
        val body = """{"items":[{"id":"$GONE","title":"$NAME"}]}"""
        layer.keep(request, body)

        layer.removeItem(account, GONE, SPACE_A)

        assertEquals(body, layer.kept(request))
    }
}
