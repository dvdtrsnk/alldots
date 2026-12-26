package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.EventMergeOutcome
import cz.alldots.app.domain.EventShareOutcome
import cz.alldots.app.domain.InboxCard
import cz.alldots.app.domain.InboxCardKind
import cz.alldots.app.domain.InboxCardStatus
import cz.alldots.app.domain.InboxOutcome
import cz.alldots.app.domain.InboxSpaceConfirmation
import cz.alldots.app.domain.InboxSpaceProject
import cz.alldots.app.domain.InboxSpaceReopening
import cz.alldots.app.domain.MailSpaceItemRef
import cz.alldots.app.domain.MailSpaceOutcome
import cz.alldots.app.domain.MailSpaceProject
import cz.alldots.app.domain.MailSpaceTask
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedEvent
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockEngineConfig
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

private const val RENAME = "PATCH /api/items/e1"
private const val ATTACH = "POST /api/events/e1/attach-to-space"
private const val ACCEPT = "POST /api/calendar/merge-proposals/m1/accept"
private const val MAIL_LINK = "/api/mail/threads/th1/space-project"
private const val MAIL_TASK = "POST /api/mail/threads/th1/space-tasks"
private const val MAIL_COPY = "POST /api/mail/messages/m1/attachments/a1/copy-to-space"
private const val SPACE_EVENT = """{"spaceId":"s1","eventId":"space-e1"}"""

/** A queued route the device does not show from the queue, so it is sent directly while online. */
private const val HOST_EVENT = "/api/tasks/t1/host-events/e1"

@OptIn(ExperimentalCoroutinesApi::class)
class AuthenticatedApiOfflineTest {
    private val directory = newTestDirectory()
    private val requests = mutableListOf<String>()
    private var reachable = true
    private var writeStatus = HttpStatusCode.OK

    /** The answers of requests by `METHOD path` that differ from the default one, `200` with [writeStatus] for writes. */
    private val answers = mutableMapOf<String, Pair<HttpStatusCode, String>>()

    private fun TestScope.api(offline: OfflineLayer? = layer()): AuthenticatedApi {
        val config = MockEngineConfig()
        // The engine answers on the test's own dispatcher, so what waits for an answer waits in the test's time.
        config.dispatcher = StandardTestDispatcher(testScheduler)
        config.addHandler { request ->
            if (!reachable) error("no network")
            val call = "${request.method.value} ${request.url.encodedPath}"
            requests += call
            val writes = request.method == HttpMethod.Put || request.method == HttpMethod.Patch
            val (status, body) = answers[call]
                ?: ((if (writes) writeStatus else HttpStatusCode.OK) to """{"n":${requests.size}}""")
            respond(body, status, headersOf("ETag", "\"v${requests.size}\""))
        }
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        return AuthenticatedApi(ApiClient(MockEngine(config)), storage, offline = offline) {}
    }

    private fun TestScope.layer() =
        OfflineLayer(OfflineStore(directory, StandardTestDispatcher(testScheduler)), backgroundScope)

    private fun count(route: String) = requests.count { it == route }

    private fun nameOf(body: String): String? =
        (Json.parseToJsonElement(body).jsonObject["properties"]?.jsonObject?.get("name"))?.jsonPrimitive?.content

    @Test fun `a read of the offline set is answered from the device while nothing changed`() = runTest {
        val api = api()
        val first = api.send(HttpMethod.Get, "/api/overview")
        val second = api.send(HttpMethod.Get, "/api/overview")
        assertEquals(first, second)
        assertEquals(1, count("GET /api/overview"))
        assertEquals("\"v1\"", assertIs<ApiResponse.Success>(second).etag)
    }

    @Test fun `every read of the offline set is kept`() = runTest {
        val api = api()
        val reads = listOf(
            HttpMethod.Get to "/api/schema",
            HttpMethod.Get to "/api/databases",
            HttpMethod.Get to "/api/items/i1",
            HttpMethod.Get to "/api/items/i1/related",
            HttpMethod.Get to "/api/items/i1/page",
            HttpMethod.Get to "/api/calendar/timeline",
            HttpMethod.Get to "/api/calendar/agenda",
            HttpMethod.Get to "/api/badge-counts",
            HttpMethod.Get to "/api/notification-preferences",
            HttpMethod.Get to "/api/app-modules",
            HttpMethod.Get to "/api/journal/periods/day/2026-11-23",
            HttpMethod.Get to "/api/overview",
            HttpMethod.Get to "/api/sleep/nights",
            HttpMethod.Get to "/api/inbox/cards",
            HttpMethod.Get to "/api/inbox/cards/count",
            HttpMethod.Get to "/api/inbox-types",
            HttpMethod.Get to "/api/spaces",
            HttpMethod.Get to "/api/spaces/s1/members",
            HttpMethod.Get to "/api/space-invitations",
            HttpMethod.Post to "/api/databases/d1/query",
            HttpMethod.Post to "/api/databases/d1/facets",
        )
        reads.forEach { (method, path) -> api.send(method, path, body = "{}".takeIf { method == HttpMethod.Post }) }
        reads.forEach { (method, path) -> api.send(method, path, body = "{}".takeIf { method == HttpMethod.Post }) }
        assertEquals(reads.size, requests.size)
    }

    @Test fun `a read outside the offline set always goes to the server`() = runTest {
        val api = api()
        listOf("/api/mail/threads", "/api/search", "/api/items/i1/page.md", "/api/auth/session").forEach { path ->
            api.send(HttpMethod.Get, path)
            api.send(HttpMethod.Get, path)
            assertEquals(2, count("GET $path"), path)
        }
        api.send(HttpMethod.Post, "/api/items/count", body = "{}")
        api.send(HttpMethod.Post, "/api/items/count", body = "{}")
        assertEquals(2, count("POST /api/items/count"))
    }

    @Test fun `a successful write sent directly makes the kept reads stale`() = runTest {
        val api = api()
        api.send(HttpMethod.Get, "/api/overview")
        api.send(HttpMethod.Put, HOST_EVENT, body = "{}")
        api.send(HttpMethod.Get, "/api/overview")
        assertEquals(2, count("GET /api/overview"))
    }

    @Test fun `a read kept on disk by an earlier process waits for the server after a write`() = runTest {
        api(layer()).send(HttpMethod.Get, "/api/overview")
        val api = api(layer())
        api.send(HttpMethod.Put, HOST_EVENT, body = "{}")
        api.send(HttpMethod.Get, "/api/overview")
        assertEquals(2, count("GET /api/overview"))
    }

    @Test fun `the preview of a mail link leaves the kept reads as they are, answered or refused`() = runTest {
        val api = api()
        api.send(HttpMethod.Get, "/api/overview")
        for (status in listOf(HttpStatusCode.OK, HttpStatusCode.BadRequest)) {
            writeStatus = status

            HttpMailSpaceRepository(api).preview("t1", MailSpaceProject("s1", "p1"))
            api.send(HttpMethod.Get, "/api/overview")

            assertEquals(1, count("GET /api/overview"), "$status")
        }
        assertEquals(2, count("PUT /api/mail/threads/t1/space-project"))
    }

    @Test fun `the preview of a mail link goes out after the changes that wait`() = runTest {
        val api = api()
        reachable = false
        rename(api)
        runCurrent()
        reachable = true

        HttpMailSpaceRepository(api).preview("th1", spaceProject)

        assertEquals(listOf(RENAME, "PUT $MAIL_LINK"), requests)
    }

    @Test fun `a write sent directly and refused for a stale version makes the kept reads stale`() = runTest {
        val api = api()
        api.send(HttpMethod.Get, "/api/items/i1")
        writeStatus = HttpStatusCode.Conflict
        api.send(HttpMethod.Put, HOST_EVENT, body = "{}")
        api.send(HttpMethod.Get, "/api/items/i1")
        assertEquals(2, count("GET /api/items/i1"))
    }

    @Test fun `a change the device shows is answered at once without waiting for the server`() = runTest {
        val api = api()
        api.send(HttpMethod.Get, "/api/items/i1")
        val answer = api.send(HttpMethod.Patch, "/api/items/i1", body = """{"properties":{"name":"A"}}""")
        assertEquals(0, count("PATCH /api/items/i1"))
        assertEquals("A", (assertIs<ApiResponse.Success>(answer).body).let(::nameOf))
    }

    @Test fun `a read outside the offline set waits until the queued writes reached the server`() = runTest {
        val api = api()
        api.send(HttpMethod.Patch, "/api/items/i1", body = """{"properties":{"name":"A"}}""")
        api.send(HttpMethod.Get, "/api/mail/threads")
        assertEquals(listOf("PATCH /api/items/i1", "GET /api/mail/threads"), requests)
    }

    @Test fun `saving the text of a page makes the kept reads stale`() = runTest {
        val api = api()
        api.send(HttpMethod.Get, "/api/journal/periods/day/2026-11-23")
        api.send(HttpMethod.Put, "/api/items/i1/page.md", body = "# x")
        api.send(HttpMethod.Get, "/api/journal/periods/day/2026-11-23")
        assertEquals(2, count("GET /api/journal/periods/day/2026-11-23"))
    }

    @Test fun `the history upload of a mailbox leaves the kept reads fresh`() = runTest {
        val api = api()
        api.send(HttpMethod.Get, "/api/overview")
        api.send(HttpMethod.Post, "/api/mail/mailboxes/m1/history-index", body = "{}")
        api.send(HttpMethod.Get, "/api/overview")
        assertEquals(1, count("GET /api/overview"))
    }

    @Test fun `an upload that changes what the screens show makes the kept reads read again`() = runTest {
        val api = api()
        val audio = RawBody("audio/m4a", byteArrayOf(1))
        api.send(HttpMethod.Get, "/api/transcripts")
        api.upload("/api/blobs", audio, emptyList())
        api.send(HttpMethod.Get, "/api/transcripts")
        assertEquals(1, count("GET /api/transcripts"))

        api.upload("/api/recordings", audio, emptyList())
        api.send(HttpMethod.Get, "/api/transcripts")
        assertEquals(2, count("GET /api/transcripts"))
    }

    @Test fun `without a connection a kept read answers and a read never kept fails`() = runTest {
        val api = api()
        val kept = api.send(HttpMethod.Get, "/api/overview")
        api.send(HttpMethod.Patch, "/api/items/i1", body = "{}")
        reachable = false
        assertEquals(kept, api.send(HttpMethod.Get, "/api/overview"))
        assertEquals(ApiResponse.Failure(FailureKind.UNAVAILABLE, null), api.send(HttpMethod.Get, "/api/schema"))
    }

    @Test fun `a request outside the offline set without an answer makes kept reads answer at once`() = runTest {
        val api = api()
        val kept = api.send(HttpMethod.Get, "/api/overview")
        api.send(HttpMethod.Patch, "/api/items/i1", body = "{}")
        reachable = false
        api.send(HttpMethod.Get, "/api/mail/threads")
        reachable = true
        assertEquals(kept, api.send(HttpMethod.Get, "/api/overview"))
        assertEquals(1, count("GET /api/overview"))
    }

    @Test fun `a switch of an app module made here removes every kept answer and is counted`() = runTest {
        val api = api()
        api.send(HttpMethod.Get, "/api/overview")
        assertEquals(0, api.appModuleSwitches())

        api.send(HttpMethod.Patch, "/api/app-modules", body = """{"modules":{"books":false}}""")

        assertEquals(1, api.appModuleSwitches())
        reachable = false
        assertEquals(ApiResponse.Failure(FailureKind.UNAVAILABLE, null), api.send(HttpMethod.Get, "/api/overview"))
    }

    @Test fun `a switch of an app module that the server refused leaves the kept answers and is not counted`() =
        runTest {
            val api = api()
            val kept = api.send(HttpMethod.Get, "/api/overview")
            writeStatus = HttpStatusCode.Forbidden

            api.send(HttpMethod.Patch, "/api/app-modules", body = """{"modules":{"books":true}}""")

            reachable = false
            assertEquals(kept, api.send(HttpMethod.Get, "/api/overview"))
            assertEquals(0, api.appModuleSwitches())
        }

    @Test fun `a switch of an app module is counted without an offline layer too`() = runTest {
        val api = api(offline = null)
        api.send(HttpMethod.Patch, "/api/app-modules", body = """{"modules":{"books":true}}""")
        api.send(HttpMethod.Get, "/api/app-modules")
        assertEquals(1, api.appModuleSwitches())
    }

    @Test fun `a switch of an app module is counted for every window that shares the offline layer`() = runTest {
        val shared = layer()
        val here = api(shared)
        val other = api(shared)
        assertEquals(0, other.appModuleSwitches())

        here.send(HttpMethod.Patch, "/api/app-modules", body = """{"modules":{"books":true}}""")

        assertEquals(1, here.appModuleSwitches())
        assertEquals(1, other.appModuleSwitches())
        other.appModulesSwitched()
        assertEquals(2, here.appModuleSwitches())
    }

    @Test fun `without an offline layer every read goes to the server and nothing is written`() = runTest {
        val api = api(offline = null)
        api.send(HttpMethod.Get, "/api/overview")
        api.send(HttpMethod.Get, "/api/overview")
        assertEquals(2, count("GET /api/overview"))
        assertTrue(listCacheDirectory(directory).isEmpty())
    }

    /**
     * A write that needs the server's own answer (it moves the event `e1` out of the personal calendar, puts mail into
     * a space, or takes an Inbox card there and back), what it comes to, how it is made and what the server answers it.
     */
    private class Move(
        val request: String,
        val done: Any,
        val answer: String = SPACE_EVENT,
        val make: suspend (AuthenticatedApi) -> RepositoryResult<*>,
    )

    private val spaceProject = MailSpaceProject("s1", "p1")

    private val spaceCard = InboxCard(
        id = "c1",
        kind = InboxCardKind.TASK,
        baseKind = InboxCardKind.TASK,
        status = InboxCardStatus.PROPOSED,
        version = "3",
        origin = null,
        targets = emptyList(),
        envelope = null,
        schema = null,
    )

    private val moves = listOf(
        Move(ATTACH, EventShareOutcome.Shared(SharedEvent("s1", "space-e1"))) { share(it) },
        Move(ACCEPT, EventMergeOutcome.Merged(SharedEvent("s1", "space-e1"))) {
            HttpEventMergeRepository(it).accept("m1")
        },
        Move("PUT $MAIL_LINK", MailSpaceOutcome.Done(Unit)) { HttpMailSpaceRepository(it).link("th1", spaceProject) },
        Move("DELETE $MAIL_LINK", MailSpaceOutcome.Done(Unit)) {
            HttpMailSpaceRepository(it).unlink("th1", spaceProject)
        },
        Move(MAIL_TASK, MailSpaceOutcome.Done(MailSpaceItemRef("s1", "k1")), """{"spaceId":"s1","taskId":"k1"}""") {
            HttpMailSpaceRepository(it).createTask("th1", spaceProject, MailSpaceTask("Call", null, "key-1"))
        },
        Move(
            MAIL_COPY,
            MailSpaceOutcome.Done(MailSpaceItemRef("s1", "f1")),
            """{"spaceId":"s1","fileItemId":"f1"}""",
        ) { HttpMailSpaceRepository(it).copyAttachment("m1", "a1", spaceProject) },
        Move(
            "POST /api/proposals/c1/confirm",
            InboxSpaceConfirmation.Confirmed(InboxOutcome("Call", "tasks", "k1", "s1")),
            """{"results":[{"itemId":"k1","databaseKey":"tasks","label":"Call","role":"primary","spaceId":"s1"}]}""",
        ) { HttpInboxSpaceRepository(it).confirm(spaceCard, InboxSpaceProject("s1", "p1")) },
        Move(
            "POST /api/proposals/c1/reopen",
            InboxSpaceReopening.Reopened(listOf("Plan")),
            """{"keptItems":[{"itemId":"k2","label":"Plan","reason":"spaceNotOwned"}]}""",
        ) { HttpInboxSpaceRepository(it).reopen("c1") },
        Move("POST /api/proposals/c1/reject", Unit, "{}") { HttpInboxSpaceRepository(it).reject(spaceCard) },
    )

    private suspend fun share(api: AuthenticatedApi, event: String = "e1") =
        HttpEventSharingRepository(api).share(event, "s1", null, privateDetails = false)

    private suspend fun rename(api: AuthenticatedApi) {
        val answer = api.send(HttpMethod.Patch, "/api/items/e1", body = """{"properties":{"name":"New"}}""")
        assertIs<ApiResponse.Success>(answer)
    }

    /** Runs [test] for each of [moves] over a server and a device that hold nothing yet. */
    private suspend fun TestScope.eachMove(test: suspend (Move, OfflineLayer, AuthenticatedApi) -> Unit) {
        moves.forEach { move ->
            requests.clear()
            answers.clear()
            answers[move.request] = HttpStatusCode.OK to move.answer
            reachable = true
            val layer = OfflineLayer(
                OfflineStore(newTestDirectory(), StandardTestDispatcher(testScheduler)),
                backgroundScope,
            )
            test(move, layer, api(layer))
        }
    }

    private val refusals = listOf(HttpStatusCode.BadRequest, HttpStatusCode.Forbidden, HttpStatusCode.NotFound)
    private val backoffs = listOf(HttpStatusCode.ServiceUnavailable, HttpStatusCode.TooManyRequests)

    @Test fun `with nothing waiting a write that needs the server's own answer goes out at once`() = runTest {
        eachMove { move, _, api ->
            val started = currentTime

            assertEquals(RepositoryResult.Content(move.done), move.make(api))

            assertEquals(listOf(move.request), requests)
            assertEquals(started, currentTime)
        }
    }

    @Test fun `a refused write that needs the server's own answer makes the kept reads stale`() = runTest {
        eachMove { move, _, api ->
            answers[move.request] = HttpStatusCode.Forbidden to "{}"
            api.send(HttpMethod.Get, "/api/inbox/cards")
            move.make(api)
            api.send(HttpMethod.Get, "/api/inbox/cards")

            assertEquals(2, count("GET /api/inbox/cards"), move.request)
        }
    }

    @Test fun `a share asked for while a change waits in a backoff goes out once after the change is answered`() =
        runTest {
            backoffs.forEach { status ->
                eachMove { move, _, api ->
                    answers[RENAME] = status to "{}"
                    rename(api)
                    runCurrent()
                    assertEquals(listOf(RENAME), requests)

                    val moved = async { move.make(api) }
                    runCurrent()
                    assertEquals(listOf(RENAME, RENAME), requests, "$status ${move.request}")
                    answers -= RENAME
                    advanceTimeBy(QUEUED_WRITE_WAIT)
                    runCurrent()

                    assertEquals(RepositoryResult.Content(move.done), moved.await())
                    assertEquals(listOf(RENAME, RENAME, RENAME, move.request), requests, "$status ${move.request}")
                }
            }
        }

    @Test fun `changes and note texts made without a connection go before the share once there is one`() = runTest {
        eachMove { move, layer, api ->
            reachable = false
            rename(api)
            runCurrent()
            val text = layer.pages.write("n1", "# Offline", "\"v1\"", "", null)
            assertEquals(RepositoryResult.Content(PageWrite.Kept), text)
            reachable = true

            assertEquals(RepositoryResult.Content(move.done), move.make(api))

            assertEquals(listOf(RENAME, "PUT /api/items/n1/page.md", move.request), requests)
        }
    }

    @Test fun `a share names the event by the server's id when the waiting write creates or stores it`() = runTest {
        val creating = listOf(
            HttpMethod.Post to "/api/databases/d1/items",
            HttpMethod.Post to "/api/events/series/s1/occurrences/2026-12-24",
        )
        creating.forEach { (method, path) ->
            requests.clear()
            answers["${method.value} $path"] = HttpStatusCode.Created to """{"id":"server-e","version":"1"}"""
            answers["POST /api/events/server-e/attach-to-space"] = HttpStatusCode.OK to SPACE_EVENT
            val api = api(layer())
            reachable = false
            val made = assertIs<ApiResponse.Success>(api.send(method, path, body = """{"properties":{"name":"T"}}"""))
            val id = Json.parseToJsonElement(made.body).jsonObject.getValue("id").jsonPrimitive.content
            assertNotEquals("server-e", id)
            runCurrent()
            reachable = true

            assertIs<RepositoryResult.Content<EventShareOutcome>>(share(api, id))

            assertEquals(listOf("${method.value} $path", "POST /api/events/server-e/attach-to-space"), requests)
        }
    }

    @Test fun `a share fails as unavailable without going out while changes still wait at the limit`() = runTest {
        eachMove { move, layer, api ->
            answers[RENAME] = HttpStatusCode.ServiceUnavailable to "{}"
            rename(api)
            runCurrent()
            val started = currentTime

            assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), move.make(api))

            assertEquals(QUEUED_WRITE_WAIT.inWholeMilliseconds, currentTime - started)
            assertEquals(0, count(move.request))
            assertEquals(1, layer.writes.status.value.waiting)
        }
    }

    @Test fun `a share without a connection fails as unavailable and does not go out later`() = runTest {
        eachMove { move, _, api ->
            reachable = false
            rename(api)
            val started = currentTime

            assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), move.make(api))
            assertEquals(started, currentTime)
            reachable = true
            advanceTimeBy(QUEUED_WRITE_WAIT)
            runCurrent()

            assertEquals(listOf(RENAME), requests)
        }
    }

    @Test fun `a share fails as rejected without going out when a change before it is refused`() = runTest {
        refusals.forEach { status ->
            eachMove { move, _, api ->
                reachable = false
                rename(api)
                runCurrent()
                reachable = true
                answers[RENAME] = status to "{}"

                assertEquals(RepositoryResult.Failure(FailureKind.REJECTED), move.make(api), "$status")
                assertEquals(0, count(move.request), "$status")

                // The change is not waiting any more: asked for again, the move has nothing before it.
                assertEquals(RepositoryResult.Content(move.done), move.make(api), "$status")
                assertEquals(1, count(move.request), "$status")
            }
        }
    }

    @Test fun `a refused note text does not keep the share back`() = runTest {
        refusals.forEach { status ->
            eachMove { move, layer, api ->
                reachable = false
                layer.pages.write("n1", "# Offline", "\"v1\"", "", null)
                reachable = true
                answers["PUT /api/items/n1/page.md"] = status to "{}"

                assertEquals(RepositoryResult.Content(move.done), move.make(api), "$status")

                assertEquals(listOf("PUT /api/items/n1/page.md", move.request), requests.distinct(), "$status")
                assertEquals(1, count(move.request), "$status")
            }
        }
    }

    @Test fun `a note text of a space does not hold the share back`() = runTest {
        eachMove { move, layer, api ->
            reachable = false
            layer.pages.write("n1", "# Offline", "\"v1\"", "", "s1")
            reachable = true
            answers["PUT /api/spaces/s1/api/items/n1/page.md"] = HttpStatusCode.ServiceUnavailable to "{}"
            val started = currentTime

            assertEquals(RepositoryResult.Content(move.done), move.make(api))

            assertEquals(started, currentTime)
            assertEquals(1, count(move.request))
        }
    }

    @Test fun `a share waits for a note text the server cannot take yet`() = runTest {
        eachMove { move, layer, api ->
            reachable = false
            layer.pages.write("n1", "# Offline", "\"v1\"", "", null)
            reachable = true
            answers["PUT /api/items/n1/page.md"] = HttpStatusCode.ServiceUnavailable to "{}"

            val moved = async { move.make(api) }
            runCurrent()
            assertEquals(0, count(move.request))
            answers -= "PUT /api/items/n1/page.md"
            advanceTimeBy(QUEUED_WRITE_WAIT)
            runCurrent()

            assertEquals(RepositoryResult.Content(move.done), moved.await())
            assertEquals(move.request, requests.last())
            assertEquals(1, count(move.request))
        }
    }
}
