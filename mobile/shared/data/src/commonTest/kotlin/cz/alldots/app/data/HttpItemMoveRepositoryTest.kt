package cz.alldots.app.data

import cz.alldots.app.core.BlockingEvent
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.ItemMoveRefusal
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.ItemMoveOutcome
import cz.alldots.app.domain.ItemMovePreview
import cz.alldots.app.domain.ItemMoveResult
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockEngineConfig
import io.ktor.client.engine.mock.toByteArray
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.launchIn
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

private const val MOVED = """{"item":{"id":"i1"}}"""
private const val TRANSFER = """{"transfer":{"id":"tr1","state":"preparing"}}"""
private const val CONTENTS = """{"shared":{"subprojects":1,"tasks":2,"pages":3,"files":4,"fileBytes":5,
    "events":6,"recordings":7,"transcripts":8,"databases":9,"heartbeats":10,"mailThreads":11,"lockedEvents":12,
    "hasAgentInstructions":true},"copied":{"people":1,"companies":2,"healthRecords":3},
    "staysYours":{"links":[],"trashedItems":1,"hasOlderPageVersions":false,"agentRuns":2,"mcpTools":3},
    "notShared":{"sharedSubprojects":[]},"connectedCalendarEvents":4}"""

@OptIn(ExperimentalCoroutinesApi::class)
class HttpItemMoveRepositoryTest {
    private val tenants = ItemTenants()

    private class Moves(recorder: Recorder, tenants: ItemTenants) {
        val inSpaces = mutableMapOf<String, AuthenticatedApi>()
        val api: (Tenant) -> AuthenticatedApi = { tenant ->
            if (tenant is Tenant.Space) inSpaces.getOrPut(tenant.id) { recorder.api.inSpace(tenant.id) }
            else recorder.api
        }
        val repository = HttpItemMoveRepository(api, tenants)
    }

    private fun moves(recorder: Recorder) = Moves(recorder, tenants)

    private fun Recorder.sent() = requests.mapIndexed { index, request ->
        "${request.method.value} ${request.url.encodedPath} ${bodies[index].decodeToString()}"
    }

    @Test fun `a preview and a move go to the tenant that holds the item`() = runTest {
        val cases = listOf(
            Triple(Tenant.Personal, "p1", ""),
            Triple(Tenant.Space(SPACE_A), "p1", "/api/spaces/$SPACE_A"),
            Triple(Tenant.Space(SPACE_A), null, "/api/spaces/$SPACE_A"),
        )
        cases.forEach { (from, projectId, prefix) ->
            val recorder = Recorder { request ->
                val dry = request.body.toByteArray().decodeToString().contains("dryRun")
                json(if (dry) """{"preview":{"changesAudience":true,"contents":$CONTENTS}}""" else MOVED)
            }
            val repository = moves(recorder).repository
            val id = projectId?.let { "\"$it\"" } ?: "null"
            val path = "POST $prefix/api/items/i1/move-to-project"

            repository.preview("i1", from, projectId)
            repository.move("i1", from, projectId, Tenant.Personal)

            assertEquals(
                listOf("""$path {"projectId":$id,"dryRun":true}""", """$path {"projectId":$id}"""),
                recorder.sent(),
            )
        }
    }

    @Test fun `a preview carries the contents or none`() = runTest {
        val cases = listOf(
            """{"preview":{"changesAudience":false}}""" to false,
            """{"preview":{"changesAudience":true,"contents":$CONTENTS}}""" to true,
        )
        cases.forEach { (body, withContents) ->
            val answer = moves(Recorder { json(body) }).repository.preview("i1", Tenant.Personal, "p1")

            val preview = assertIs<ItemMoveOutcome.Done<ItemMovePreview>>(
                assertIs<RepositoryResult.Content<ItemMoveOutcome<ItemMovePreview>>>(answer).value,
            ).value
            assertEquals(withContents, preview.changesAudience)
            assertEquals(withContents, preview.contents != null)
        }
    }

    @Test fun `a moved item is learned in its new tenant and both buses emit and a prepared one is not`() = runTest {
        val cases = listOf(
            Triple(HttpStatusCode.OK, MOVED, true),
            Triple(HttpStatusCode.Accepted, TRANSFER, false),
        )
        cases.forEach { (status, body, moved) ->
            val to = Tenant.Space(SPACE_B)
            val moves = moves(Recorder { json(body, status) })
            var fromChanges = 0
            var toChanges = 0
            val named = mutableListOf<Tenant>()
            val scope = UnconfinedTestDispatcher(testScheduler)
            val jobs = listOf(
                moves.api(Tenant.Personal).changes.events.onEach {
                    fromChanges++
                    named += tenants.of("i-$status")
                }.launchIn(TestScope(scope)),
                moves.api(to).changes.events.onEach { toChanges++ }.launchIn(TestScope(scope)),
            )
            val item = "i-$status"

            val answer = moves.repository.move(item, Tenant.Personal, "p1", to)

            val expected = if (moved) ItemMoveResult.Moved else ItemMoveResult.Preparing("tr1")
            assertEquals(RepositoryResult.Content(ItemMoveOutcome.Done(expected)), answer)
            assertEquals(if (moved) 2 else 1, fromChanges)
            assertEquals(if (moved) 1 else 0, toChanges)
            assertEquals(if (moved) to else Tenant.Personal, tenants.of(item))
            // The last thing a screen of `from` hears comes when the registry already names the new tenant.
            assertEquals(if (moved) to else Tenant.Personal, named.last())
            jobs.forEach { it.cancel() }
        }
    }

    @Test fun `a preview announces nothing and leaves a kept answer fresh`() = runTest {
        val sent = mutableListOf<String>()
        val config = MockEngineConfig().apply {
            dispatcher = StandardTestDispatcher(testScheduler)
            addHandler { request ->
                sent += "${request.method.value} ${request.url.encodedPath}"
                json("""{"preview":{"changesAudience":false}}""")
            }
        }
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        val store = OfflineStore(newTestDirectory(), StandardTestDispatcher(testScheduler))
        val layer = OfflineLayer(store, backgroundScope)
        val api = AuthenticatedApi(ApiClient(MockEngine(config)), storage, offline = layer) {}
        var changes = 0
        val job = api.changes.events.onEach { changes++ }.launchIn(TestScope(UnconfinedTestDispatcher(testScheduler)))
        api.send(HttpMethod.Get, "/api/databases")

        HttpItemMoveRepository({ api }, tenants).preview("i1", Tenant.Personal, "p1")
        api.send(HttpMethod.Get, "/api/databases")
        runCurrent()

        assertEquals(0, changes)
        assertEquals(listOf("GET /api/databases", "POST /api/items/i1/move-to-project"), sent)
        job.cancel()
    }

    @Test fun `every refusal has its value and any other code is rejected`() = runTest {
        val cases = listOf(
            Triple(404, "not_found", ItemMoveRefusal.NOT_FOUND),
            Triple(403, "space_read_only", ItemMoveRefusal.READ_ONLY),
            Triple(403, "space_owner_required", ItemMoveRefusal.OWNER_REQUIRED),
            Triple(409, "project_shared", ItemMoveRefusal.PROJECT_SHARED),
            Triple(409, "project_transfer_running", ItemMoveRefusal.TRANSFER_RUNNING),
            Triple(409, "item_not_shareable", null),
            Triple(400, "something_new", null),
        )
        cases.forEach { (status, code, refusal) ->
            val recorder = Recorder { json("""{"error":{"code":"$code"}}""", HttpStatusCode.fromValue(status)) }
            val repository = moves(recorder).repository
            val expected: RepositoryResult<ItemMoveOutcome<Nothing>> = refusal
                ?.let { RepositoryResult.Content(ItemMoveOutcome.Refused(it)) }
                ?: RepositoryResult.Failure(FailureKind.REJECTED)

            assertEquals(expected, repository.preview("i1", Tenant.Personal, "p1"), code)
            assertEquals(expected, repository.move("i1", Tenant.Personal, "p1", Tenant.Personal), code)
        }
    }

    @Test fun `a read-only refusal of a move reads the role of the source space again`() = runTest {
        val recorder = Recorder { request ->
            if (request.url.encodedPath == "/api/spaces") {
                json(
                    """{"spaces":[{"id":"$SPACE_A","role":"editor","timezone":"UTC","name":"S","locale":"en",""" +
                        """"project":{"id":"p-$SPACE_A","name":"S"}}]}"""
                )
            } else {
                json("""{"error":{"code":"space_read_only"}}""", HttpStatusCode.Forbidden)
            }
        }
        recorder.api.spaces.refresh()
        val moves = moves(recorder)
        val access = moves.api(Tenant.Space(SPACE_A)).spaceAccess(SPACE_A)

        moves.repository.move("i1", Tenant.Space(SPACE_A), "p1", Tenant.Space(SPACE_B))

        assertEquals(false, access.readOnly.value)
    }

    @Test fun `a waiting change goes out before the move and without a connection nothing is sent or queued`() =
        runTest {
            val directory = newTestDirectory()
            var online = false
            val sent = mutableListOf<String>()
            val config = MockEngineConfig().apply {
                dispatcher = StandardTestDispatcher(testScheduler)
                addHandler { request ->
                    check(online) { "no network" }
                    sent += "${request.method.value} ${request.url.encodedPath}"
                    json(MOVED)
                }
            }
            val engine = MockEngine(config)
            val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
            val layer = OfflineLayer(OfflineStore(directory, StandardTestDispatcher(testScheduler)), backgroundScope)
            val api = AuthenticatedApi(ApiClient(engine), storage, offline = layer) {}
            val repository = HttpItemMoveRepository({ api }, tenants)
            api.send(HttpMethod.Patch, "/api/items/other", body = """{"properties":{"name":"A"}}""")
            runCurrent()

            val offline = repository.move("i1", Tenant.Personal, "p1", Tenant.Personal)
            runCurrent()

            assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), offline)
            assertTrue(sent.isEmpty())

            online = true
            repository.move("i1", Tenant.Personal, "p1", Tenant.Personal)
            runCurrent()

            assertEquals(
                listOf("PATCH /api/items/other", "POST /api/items/i1/move-to-project"),
                sent,
            )
        }

    @Test fun `an item kept by its events is refused with them, for a preview and a move`() = runTest {
        val events = """[{"id":"e1","name":"Kotel","date":"2027-03-14","account":null}]"""
        val read = listOf(BlockingEvent("e1", "Kotel", "2027-03-14", null))
        listOf(
            "eventsNotSaved" to ItemMoveRefusal.EVENTS_NOT_SAVED,
            "calendarSignIn" to ItemMoveRefusal.CALENDAR_SIGN_IN,
        ).forEach { (reason, refusal) ->
            val body = """{"error":{"code":"item_not_shareable","details":{"reason":"$reason","events":$events}}}"""
            val repository = moves(Recorder { json(body, HttpStatusCode.Conflict) }).repository
            val expected = RepositoryResult.Content(ItemMoveOutcome.Refused(refusal, read))
            assertEquals(expected, repository.preview("i1", Tenant.Personal, "p1"), reason)
            assertEquals(expected, repository.move("i1", Tenant.Personal, "p1", Tenant.Space("s1")), reason)
        }
        val body = """{"error":{"code":"item_not_shareable","details":{"reason":null,"events":[]}}}"""
        val repository = moves(Recorder { json(body, HttpStatusCode.Conflict) }).repository
        assertEquals(
            RepositoryResult.Failure(FailureKind.REJECTED),
            repository.preview("i1", Tenant.Personal, "p1"),
        )
    }
}
