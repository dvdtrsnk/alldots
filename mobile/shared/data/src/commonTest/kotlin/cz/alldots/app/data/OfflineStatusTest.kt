package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.ChangeKind
import cz.alldots.app.domain.InboxCapture
import cz.alldots.app.domain.OfflineStatus
import cz.alldots.app.domain.SessionUser
import io.ktor.http.HttpMethod
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlin.time.TestTimeSource

private val STATUS_SESSION = StoredSession("https://s.example", "tok")
private val STATUS_NEXT_SESSION = StoredSession("https://s.example", "tok-next")
private val STATUS_PERSON = SessionUser("u1", "ada@example.com", "en", "member")
private val STATUS_NO_ANSWER = ApiResponse.Failure(FailureKind.UNAVAILABLE, null)

private val STATUS_READ = ApiResponse.Success(200, "Base", "\"v1\"")
private val STATUS_SAVED = ApiResponse.Success(200, "{}", "\"v2\"")
private val STATUS_GONE = ApiResponse.Failure(FailureKind.NOT_FOUND, 404)
private val STATUS_VIEWER =
    ApiResponse.Failure(FailureKind.REJECTED, 403, """{"error":{"code":"space_read_only"}}""")

/** Answers everything the device sends with [answer], for the person of [signedIn], and a read with [read] if set. */
private class StatusSender : QueueSender {
    var answer: ApiResponse = STATUS_NO_ANSWER
    var read: ApiResponse? = null
    var signedIn = STATUS_SESSION

    override fun account(): String = accountKey(signedIn)

    override fun session(): StoredSession = signedIn

    override suspend fun send(account: String, request: ApiRequest): ApiResponse =
        read?.takeIf { request.method == HttpMethod.Get } ?: answer

    override suspend fun upload(account: String, path: String, body: RawBody): ApiResponse = answer
}

/** The status the offline layer tells: its offline state and what the queue of the signed-in account holds. */
@OptIn(ExperimentalCoroutinesApi::class)
class OfflineStatusTest {
    private val directory = newTestDirectory()
    private val sender = StatusSender()

    private fun TestScope.layer() = OfflineLayer(
        OfflineStore(directory, StandardTestDispatcher(testScheduler)),
        backgroundScope,
        TestTimeSource(),
        QueueClock(now = { "2026-11-23T10:00:00Z" }, random = { 0.0 }, today = { "2026-11-23" }),
    ).also { it.writes.attach(sender) }

    private suspend fun OfflineLayer.queued() =
        write(STATUS_SESSION, QueuedRoute.DELETE_ITEM, ApiRequest(HttpMethod.Delete, "/api/items/t1")) {
            STATUS_NO_ANSWER
        }

    /** Writes the text [text] over the page of [itemId] that was read from [space], without a connection. */
    private suspend fun OfflineLayer.typed(itemId: String, text: String = "Mine", space: String? = null) {
        pages.write(itemId, text, "\"v1\"", "Base", space)
    }

    private suspend fun OfflineLayer.captured() {
        store.people.keep(accountKey(STATUS_SESSION), STATUS_PERSON)
        val capture =
            InboxCapture(text = "Receipt", day = CalendarDay(2026, 11, 23), time = "10:00", typeId = null, file = null)
        captures.add(STATUS_SESSION, capture)
    }

    /** How many changes wait and how many a sign-out would delete, once everything under way ended. */
    private suspend fun TestScope.counts(layer: OfflineLayer): Pair<Int, Int> {
        runCurrent()
        return layer.status.first().let { it.waiting to it.lostOnSignOut }
    }

    @Test fun `the status is offline while requests get no answer and online once one is answered`() = runTest {
        val layer = layer()
        assertEquals(OfflineStatus(offline = false, waiting = 0, failed = 0), layer.status.first())
        layer.observed(STATUS_NO_ANSWER)
        assertEquals(OfflineStatus(offline = true, waiting = 0, failed = 0), layer.status.first())
        layer.observed(ApiResponse.Success(200, "{}"))
        assertEquals(OfflineStatus(offline = false, waiting = 0, failed = 0), layer.status.first())
    }

    @Test fun `the status counts the changes that wait and those refused until they are forgotten`() = runTest {
        val layer = layer()
        layer.queued()
        runCurrent()
        assertEquals(OfflineStatus(offline = true, waiting = 1, failed = 0, lostOnSignOut = 1), layer.status.first())

        sender.answer = ApiResponse.Failure(FailureKind.REJECTED, 400)
        layer.connected()
        runCurrent()
        val refused = layer.status.first()
        assertEquals(1, refused.failed)
        assertEquals(listOf(ChangeKind.DELETED to FailureKind.REJECTED), refused.refused.map { it.kind to it.reason })

        layer.forgetFailures()
        assertEquals(OfflineStatus(offline = false, waiting = 0, failed = 0), layer.status.first())
    }

    @Test fun `a change sent once the connection is back leaves nothing waiting`() = runTest {
        val layer = layer()
        layer.queued()
        sender.answer = ApiResponse.Success(204, "")
        layer.connected()
        runCurrent()
        assertEquals(OfflineStatus(offline = false, waiting = 0, failed = 0), layer.status.first())
    }

    @Test fun `ending the session leaves nothing waiting and nothing refused`() = runTest {
        val layer = layer()
        layer.queued()
        runCurrent()
        layer.clear()
        assertEquals(OfflineStatus(offline = true, waiting = 0, failed = 0), layer.status.first())
    }

    @Test fun `a page with an unsent text is one change a sign-out deletes until the server took it`() = runTest {
        for (space in listOf(null, SPACE_A)) {
            sender.answer = STATUS_NO_ANSWER
            val layer = layer()
            layer.typed("p1", space = space)
            assertEquals(0 to 1, counts(layer), "first save in $space")
            layer.typed("p1", "Mine too", space)
            assertEquals(0 to 1, counts(layer), "second save in $space")

            sender.answer = STATUS_SAVED
            layer.connected()
            assertEquals(0 to 0, counts(layer), "taken in $space")
        }
    }

    @Test fun `a sign-out deletes the pages and the queued changes but not the captures`() = runTest {
        val layer = layer()
        layer.captured()
        assertEquals(1 to 0, counts(layer))
        layer.typed("p1")
        layer.queued()
        assertEquals(2 to 2, counts(layer))
    }

    @Test fun `a page that moves to another tenant stays one change`() = runTest {
        val layer = layer()
        layer.typed("p1", space = SPACE_A)
        layer.itemMoved(sender.account(), "p1", from = SPACE_A, to = null)
        assertEquals(0 to 1, counts(layer))
    }

    @Test fun `after a restart the unsent pages are counted before anything is written`() = runTest {
        layer().run {
            typed("p1")
            typed("p2", space = SPACE_A)
        }
        runCurrent()
        assertEquals(0 to 2, counts(layer()))
    }

    @Test fun `a page file that cannot be written counts for what it holds`() = runTest {
        val layer = layer()
        val file = "${layer.store.root}/${sender.account()}/pages/${keptFileName(null, "p1")}"
        // A directory that is not empty in place of the file: nothing can be written there.
        assertTrue(writeCacheFile("$file/inside", ""))
        layer.typed("p1")
        assertEquals(0 to 0, counts(layer), "a text that reached no file")
        deleteCachePath(file)
        layer.typed("p1")
        assertEquals(0 to 1, counts(layer), "written once there is room")

        val held = assertNotNull(readCacheFile(file))
        val taken = KeptPage("p1", "Mine", "\"v2\"", null)
        deleteCachePath(file)
        assertTrue(writeCacheFile("$file/inside", ""))
        layer.store.pages.keep(sender.account(), taken)
        deleteCachePath(file)
        assertTrue(writeCacheFile(file, held))
        assertEquals(0 to 1, counts(layer), "a text that could not be taken out of its file")
        layer.store.pages.keep(sender.account(), taken)
        assertEquals(0 to 0, counts(layer), "taken out once there is room")
    }

    @Test fun `the next person after a sign-out has nothing to lose`() = runTest {
        val layer = layer()
        layer.typed("p1")
        assertEquals(0 to 1, counts(layer))
        layer.clear()
        assertEquals(0 to 0, counts(layer))

        sender.signedIn = STATUS_NEXT_SESSION
        layer.store.people.keep(accountKey(STATUS_NEXT_SESSION), STATUS_PERSON.copy(id = "u2"))
        layer.writes.replaySoon()
        assertEquals(0 to 0, counts(layer))
    }

    @Test fun `a text that leaves its page is not one a sign-out deletes any more`() = runTest {
        val leaves: Map<String, suspend (OfflineLayer) -> Unit> = mapOf(
            "refused for a viewer" to {
                sender.read = STATUS_READ
                sender.answer = STATUS_VIEWER
            },
            "the item is gone" to { sender.answer = STATUS_GONE },
            "the space is lost" to { it.forgetSpaces(sender.account(), setOf(SPACE_A)) },
        )
        for ((name, leave) in leaves) {
            sender.read = null
            sender.answer = STATUS_NO_ANSWER
            val layer = layer()
            layer.typed("p1", space = SPACE_A)
            assertEquals(0 to 1, counts(layer), name)
            leave(layer)
            layer.connected()
            assertEquals(0 to 0, counts(layer), name)
            assertEquals("Mine", layer.status.first().refused.single().text, name)
            layer.forgetFailures()
        }
    }
}
