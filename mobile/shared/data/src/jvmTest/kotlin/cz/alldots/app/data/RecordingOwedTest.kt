package cz.alldots.app.data

import cz.alldots.app.core.CapturedAudio
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.SessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.SessionUser
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import io.ktor.server.cio.CIO
import io.ktor.server.engine.embeddedServer
import io.ktor.server.response.respondText
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.routing
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import java.io.File
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

private const val OWED_QUIET_MILLIS = 500L

private const val SPACES = """{"spaces":[{"id":"$SPACE_A","role":"editor","timezone":"UTC","locale":"en",""" +
    """"project":{"id":"p","name":"S"}}]}"""

/** A hand-over the disk refuses is remembered: a later round makes it, and none deletes the take before. */
internal class RecordingOwedTest {
    @Test fun `a take that could not be handed over goes to the person's own recordings in a later round`() =
        runBlocking<Unit> {
            val sent = AtomicInteger()
            val port = ServerSocket(0).use { it.localPort }
            val server = embeddedServer(CIO, port = port, host = "127.0.0.1") {
                routing {
                    get("/api/spaces") {
                        call.respondText(SPACES, ContentType.Application.Json)
                    }
                    post("/api/recordings") {
                        sent.incrementAndGet()
                        call.respondText("{}", ContentType.Application.Json, HttpStatusCode.Created)
                    }
                }
            }.also { it.start(wait = false) }
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            try {
                val directory = newTestDirectory()
                val layer = OfflineLayer(OfflineStore(directory), scope)
                val storage = InMemorySessionStorage()
                    .apply { save(StoredSession("http://127.0.0.1:$port", "tok")) }
                val api = AuthenticatedApi(ApiClient(), storage, offline = layer) {}
                val account = accountKey(checkNotNull(api.session()))
                layer.store.people.keep(account, SessionUser("u1", "u1@example.com", "en", "member", null))
                var refuses = true
                val refused = AtomicInteger()
                val outbox = RecordingOutbox(layer, scope, writeNote = { path, text ->
                    // Only the note that makes the take the person's own names no space.
                    if (refuses && SPACE_A !in text) {
                        refused.incrementAndGet()
                        false
                    } else {
                        writeCacheFile(path, text)
                    }
                })
                outbox.attach(api)
                val takes = outbox.takesOf(api.inSpace(SPACE_A), SPACE_A)
                takes.prepare()
                val audio = File(directory, "take.m4a").apply { writeText("audio") }
                val take = checkNotNull(
                    takes.keep(CapturedAudio(audio.path, "take.m4a", "audio/mp4", "2026-10-16T10:00:00Z", 1), null),
                )
                fun kept() = File(directory, "recordings").walkTopDown().filter { it.isFile }.count()

                assertFalse(take.handOver())
                take.handOverLater()
                outbox.sendSoon()
                // The second refusal is the round's: the first was the take's own hand-over.
                withTimeout(WAIT_MILLIS) { while (refused.get() < 2) delay(20) }
                delay(OWED_QUIET_MILLIS)
                assertEquals(2, kept())
                assertEquals(0, sent.get())

                refuses = false
                outbox.sendSoon()
                withTimeout(WAIT_MILLIS) { while (kept() > 0) delay(20) }
                delay(OWED_QUIET_MILLIS)
                assertEquals(1, sent.get())
            } finally {
                scope.cancel()
                server.stop(gracePeriodMillis = 0, timeoutMillis = 500)
            }
        }

    @Test fun `a take is not sent for a person who signed in while the one before it was answered`() =
        runBlocking<Unit> {
            val tokens = CopyOnWriteArrayList<String?>()
            val asked = AtomicInteger()
            val stored = InMemorySessionStorage().apply { save(StoredSession("https://a.example", "tok")) }
            val storage = object : SessionStorage by stored {
                override fun load() = stored.load().also { asked.incrementAndGet() }
            }
            val engine = MockEngine { request ->
                if (request.url.encodedPath == "/api/recordings") {
                    tokens += request.headers[HttpHeaders.Authorization]
                    storage.save(StoredSession("https://a.example", "next"))
                }
                respond("{}", headers = headersOf(HttpHeaders.ContentType, "application/json"))
            }
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            try {
                val directory = newTestDirectory()
                val layer = OfflineLayer(OfflineStore(directory), scope)
                val api = AuthenticatedApi(ApiClient(engine), storage, offline = layer) {}
                val account = accountKey(checkNotNull(api.session()))
                layer.store.people.keep(account, SessionUser("u1", "u1@example.com", "en", "member", null))
                val outbox = RecordingOutbox(layer, scope)
                val takes = outbox.takesOf(api.inSpace(SPACE_A), SPACE_A)
                takes.prepare()
                val audio = File(directory, "take.m4a")
                repeat(2) {
                    audio.writeText("audio")
                    val captured = CapturedAudio(audio.path, "take.m4a", "audio/mp4", "2026-10-16T10:00:00Z", 1)
                    assertTrue(checkNotNull(takes.keep(captured, null)).handOver())
                }
                val kept = File(directory, "recordings")
                fun files() = kept.walkTopDown().filter { it.isFile }.count()
                val before = files()

                outbox.attach(api)
                outbox.sendSoon()
                withTimeout(WAIT_MILLIS) { while (files() > before / 2) delay(20) }
                // The round of the next person asks who is signed in, after the one under way ended.
                val askedBefore = asked.get()
                outbox.sendSoon()
                withTimeout(WAIT_MILLIS) { while (asked.get() == askedBefore) delay(20) }
                delay(OWED_QUIET_MILLIS)

                assertEquals(listOf<String?>("Bearer tok"), tokens)
                assertEquals(before / 2, files())
            } finally {
                scope.cancel()
            }
        }
}
