package cz.alldots.app.data

import cz.alldots.app.core.StoredSession
import io.ktor.http.HttpMethod
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlin.time.TestTimeSource

private val SESSION = StoredSession("https://s.example", "tok")

private fun answered(body: String) = ApiResponse.Success(200, body, "\"$body\"")

class KeptChangeTest {
    private val itemRead = ApiRequest(HttpMethod.Get, "/api/items/t1")
    private val otherItemRead = ApiRequest(HttpMethod.Get, "/api/items/t2")
    private val tasksQuery = ApiRequest(HttpMethod.Post, "/api/databases/db-tasks/query", body = "{}")
    private val overview = ApiRequest(HttpMethod.Get, "/api/overview")

    @Test fun `each frame names what it changed or changes everything`() {
        val cases = listOf(
            null to KeptChange.Everything,
            SyncFrame.AppModulesChanged to KeptChange.Everything,
            SyncFrame.ApprovalsChanged to KeptChange.Everything,
            SyncFrame.DatabaseChanged("db") to KeptChange.Everything,
            SyncFrame.DatabaseChanged("db", "i") to KeptChange.Naming(setOf("db", "i")),
            SyncFrame.PageChanged("i") to KeptChange.Naming(setOf("i")),
            SyncFrame.MailThreadChanged("th") to KeptChange.Naming(setOf("th")),
            SyncFrame.Notified("calendar_invitation") to KeptChange.Naming(emptySet()),
            SyncFrame.SummaryChanged to KeptChange.Naming(emptySet()),
        )
        cases.forEach { (frame, change) -> assertEquals(change, frame.keptChange(), "$frame") }
    }

    @Test fun `a catch-up names what its changes name unless one of them cannot be told`() {
        val named = listOf(
            SyncChangeDto("item", databaseId = "db", itemId = "i"),
            SyncChangeDto("doc", itemId = "p"),
            SyncChangeDto("notifications"),
            SyncChangeDto("approvalRequest", approvalRequestId = "a"),
        )
        assertEquals(KeptChange.Naming(setOf("db", "i", "p", "a")), keptChangeOf(named))
        assertEquals(KeptChange.Naming(emptySet()), keptChangeOf(emptyList()))
        listOf(
            SyncChangeDto("relation", databaseId = "db", itemId = "i"),
            SyncChangeDto("schema", databaseId = "db"),
            SyncChangeDto("appModules"),
            SyncChangeDto("item", databaseId = "db"),
            SyncChangeDto("aScopeOfALaterServer", itemId = "i"),
        ).forEach { unnamed -> assertEquals(KeptChange.Everything, keptChangeOf(named + unnamed), unnamed.scope) }
    }

    @Test fun `a named change affects the reads it names and every read that sums up many items`() = runTest {
        val change = KeptChange.Naming(setOf("t1"))
        val noBody: suspend () -> String? = { null }
        assertTrue(change.affects(itemRead.key(), noBody))
        assertFalse(change.affects(otherItemRead.key(), noBody))
        assertFalse(change.affects(tasksQuery.key(), noBody))
        assertTrue(change.affects(tasksQuery.key()) { """{"items":[{"id":"t1"}]}""" })
        assertTrue(change.affects(overview.key(), noBody))
        assertTrue(KeptChange.Naming(emptySet()).affects(overview.key(), noBody))
        assertTrue(KeptChange.Naming(setOf("db-tasks")).affects(tasksQuery.key(), noBody))
        assertTrue(KeptChange.Everything.affects(otherItemRead.key(), noBody))
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class TargetedStalenessTest {
    private val directory = newTestDirectory()
    private val time = TestTimeSource()
    private val itemRead = ApiRequest(HttpMethod.Get, "/api/items/t1")
    private val otherItemRead = ApiRequest(HttpMethod.Get, "/api/items/t2")
    private val overview = ApiRequest(HttpMethod.Get, "/api/overview")
    private var sent = 0

    private fun TestScope.layer() =
        OfflineLayer(OfflineStore(directory, StandardTestDispatcher(testScheduler)), backgroundScope, time)

    private suspend fun OfflineLayer.read(request: ApiRequest, body: String = "a"): ApiResponse =
        read(SESSION, request) {
            sent += 1
            answered(body)
        }

    @Test fun `a frame that names an item leaves the other kept answers fresh`() = runTest {
        val layer = layer()
        listOf(itemRead, otherItemRead, overview).forEach { layer.read(it) }
        layer.frameArrived(SyncFrame.DatabaseChanged("db-tasks", "t1").keptChange())
        runCurrent()
        val before = sent
        layer.read(otherItemRead)
        assertEquals(before, sent)
        layer.read(itemRead)
        layer.read(overview)
        runCurrent()
        assertEquals(before + 2, sent)
    }

    @Test fun `a connect whose catch-up names an item leaves the other kept answers fresh`() = runTest {
        val layer = layer()
        listOf(itemRead, otherItemRead).forEach { layer.read(it) }
        layer.connected(keptChangeOf(listOf(SyncChangeDto("item", databaseId = "db-tasks", itemId = "t1"))))
        runCurrent()
        val before = sent
        layer.read(otherItemRead)
        layer.read(itemRead)
        runCurrent()
        assertEquals(before + 1, sent)
    }

    @Test fun `an answer whose request went out before a named change is not fresh`() = runTest {
        val layer = layer()
        val release = CompletableDeferred<Unit>()
        val first = async {
            layer.read(SESSION, otherItemRead) {
                sent += 1
                release.await()
                answered("a")
            }
        }
        runCurrent()
        layer.frameArrived(KeptChange.Naming(setOf("t1")))
        release.complete(Unit)
        first.await()
        layer.read(otherItemRead, "b")
        runCurrent()
        assertEquals(2, sent)
    }
}
