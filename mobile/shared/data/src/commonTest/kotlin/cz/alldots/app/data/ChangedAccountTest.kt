package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.SessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.InboxCapture
import cz.alldots.app.domain.InboxCaptureFile
import cz.alldots.app.domain.InboxCaptureSource
import cz.alldots.app.domain.OfflineStatus
import cz.alldots.app.domain.PageDocument
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SessionUser
import cz.alldots.app.domain.WrittenFor
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockEngineConfig
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.minutes

private val A_SESSION = StoredSession("https://s.example", "a")
private val A_AGAIN = StoredSession("https://s.example", "a2")
private val B_SESSION = StoredSession("https://s.example", "b")
private val A_PERSON = SessionUser("u1", "ada@example.com", "en", "member")
private val B_PERSON = SessionUser("u2", "bob@example.com", "en", "member")

private const val ITEM = "10000000-0000-4000-8000-000000000002"
private const val ITEM_PATH = "/api/items/$ITEM"
private const val OWN_PATH = "/api/items/20000000-0000-4000-8000-000000000001"
private const val READ =
    """{"id":"$ITEM","title":"Old","version":"1","properties":{"name":"Old","title":"Old"},"relations":{}}"""
private const val STALE = """{"error":{"code":"conflict"}}"""
private const val MOVED = """{"error":{"code":"item_moved","details":{"itemId":"$ITEM","spaceId":"$SPACE_B"}}}"""
private const val BLOB = """{"blobId":"b1","byteSize":3,"mimeType":"image/png"}"""
private const val MADE = """{"item":{"id":"i1"},"attachments":[]}"""

private const val VERSIONED = """{"properties":{"name":"New"},"ifVersion":"1"}"""

/** A change that names the version it was made over. */
private val CONDITIONAL = Change(ITEM_PATH, VERSIONED)

/** The rename of a page, which names none, so the item is read again before it goes out. */
private val UNREAD = Change(
    "$ITEM_PATH/page/title",
    """{"title":"New"}""",
    ShownValues(JsonObject(mapOf("title" to JsonPrimitive("Old")))),
)

private class Change(val path: String, val body: String, val shown: ShownValues? = null)

private data class SentCall(val token: String?, val call: String) {
    override fun toString() = "$token: $call"
}

private class Served(val status: Int, val body: String, val etag: String? = null)

/** A storage that runs [afterLoad] with the number of each load, once what it answers is read. */
private class WatchedStorage(private val stored: InMemorySessionStorage = InMemorySessionStorage()) :
    SessionStorage by stored {
    var loads = 0
    var afterLoad: (Int) -> Unit = {}

    override fun load(): StoredSession? {
        val session = stored.load()
        loads += 1
        afterLoad(loads)
        return session
    }
}

/** What a device that A signs out of and B signs into sends of what A left waiting. */
@OptIn(ExperimentalCoroutinesApi::class)
class ChangedAccountTest : QueueReplayFixture() {
    private val storage = WatchedStorage()
    private val sent = mutableListOf<SentCall>()

    /** What the server answers each call with, and the calls while one of which the account changes. */
    private var answer: (String) -> Served = { Served(200, "{}") }
    private var changesDuring: (Int, String) -> Boolean = { _, _ -> false }
    private var change: suspend () -> Unit = {}

    private fun TestScope.device(layer: OfflineLayer?, rejected: () -> Unit = {}): AuthenticatedApi {
        val config = MockEngineConfig()
        config.dispatcher = StandardTestDispatcher(testScheduler)
        config.addHandler { request ->
            request.body.toByteArray()
            val path = request.url.encodedPath.replace(Regex("^/api/spaces/[^/]+/api"), "/api")
            val call = "${request.method.value} $path"
            sent += SentCall(request.headers[HttpHeaders.Authorization]?.removePrefix("Bearer "), call)
            val answered = answer(call)
            if (changesDuring(sent.size, call)) change()
            respond(
                answered.body,
                HttpStatusCode.fromValue(answered.status),
                headers {
                    append(HttpHeaders.ContentType, "application/json")
                    answered.etag?.let { append(HttpHeaders.ETag, it) }
                },
            )
        }
        return AuthenticatedApi(ApiClient(MockEngine(config)), storage, offline = layer) { rejected() }
    }

    /** The sign-out of whoever is signed in, and the sign-in of [person]. */
    private suspend fun OfflineLayer.signIn(session: StoredSession, person: SessionUser) {
        storage.save(null)
        clear()
        storage.save(session)
        store.people.keep(accountKey(session), person)
        writes.replaySoon()
        captures.sendSoon()
    }

    private suspend fun AuthenticatedApi.change(change: Change) {
        send(HttpMethod.Patch, change.path, body = change.body, shown = change.shown)
    }

    private class QueueCase(
        val name: String,
        val change: Change,
        /** What A's session sent, the last of it answered after B signed in, or the call [changesAt]. */
        val before: List<String>,
        val changesAt: Int = before.size,
        val answers: (String, Int) -> Served,
    )

    private val queueCases = listOf(
        QueueCase("read before it is sent", UNREAD, listOf("GET $ITEM_PATH")) { _, _ -> Served(200, READ) },
        QueueCase("read again after a 409", CONDITIONAL, listOf("PATCH $ITEM_PATH", "GET $ITEM_PATH")) { call, _ ->
            if (call.startsWith("PATCH")) Served(409, STALE) else Served(200, READ)
        },
        QueueCase("its item moved", UNREAD, listOf("GET $ITEM_PATH")) { _, _ -> Served(410, MOVED) },
        // The device also reads the item there to settle its move, while the change waits for its own read.
        QueueCase("its item moved, read there", UNREAD, List(3) { "GET $ITEM_PATH" }, changesAt = 2) { _, asked ->
            if (asked == 1) Served(410, MOVED) else Served(200, READ)
        },
        QueueCase("sent without a read", CONDITIONAL, listOf("PATCH $ITEM_PATH")) { _, _ -> Served(200, READ) },
    )

    @Test fun `no request of a change that waits carries the session of the next person`() = runTest {
        val went = mutableMapOf<String, List<SentCall>>()
        for (case in queueCases) {
            sent.clear()
            changesDuring = { _, _ -> false }
            val layer = layer()
            val api = device(layer)
            layer.signIn(A_SESSION, A_PERSON)
            answer = { Served(200, READ) }
            api.inSpace(SPACE_A).send(HttpMethod.Get, ITEM_PATH)
            runCurrent()
            sent.clear()
            answer = { call -> if (OWN_PATH in call) Served(200, "{}") else case.answers(call, sent.size) }
            changesDuring = { asked, _ -> asked == case.changesAt }
            change = {
                layer.signIn(B_SESSION, B_PERSON)
                // The next person changes something of their own while the answer of the other one is still to come.
                layer.observed(UNANSWERED)
                api.change(Change(OWN_PATH, VERSIONED))
                layer.observed(success())
            }

            layer.observed(UNANSWERED)
            api.inSpace(SPACE_A).change(case.change)
            // A second change of the one who leaves waits behind it.
            api.inSpace(SPACE_A).change(CONDITIONAL)
            layer.observed(success())
            layer.writes.replaySoon()
            runCurrent()

            // No time passed: a backoff would hold the change of the next person back.
            went[case.name] = sent.toList()
            assertEquals(OfflineStatus(offline = false, waiting = 0, failed = 0), layer.status.first(), case.name)
        }
        val own = SentCall("b", "PATCH $OWN_PATH")
        assertEquals(queueCases.associate { case -> case.name to case.before.map { SentCall("a", it) } + own }, went)
    }

    private val capture = InboxCapture(
        text = "Receipt",
        day = CalendarDay(2026, 11, 23),
        time = "10:00",
        typeId = "t1",
        file = InboxCaptureFile("scan.png", "image/png", byteArrayOf(1, 2, 3), InboxCaptureSource.CAMERA),
    )

    private class CaptureCase(
        val name: String,
        val before: List<String>,
        val answers: (Int) -> Served,
        /** What the next session of the one who made it sends. */
        val after: List<String>,
    )

    private val captureCases = listOf(
        CaptureCase("during the upload", listOf(UPLOAD), { Served(201, BLOB) }, listOf(ITEM_CALL)),
        CaptureCase(
            "before the item without its type",
            listOf(UPLOAD, ITEM_CALL),
            { asked -> if (asked == 1) Served(201, BLOB) else refused("""{"field":"typeId"}""") },
            listOf(ITEM_CALL),
        ),
        CaptureCase(
            "before the second upload",
            listOf(UPLOAD, ITEM_CALL),
            { asked -> if (asked == 1) Served(201, BLOB) else refused("""{"blobId":"b1"}""") },
            listOf(ITEM_CALL),
        ),
    )

    @Test fun `a capture goes out only for the one who made it`() = runTest {
        for (case in captureCases) {
            sent.clear()
            changesDuring = { _, _ -> false }
            val layer = layer()
            val inbox = HttpInboxCaptureRepository(device(layer))
            layer.signIn(A_SESSION, A_PERSON)
            runCurrent()
            val owner = checkNotNull(layer.captures.ownerOf(A_SESSION))
            answer = { case.answers(sent.size) }
            changesDuring = { asked, _ -> asked == case.before.size }
            change = { layer.signIn(B_SESSION, B_PERSON) }

            assertEquals(RepositoryResult.Content(Unit), inbox.capture(capture))
            runCurrent()
            advanceTimeBy(5.minutes)
            runCurrent()

            assertEquals(case.before.map { SentCall("a", it) }, sent, case.name)
            assertEquals(0, layer.captures.files.captures(owner).single().attempts, case.name)
            assertEquals(false, layer.isOffline(), case.name)

            sent.clear()
            answer = { call -> Served(201, if (call == UPLOAD) BLOB else MADE) }
            changesDuring = { _, _ -> false }
            layer.signIn(A_AGAIN, A_PERSON)
            runCurrent()

            assertEquals(case.after.map { SentCall("a2", it) }, sent, case.name)
            assertEquals(emptyList(), layer.captures.files.captures(owner), case.name)
        }
    }

    @Test fun `a capture is never sent for another one whenever the account changes`() = runTest {
        answer = { call -> Served(201, if (call == UPLOAD) BLOB else MADE) }
        var moment = 0
        var loads = 1
        while (moment < loads) {
            moment += 1
            sent.clear()
            storage.afterLoad = {}
            val layer = layer()
            val inbox = HttpInboxCaptureRepository(device(layer))
            layer.signIn(A_SESSION, A_PERSON)
            runCurrent()
            val owner = checkNotNull(layer.captures.ownerOf(A_SESSION))
            inbox.capture(capture)
            storage.loads = 0
            storage.afterLoad = { if (it == moment) storage.save(B_SESSION) }
            runCurrent()
            loads = storage.loads

            assertEquals(emptyList(), sent.filter { it.token != "a" }, "load $moment")
            storage.afterLoad = {}
            layer.signIn(A_AGAIN, A_PERSON)
            runCurrent()
            assertEquals(emptyList(), sent.filter { it.token == "b" }, "load $moment")
            assertEquals(1, sent.count { it.call == ITEM_CALL }, "load $moment")
            assertEquals(emptyList(), layer.captures.files.captures(owner), "load $moment")
        }
        assertTrue(moment > 2, "the account changed at $moment moments only")
    }

    @Test fun `a screen that read for one person captures nothing for the next`() = runTest {
        for (kept in listOf(true, false)) {
            sent.clear()
            answer = { Served(200, """{"types":[]}""") }
            val layer = layer()
            val inbox = HttpInboxCaptureRepository(device(layer.takeIf { kept }))
            layer.signIn(A_SESSION, A_PERSON)
            withContext(WrittenFor.open()) {
                assertIs<RepositoryResult.Content<*>>(inbox.types())
                layer.signIn(B_SESSION, B_PERSON)
                assertEquals(RepositoryResult.Failure(FailureKind.UNAUTHORIZED), inbox.capture(capture))
            }
            runCurrent()

            assertEquals(listOf(SentCall("a", "GET /api/inbox-types")), sent)
            val owner = checkNotNull(layer.captures.ownerOf(B_SESSION))
            assertEquals(emptyList(), layer.captures.files.captures(owner))
        }
    }

    private val calls: Map<String, suspend (AuthenticatedApi) -> ApiResponse> = mapOf(
        "send" to { it.send(HttpMethod.Put, "/api/tasks/t1/host-events/e1") },
        "upload" to { it.upload(INBOX_BLOBS_PATH, RawBody("image/png", byteArrayOf(1)), emptyList()) },
        "download" to { api ->
            when (val file = api.download(OWN_PATH)) {
                is ApiBytesResponse.Success -> success()
                is ApiBytesResponse.Failure -> ApiResponse.Failure(file.kind, file.status)
            }
        },
        "readKept" to { it.readKept(OWN_PATH) },
        "readFromServer" to { it.readFromServer(OWN_PATH) },
        "exchange" to { it.exchange(ApiRequest(HttpMethod.Get, OWN_PATH)) },
        "whereIs" to { it.whereIs(SPACE_A, ITEM) },
    )

    @Test fun `each call goes out only for the account its coroutine works for`() = runTest {
        var rejected = 0
        val layer = layer()
        val api = device(layer) { rejected += 1 }
        val heldBack = ApiResponse.Failure(FailureKind.UNAUTHORIZED, null)
        for ((name, call) in calls) {
            layer.signIn(A_SESSION, A_PERSON)
            runCurrent()
            sent.clear()
            assertIs<ApiResponse.Success>(withContext(WrittenFor(accountKey(A_SESSION))) { call(api) }, name)
            assertEquals(heldBack, withContext(WrittenFor(accountKey(B_SESSION))) { call(api) }, name)
            assertEquals(heldBack, withContext(WrittenFor(null)) { call(api) }, name)
            withContext(WrittenFor.open()) {
                assertIs<ApiResponse.Success>(call(api), name)
                layer.signIn(B_SESSION, B_PERSON)
                assertEquals(heldBack, call(api), name)
                storage.save(null)
                assertEquals(heldBack, call(api), name)
            }
            assertEquals(listOf("a", "a"), sent.map { it.token }, name)
            assertEquals(null, layer.store.queue.state(accountKey(A_SESSION)), name)
        }
        assertEquals(0, rejected)
    }

    @Test fun `a page the device keeps is answered only for the account it is kept for`() = runTest {
        val layer = layer()
        device(layer)
        layer.signIn(B_SESSION, B_PERSON)
        runCurrent()
        layer.store.pages.keep(accountKey(B_SESSION), KeptPage(ITEM, base = "B's page", etag = "\"v1\"", local = null))
        sent.clear()
        answer = { Served(200, "B's page", etag = "\"v1\"") }
        suspend fun read(account: StoredSession) =
            withContext(WrittenFor(accountKey(account))) { layer.pages.read(ITEM, null) }

        assertEquals(RepositoryResult.Failure(FailureKind.UNAUTHORIZED), read(A_SESSION))
        assertEquals(emptyList(), sent)
        assertEquals("B's page", assertIs<RepositoryResult.Content<PageDocument>>(read(B_SESSION)).value.markdown)
    }

    @Test fun `a page whose request is held back counts neither as read nor as waiting for the server`() = runTest {
        val kept = KeptPage(ITEM, base = "Old", etag = "\"v1\"", local = null)
        val heldBack = RepositoryResult.Failure(FailureKind.UNAUTHORIZED)
        // The text stays on the device for its writer, whom the answer tells that it was not written.
        val refused = RepositoryResult.Content(PageWrite.Refused(FailureKind.UNAUTHORIZED))
        val calls = listOf<Triple<String, RepositoryResult<*>, suspend (OfflineLayer) -> RepositoryResult<*>>>(
            Triple("read", heldBack) { it.pages.read(ITEM, null) },
            Triple("write", refused) { it.pages.write(ITEM, "New", "\"v1\"", "Old", null, accountKey(A_SESSION)) },
        )
        answer = { Served(200, "Theirs", etag = "\"v9\"") }
        for ((name, expected, call) in calls) {
            val layer = layer()
            device(layer)
            layer.signIn(A_SESSION, A_PERSON)
            runCurrent()
            layer.store.pages.keep(accountKey(A_SESSION), kept)
            sent.clear()
            // The account changes once the page was asked for with its own, before the request takes the session.
            val first = storage.loads + 1
            storage.afterLoad = { if (it == first) storage.save(B_SESSION) }

            assertEquals(expected, call(layer), name)
            assertEquals(emptyList(), sent, name)
            assertEquals(false, layer.isOffline(), name)
            storage.afterLoad = {}
        }
    }
}

private const val UPLOAD = "POST $INBOX_BLOBS_PATH"
private const val ITEM_CALL = "POST $INBOX_ITEMS_PATH"

private fun refused(details: String) = Served(400, """{"error":{"code":"validation_failed","details":$details}}""")
