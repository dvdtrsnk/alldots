package cz.alldots.app.data

import io.ktor.http.HttpMethod
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

private const val PREFERENCES = """{"approvals":true,"invites":true,"reminders":true,"problemsLevel":"critical"}"""
private const val SCHEMA = """{"databases":[{"databaseId":"d1","key":"tasks","properties":[{"id":"p1","key":"status",
"type":"select","options":[{"key":"done","label":"Done","color":"green"},{"key":"open","label":"Open"}]}]}]}"""
private const val CARDS = """{"cards":[{"cardId":"c1"},{"cardId":"c2"}],"total":2}"""

/** The writes of settings, pages, transcripts, options and the Inbox wait in the queue as the item writes do. */
@OptIn(ExperimentalCoroutinesApi::class)
class QueuedMoreRoutesTest : QueueReplayFixture() {
    private val preferences = ApiRequest(HttpMethod.Get, "/api/notification-preferences")
    private val schema = ApiRequest(HttpMethod.Get, "/api/schema")
    private val cards = ApiRequest(HttpMethod.Get, "/api/inbox/cards")
    private val count = ApiRequest(HttpMethod.Get, "/api/inbox/cards/count")

    private suspend fun OfflineLayer.keep(request: ApiRequest, body: String) =
        read(QUEUE_SESSION, request) { success(body) }

    private suspend fun OfflineLayer.readKept(request: ApiRequest): JsonObject {
        val answer = read(QUEUE_SESSION, request) { CompletableDeferred<ApiResponse>().await() }
        return ApiJson.parseToJsonElement(assertIs<ApiResponse.Success>(answer).body).jsonObject
    }

    private fun json(answer: ApiResponse): JsonObject =
        ApiJson.parseToJsonElement(assertIs<ApiResponse.Success>(answer).body).jsonObject

    @Test
    fun `each write of the wider set is queued under its route`() {
        val writes = listOf(
            ApiRequest(HttpMethod.Patch, "/api/notification-preferences") to QueuedRoute.NOTIFICATION_PREFERENCES,
            ApiRequest(HttpMethod.Patch, "/api/account/profile") to QueuedRoute.ACCOUNT_PROFILE,
            ApiRequest(HttpMethod.Patch, "/api/items/i1/page/title") to QueuedRoute.PAGE_TITLE,
            ApiRequest(HttpMethod.Post, "/api/items/i1/page/subpages") to QueuedRoute.PAGE_SUBPAGES,
            ApiRequest(HttpMethod.Post, "/api/items/i1/page/duplicate") to QueuedRoute.PAGE_DUPLICATE,
            ApiRequest(HttpMethod.Patch, "/api/properties/p1/options/done") to QueuedRoute.OPTION_UPDATE,
            ApiRequest(HttpMethod.Delete, "/api/properties/p1/options/done") to QueuedRoute.OPTION_REMOVE,
            ApiRequest(HttpMethod.Post, "/api/tasks/t1/recurrence/skip") to QueuedRoute.TASK_SKIP,
            ApiRequest(HttpMethod.Post, "/api/events/series/s1/end") to QueuedRoute.SERIES_END,
            ApiRequest(HttpMethod.Put, "/api/transcripts/r1/speakers/A") to QueuedRoute.TRANSCRIPT_SPEAKER,
            ApiRequest(HttpMethod.Put, "/api/transcripts/r1/action-items/2/state") to QueuedRoute.ACTION_ITEM_STATE,
            ApiRequest(HttpMethod.Post, "/api/transcripts/r1/action-items/2/task") to QueuedRoute.ACTION_ITEM_TASK,
            ApiRequest(HttpMethod.Delete, "/api/transcripts/r1/action-items/2/task") to
                QueuedRoute.ACTION_ITEM_TASK_REMOVE,
            ApiRequest(HttpMethod.Patch, "/api/inbox/items/x1") to QueuedRoute.INBOX_ITEM_EDIT,
            ApiRequest(HttpMethod.Delete, "/api/inbox/items/x1") to QueuedRoute.INBOX_ITEM_DELETE,
            ApiRequest(HttpMethod.Put, "/api/inbox/items/x1/type") to QueuedRoute.INBOX_ITEM_TYPE,
            ApiRequest(HttpMethod.Post, "/api/proposals/c1/confirm") to QueuedRoute.PROPOSAL_CONFIRM,
            ApiRequest(HttpMethod.Post, "/api/proposals/c1/reject") to QueuedRoute.PROPOSAL_REJECT,
            ApiRequest(HttpMethod.Post, "/api/proposals/c1/reopen") to QueuedRoute.PROPOSAL_REOPEN,
            ApiRequest(HttpMethod.Post, "/api/proposals/c1/recompute") to QueuedRoute.PROPOSAL_RECOMPUTE,
            ApiRequest(HttpMethod.Patch, "/api/approval-requests/a1") to QueuedRoute.APPROVAL_DECISION,
        )

        assertEquals(writes, writes.map { (request, _) -> request to QueuedRoute.of(request.method, request.path) })
    }

    @Test
    fun `a queued decision shows in the approval reads until the server has it`() = runTest {
        val pending = ApiRequest(HttpMethod.Get, "/api/approval-requests", listOf("status" to "pending"))
        val waiting = ApiRequest(HttpMethod.Get, "/api/approval-requests/count", listOf("status" to "pending"))
        val one = ApiRequest(HttpMethod.Get, "/api/approval-requests/a1")
        val layer = layer()
        layer.keep(pending, """{"rows":[{"id":"a1"},{"id":"a2"}]}""")
        layer.keep(waiting, """{"count":2}""")
        layer.keep(one, """{"id":"a1","status":"pending","executionStatus":"not_approved"}""")

        val decision = ApiRequest(HttpMethod.Patch, "/api/approval-requests/a1", body = """{"decision":"approved"}""")
        layer.write(QUEUE_SESSION, QueuedRoute.APPROVAL_DECISION, decision) {
            CompletableDeferred<ApiResponse>().await()
        }

        assertEquals("""[{"id":"a2"}]""", layer.readKept(pending)["rows"].toString())
        assertEquals("1", layer.readKept(waiting)["count"].toString())
        assertEquals("\"approved\"", layer.readKept(one)["status"].toString())
        assertEquals("\"queued\"", layer.readKept(one)["executionStatus"].toString())
    }

    @Test
    fun `a confirmation that carries a credential is never queued`() {
        assertTrue(QueuedRoute.PROPOSAL_CONFIRM.accepts("""{"ifVersion":"v1"}"""))
        assertEquals(false, QueuedRoute.PROPOSAL_CONFIRM.accepts("""{"ifVersion":"v1","credential":"secret"}"""))
    }

    @Test
    fun `a keyed write is sent again with the key it was queued with and an unkeyed one carries none`() = runTest {
        val layer = layer()
        offline(layer)
        layer.write(ApiRequest(HttpMethod.Post, "/api/tasks/t1/recurrence/skip"))
        layer.write(ApiRequest(HttpMethod.Patch, "/api/items/i1/page/title", body = """{"title":"T"}"""))
        var lost = true
        val sender = FakeSender(account).apply {
            answer = { if (lost) UNANSWERED.also { lost = false } else success() }
        }
        layer.writes.attach(sender)
        runCurrent()
        layer.writes.replaySoon()
        runCurrent()

        val skips = sender.sent.filter { it.path.endsWith("/skip") }
        val keys = skips.map { request -> request.extraHeaders.single { it.first == "Idempotency-Key" }.second }
        assertEquals(2, skips.size)
        assertEquals(1, keys.toSet().size)
        val title = sender.sent.first { it.path.endsWith("/title") }
        assertTrue(title.extraHeaders.none { it.first == "Idempotency-Key" })
    }

    @Test
    fun `switches changed one after the other answer and show every switch changed so far`() = runTest {
        val layer = layer()
        layer.keep(preferences, PREFERENCES)
        offline(layer)

        layer.write(ApiRequest(HttpMethod.Patch, "/api/notification-preferences", body = """{"approvals":false}"""))
        val second = layer.write(
            ApiRequest(HttpMethod.Patch, "/api/notification-preferences", body = """{"problemsLevel":"all"}"""),
        )

        val expected = ApiJson.parseToJsonElement(
            """{"approvals":false,"invites":true,"reminders":true,"problemsLevel":"all"}""",
        )
        assertEquals(expected, json(second))
        assertEquals(expected, layer.readKept(preferences))
    }

    @Test
    fun `a changed option answers and shows its change and a removed one leaves the schema`() = runTest {
        val layer = layer()
        layer.keep(schema, SCHEMA)
        offline(layer)

        val changed = layer.write(
            ApiRequest(HttpMethod.Patch, "/api/properties/p1/options/done", body = """{"label":"Finished"}"""),
        )
        layer.write(ApiRequest(HttpMethod.Delete, "/api/properties/p1/options/open"))

        assertEquals(
            ApiJson.parseToJsonElement("""{"key":"done","label":"Finished","color":"green"}"""),
            json(changed),
        )
        val options = layer.readKept(schema).toString()
        assertTrue("Finished" in options && "\"open\"" !in options, options)
    }

    @Test
    fun `a confirmed or rejected card leaves the stack and its counts`() = runTest {
        val layer = layer()
        layer.keep(cards, CARDS)
        layer.keep(count, """{"total":2}""")
        offline(layer)

        val confirmed = layer.write(ApiRequest(HttpMethod.Post, "/api/proposals/c1/confirm", body = "{}"))
        layer.write(ApiRequest(HttpMethod.Post, "/api/proposals/c2/reject", body = "{}"))

        assertNotNull(json(confirmed)["results"])
        assertEquals(ApiJson.parseToJsonElement("""{"cards":[],"total":0}"""), layer.readKept(cards))
        assertEquals(ApiJson.parseToJsonElement("""{"total":0}"""), layer.readKept(count))
    }
}
