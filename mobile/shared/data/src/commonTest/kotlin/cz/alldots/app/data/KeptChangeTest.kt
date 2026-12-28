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
            SyncFrame.SpacesChanged to KeptChange.Everything,
            SyncFrame.DocMoved("i", MovedTo(null)) to KeptChange.Naming(setOf("i")),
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

class SpaceKeptChangeTest {
    private val noBody: suspend () -> String? = { null }
    private val personal = ApiRequest(HttpMethod.Get, "/api/items/t1")
    private val inA = personal.copy(space = SPACE_A)
    private val inB = personal.copy(space = SPACE_B)
    private val query = ApiRequest(HttpMethod.Post, "/api/databases/db/query", body = "{}")

    @Test fun `a frame of a space changes that space only and a frame without one is unchanged`() {
        val named = KeptChange.Naming(setOf("db", "i"))
        assertEquals(named, SyncFrame.DatabaseChanged("db", "i").keptChange())
        assertEquals(named, SyncFrame.DatabaseChanged("db", "i").keptChange(null))
        assertEquals(KeptChange.InSpace(SPACE_A, named), SyncFrame.DatabaseChanged("db", "i").keptChange(SPACE_A))
        val unread: SyncFrame? = null
        assertEquals(KeptChange.InSpace(SPACE_A, KeptChange.Everything), unread.keptChange(SPACE_A))
        assertEquals(
            KeptChange.InSpace(SPACE_B, KeptChange.Naming(setOf("db", "i"))),
            keptChangeOf(listOf(SyncChangeDto("item", databaseId = "db", itemId = "i")), SPACE_B),
        )
        assertEquals(
            KeptChange.InSpace(SPACE_B, KeptChange.Everything),
            keptChangeOf(listOf(SyncChangeDto("schema", databaseId = "db")), SPACE_B),
        )
    }

    @Test fun `a spaces frame changes every tenant and a moved page only the one it left`() {
        assertEquals(KeptChange.Everything, SyncFrame.SpacesChanged.keptChange(SPACE_A))
        assertEquals(
            KeptChange.InSpace(SPACE_A, KeptChange.Naming(setOf("i"))),
            SyncFrame.DocMoved("i", MovedTo(SPACE_B)).keptChange(SPACE_A),
        )
    }

    @Test fun `a change of a space affects the answers of that space and no other tenant`() = runTest {
        val cases = listOf(
            KeptChange.InSpace(SPACE_A, KeptChange.Naming(setOf("t1"))) to Triple(false, true, false),
            KeptChange.InSpace(SPACE_A, KeptChange.Everything) to Triple(false, true, false),
            KeptChange.InSpace(SPACE_A, KeptChange.Naming(setOf("other"))) to Triple(false, false, false),
            KeptChange.Naming(setOf("t1")) to Triple(true, false, false),
            KeptChange.Everything to Triple(true, true, true),
        )
        cases.forEach { (change, affected) ->
            val reads = listOf(personal, inA, inB)
            val affects = reads.map { change.affects(it.key(), noBody) }
            assertEquals(listOf(affected.first, affected.second, affected.third), affects, "$change")
        }
    }

    @Test fun `a named change affects only the page it names in its own tenant`() = runTest {
        val tenants = listOf(null, SPACE_A, SPACE_B)
        val named = KeptChange.Naming(setOf("t1"))
        tenants.forEach { changed ->
            tenants.forEach { read ->
                val page = ApiRequest(HttpMethod.Get, "/api/items/t1/page.md", space = read)
                assertEquals(changed == read, named.inSpace(changed).affects(page.key(), noBody), "$changed of $read")
                val other = page.copy(path = "/api/items/t2/page.md")
                assertFalse(named.inSpace(changed).affects(other.key(), noBody), "another page of $read")
            }
        }
    }

    @Test fun `a key that is not JSON or names no path is affected by every change`() = runTest {
        val changes = listOf(
            KeptChange.Everything,
            KeptChange.Naming(setOf("t1")),
            KeptChange.Naming(emptySet()),
            KeptChange.InSpace(SPACE_A, KeptChange.Naming(setOf("t1"))),
            KeptChange.InSpace(SPACE_A, KeptChange.Everything),
        )
        listOf("page.md\n$SPACE_B\nt2", "", "{}", "[]", """["GET",{}]""").forEach { key ->
            changes.forEach { change -> assertTrue(change.affects(key, noBody), "$change of <$key>") }
        }
    }

    @Test fun `a change of a space reaches its members list, which is asked of the personal tenant`() = runTest {
        val members = ApiRequest(HttpMethod.Get, "/api/spaces/$SPACE_A/members").key()
        listOf(KeptChange.Everything, KeptChange.Naming(setOf("t1")), KeptChange.Naming(emptySet())).forEach { change ->
            assertTrue(change.inSpace(SPACE_A).affects(members, noBody), "$change")
            assertFalse(change.inSpace(SPACE_B).affects(members, noBody), "$change of another space")
            assertTrue(change.affects(members, noBody), "a personal $change")
        }
    }

    @Test fun `a change of a space that names a database reaches its queries of that space`() = runTest {
        val change = KeptChange.InSpace(SPACE_A, KeptChange.Naming(setOf("db")))
        assertTrue(change.affects(query.copy(space = SPACE_A).key(), noBody))
        assertFalse(change.affects(query.key(), noBody))
        assertFalse(change.affects(query.copy(space = SPACE_B).key(), noBody))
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
