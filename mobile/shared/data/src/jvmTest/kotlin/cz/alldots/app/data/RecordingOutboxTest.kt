package cz.alldots.app.data

import cz.alldots.app.core.CapturedAudio
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.KeptTake
import cz.alldots.app.domain.SessionUser
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockEngineConfig
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.File
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.hours
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlin.time.ExperimentalTime
import kotlin.time.Instant
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid

private const val EVENT = "dddddddd-4444-4444-8444-444444444444"
private const val EVENT_ON_SERVER = "ffffffff-6666-4666-8666-666666666666"
private const val CREATE_EVENT = "/api/databases/d1/items"
private const val LINKED = """{"error":{"code":"recording_linked_elsewhere"}}"""
private const val READ_ONLY = """{"error":{"code":"space_read_only"}}"""
private const val BUSY = """{"error":{"code":"recording_busy"}}"""

/** One upload as the server got it; [space] is `null` for the person's own recordings. */
private data class SentTake(val token: String, val space: String?, val event: String?, val bytes: String)

/** What the outbox does with the takes no screen holds, over a real directory and a scripted server. */
@OptIn(ExperimentalCoroutinesApi::class, ExperimentalTime::class, ExperimentalUuidApi::class)
class RecordingOutboxTest {
    private inner class Device(private val test: TestScope, val directory: String = newTestDirectory()) {
        val sent = mutableListOf<SentTake>()

        /** What an upload is answered. */
        var upload: suspend (SentTake) -> Pair<HttpStatusCode, String> = { HttpStatusCode.Created to "{}" }

        /** What the page of an event is answered, in every tenant. */
        var page: suspend () -> Pair<HttpStatusCode, String> = { HttpStatusCode.OK to """{"eventId":"$EVENT"}""" }
        var role = "editor"
        var listsSpace = true

        /** What the shared project of a space that is not listed any more is answered. */
        var project = HttpStatusCode.NotFound to "{}"

        /** Whether the creation of an event reaches the server. */
        var creates = true
        var now = Instant.parse("2027-01-01T10:00:00Z")
        val storage = InMemorySessionStorage()
        private val dispatcher = StandardTestDispatcher(test.testScheduler)
        private val engine = MockEngine(
            MockEngineConfig().apply {
                dispatcher = this@Device.dispatcher
                addHandler { answer(it) }
            },
        )
        private val layer = OfflineLayer(
            OfflineStore(directory, dispatcher), test.backgroundScope, newId = { Uuid.random().toString() },
        )
        private val api = AuthenticatedApi(ApiClient(engine), storage, offline = layer) { storage.save(null) }
        private var takes = 0

        /** Whether the note of a take can be written again; the take itself always can. */
        var rewrites = true

        /** Runs as a round writes the note of a take that has none, which is while it reads the directory. */
        var onRepair: () -> Unit = {}

        /** Runs as the list of spaces is answered. */
        var onSpaces: () -> Unit = {}
        private val outbox = RecordingOutbox(
            layer,
            test.backgroundScope,
            writeNote = { path, text ->
                val isNew = !File(path).exists()
                if (isNew) onRepair()
                (rewrites || isNew) && writeCacheFile(path, text)
            },
            now = { now },
        )

        private fun spaces(): String {
            onSpaces()
            val space = """{"id":"$SPACE_A","role":"$role","timezone":"UTC","locale":"en",""" +
                """"project":{"id":"$EVENT","name":"S"}}"""
            return """{"spaces":[${if (listsSpace) space else ""}]}"""
        }

        private suspend fun MockRequestHandleScope.answer(request: HttpRequestData): HttpResponseData {
            val asked = request.url.encodedPath
            val path = asked.removePrefix("/api/spaces/$SPACE_A")
            val inSpace = path != asked
            val (status, body) = when {
                asked == "/api/spaces" -> HttpStatusCode.OK to spaces()
                path == CREATE_EVENT ->
                    if (creates) {
                        HttpStatusCode.Created to """{"id":"$EVENT_ON_SERVER","databaseId":"d1"}"""
                    } else {
                        throw IOException("offline")
                    }
                inSpace && !listsSpace && !path.startsWith("/api/items/") -> HttpStatusCode.NotFound to "{}"
                path.startsWith("/api/items/") -> project
                path.startsWith("/api/events/pages/") -> page().let { (status, body) ->
                    // The page of an event is the event itself.
                    val asked = path.substringAfterLast('/')
                    status to if (status == HttpStatusCode.OK) body.replace(EVENT, asked) else body
                }
                path == "/api/recordings" -> {
                    val upload = SentTake(
                        request.headers[HttpHeaders.Authorization].orEmpty().removePrefix("Bearer "),
                        SPACE_A.takeIf { inSpace },
                        request.headers["X-Event-Id"],
                        request.body.toByteArray().decodeToString(),
                    )
                    sent += upload
                    upload(upload)
                }
                else -> HttpStatusCode.OK to "{}"
            }
            return respond(body, status, headersOf(HttpHeaders.ContentType, ContentType.Application.Json.toString()))
        }

        suspend fun signIn(person: String, token: String = person) {
            val session = StoredSession("https://a.example", token)
            storage.save(session)
            layer.store.people.keep(accountKey(session), SessionUser(person, "$person@a.example", "en", "member", null))
        }

        /** A take a screen of now holds, of a space or of the person's own. */
        suspend fun take(inSpace: Boolean, event: String? = EVENT): KeptTake {
            takes += 1
            val file = File(directory, "take-$takes.m4a").apply { writeText("audio-$takes") }
            val audio = CapturedAudio(file.path, file.name, "audio/mp4", "2026-10-16T10:00:0${takes}Z", 1)
            val person = checkNotNull(checkNotNull(api.signIn()).name())
            val keeper = if (inSpace) outbox.takesOf(api, SPACE_A).also { it.prepare() } else outbox.ownTakes()
            return checkNotNull(keeper.keep(audio, event, person))
        }

        /** Reads the list of spaces, as the app does before it shows one, so the device knows their projects. */
        suspend fun learnsSpaces() = assertNotNull(api.spaces.refresh())

        /** A window starts, or the server is reached again. */
        fun round() {
            outbox.attach(api)
            test.advanceTimeBy(5.seconds)
        }

        /** Creates an event and answers the id the device made for it. */
        suspend fun createEvent(inSpace: Boolean): String {
            val tenant = if (inSpace) api.inSpace(SPACE_A) else api
            val answer = tenant.send(HttpMethod.Post, CREATE_EVENT, body = """{"properties":{"name":"Anna"}}""")
            val item = assertIs<ApiResponse.Success>(answer).body
            return checkNotNull(createdId(ApiRequest(HttpMethod.Post, CREATE_EVENT), item))
        }

        /** The same device after the app was started anew. */
        fun restarted() = Device(test, directory).also { next -> storage.load()?.let(next.storage::save) }

        fun kept() = File(directory, "recordings").walkTopDown().count { it.extension == "bin" }

        /** Leaves the take with these [bytes] without its note, as an app that ended while keeping it does. */
        fun deleteNote(bytes: String) {
            val bin = File(directory, "recordings").walkTopDown()
                .single { it.extension == "bin" && it.readText().endsWith(bytes) }
            assertTrue(File(bin.path.removeSuffix("bin") + "json").delete())
        }

        fun files() = File(directory, "recordings").walkTopDown().filter { it.isFile }.toList()

        fun note() = files().single { it.extension == "json" }.readText()

        fun rewriteNote(text: String) = files().single { it.extension == "json" }.writeText(text)

        /** The note the take was made with. */
        fun header() = files().single { it.extension == "bin" }.readLines().first()
    }

    private fun eachPlace(test: suspend TestScope.(inSpace: Boolean, place: String?) -> Unit) = runTest {
        for (inSpace in listOf(false, true)) test(inSpace, SPACE_A.takeIf { inSpace })
    }

    private fun TestScope.device() = Device(this)

    @Test fun `a take is sent once to where it was made when its screen left it and not while one holds it`() =
        eachPlace { inSpace, place ->
            val device = device().apply { signIn("ann") }
            val take = device.take(inSpace)
            device.round()
            assertEquals(emptyList<SentTake>(), device.sent, "held, $inSpace")
            take.leave()
            device.round()
            device.round()
            assertEquals(listOf(SentTake("ann", place, EVENT, "audio-1")), device.sent, "$inSpace")
            assertEquals(0, device.kept(), "$inSpace")
        }

    @Test fun `a take of an earlier run is sent and then goes from the device`() = eachPlace { inSpace, place ->
        val device = device().apply { signIn("ann") }
        device.take(inSpace)
        val next = device.restarted()
        next.round()
        assertEquals(listOf(SentTake("ann", place, EVENT, "audio-1")), next.sent, "$inSpace")
        assertEquals(0, next.kept(), "$inSpace")
    }

    @Test fun `a take the person threw away is never sent`() = eachPlace { inSpace, _ ->
        val device = device().apply { signIn("ann") }
        device.take(inSpace).drop()
        device.round()
        assertEquals(emptyList<SentTake>(), device.sent, "$inSpace")
        assertEquals(0, device.restarted().kept(), "$inSpace")
    }

    @Test fun `a take handed over goes to the person's own recordings without its event`() = eachPlace { inSpace, _ ->
        for (rewrites in listOf(true, false)) {
            val device = device().apply { signIn("ann") }
            val take = device.take(inSpace)
            device.rewrites = rewrites
            // The person's own take is theirs already, so only its event is still to go.
            assertEquals(rewrites || !inSpace, take.handOver(), "$inSpace $rewrites")
            device.round()
            val own = listOf(SentTake("ann", null, null, "audio-1")).filter { rewrites || !inSpace }
            assertEquals(own, device.sent, "$inSpace $rewrites")
        }
    }

    @Test fun `a take goes once the server says that it has it at another event`() = eachPlace { inSpace, place ->
        val device = device().apply { signIn("ann") }
        device.upload = { HttpStatusCode.Conflict to LINKED }
        device.take(inSpace).leave()
        device.round()
        assertEquals(listOf(SentTake("ann", place, EVENT, "audio-1")), device.sent, "$inSpace")
        assertEquals(0, device.kept(), "$inSpace")
    }

    @Test fun `a take whose event is gone goes to the person's own recordings once`() = eachPlace { inSpace, place ->
        val device = device().apply { signIn("ann") }
        device.page = { HttpStatusCode.NotFound to "{}" }
        device.upload = { if (it.event == null) HttpStatusCode.Created to "{}" else HttpStatusCode.NotFound to "{}" }
        device.take(inSpace).leave()
        device.round()
        device.round()
        val expected = listOf(SentTake("ann", place, EVENT, "audio-1"), SentTake("ann", null, null, "audio-1"))
        assertEquals(expected, device.sent, "$inSpace")
        assertEquals(0, device.kept(), "$inSpace")
    }

    @Test fun `a take the space refuses as read-only becomes the person's own`() = runTest {
        val device = device().apply { signIn("ann") }
        device.upload = {
            if (it.space == null) HttpStatusCode.Created to "{}" else HttpStatusCode.Forbidden to READ_ONLY
        }
        device.take(inSpace = true).leave()
        device.round()
        assertEquals(listOf(SPACE_A, null), device.sent.map { it.space })
        assertEquals(0, device.kept())
    }

    @Test fun `a refused take waits an hour and the ones behind it are sent`() = eachPlace { inSpace, place ->
        val device = device().apply { signIn("ann") }
        device.upload = {
            if (it.bytes == "audio-1") HttpStatusCode.PayloadTooLarge to "{}" else HttpStatusCode.Created to "{}"
        }
        device.take(inSpace).leave()
        device.take(inSpace).leave()
        device.round()
        device.now += 59.minutes
        device.round()
        assertEquals(listOf("audio-1", "audio-2"), device.sent.map { it.bytes }, "$inSpace")
        assertEquals(1, device.kept(), "$inSpace")

        device.upload = { HttpStatusCode.Created to "{}" }
        device.now += 1.hours
        device.round()
        assertEquals(SentTake("ann", place, EVENT, "audio-1"), device.sent.last(), "$inSpace")
        assertEquals(0, device.kept(), "$inSpace")
    }

    /** The note as v0.2.2 reads it: one with any other field is damaged to it and never sent. */
    @Serializable
    private data class OlderNote(
        val version: Int,
        val id: String,
        val space: String? = null,
        val eventId: String? = null,
        val projectId: String? = null,
        val fileName: String,
        val mimeType: String,
        val recordedAt: String,
    )

    @Test fun `an older app reads a refused take of the person and leaves one of a space alone`() =
        eachPlace { inSpace, place ->
            val device = device().apply { signIn("ann") }
            device.upload = { HttpStatusCode.PayloadTooLarge to "{}" }
            device.take(inSpace).leave()
            device.round()

            val note = Json.decodeFromString(OlderNote.serializer(), device.note())
            val header = Json.decodeFromString(OlderNote.serializer(), device.header())
            // v0.2.2 deletes a take of a space only when its note has version 1.
            assertEquals(List(2) { if (inSpace) 2 else 1 }, listOf(note.version, header.version))
            assertEquals(List(2) { place to EVENT }, listOf(note, header).map { it.space to it.eventId })
        }

    @Test fun `a take handed over from a space is one an older app sends`() = runTest {
        val device = device().apply { signIn("ann") }
        device.creates = false
        device.upload = { HttpStatusCode.ServiceUnavailable to "{}" }
        device.take(inSpace = true).handOver()
        device.round()
        val note = Json.decodeFromString(OlderNote.serializer(), device.note())
        assertEquals(Triple(1, null, null), Triple(note.version, note.space, note.eventId))
    }

    @Test fun `a take kept by an older app or with a field the app does not know is sent`() = runTest {
        for (change in listOf<(String) -> String>(
            { it.replace(""""version":2""", """"version":1""") },
            { it.removeSuffix("}") + ""","later":1}""" },
        )) {
            val device = device().apply { signIn("ann") }
            device.take(inSpace = true)
            val changed = change(device.note())
            assertTrue(changed != device.note())
            device.rewriteNote(changed)
            val next = device.restarted()
            next.round()
            assertEquals(listOf(SentTake("ann", SPACE_A, EVENT, "audio-1")), next.sent)
            assertEquals(emptyList(), next.files())
        }
    }

    @Test fun `the wait of a take goes with it`() = eachPlace { inSpace, _ ->
        val device = device().apply { signIn("ann") }
        device.upload = { HttpStatusCode.PayloadTooLarge to "{}" }
        device.take(inSpace).leave()
        device.round()
        assertEquals(setOf("bin", "json", "wait"), device.files().map { it.extension }.toSet(), "$inSpace")
        device.upload = { HttpStatusCode.Created to "{}" }
        device.now += 2.hours
        device.round()
        assertEquals(emptyList(), device.files(), "$inSpace")
    }

    @Test fun `a refused take without its note keeps its wait`() = eachPlace { inSpace, _ ->
        val device = device().apply { signIn("ann") }
        device.upload = { HttpStatusCode.PayloadTooLarge to "{}" }
        device.take(inSpace).leave()
        device.round()
        assertEquals(1, device.sent.size, "$inSpace")
        assertTrue(device.files().single { it.extension == "json" }.delete())

        device.round()
        assertEquals(1, device.sent.size, "$inSpace")
        device.now += 2.hours
        device.round()
        assertEquals(2, device.sent.size, "$inSpace")
    }

    @Test fun `a wait whose take an older app removed is deleted`() = eachPlace { inSpace, _ ->
        val device = device().apply { signIn("ann") }
        device.upload = { HttpStatusCode.PayloadTooLarge to "{}" }
        device.take(inSpace).leave()
        device.round()
        device.files().filter { it.extension != "wait" }.forEach { assertTrue(it.delete()) }
        assertEquals(1, device.files().size, "$inSpace")

        device.round()

        assertEquals(emptyList(), device.files(), "$inSpace")
    }

    @Test fun `a take the server is busy with goes with the next round and the ones behind it do not wait`() =
        eachPlace { inSpace, place ->
            val device = device().apply { signIn("ann") }
            device.upload = {
                if (it.bytes == "audio-1") HttpStatusCode.Conflict to BUSY else HttpStatusCode.Created to "{}"
            }
            device.take(inSpace).leave()
            device.take(inSpace).leave()
            device.round()
            assertEquals(1, device.sent.count { it.bytes == "audio-2" }, "$inSpace")
            assertEquals(1, device.kept(), "$inSpace")

            // The take that was sent signals a change as well. After that nothing does, so nothing is sent.
            val before = device.sent.size
            advanceTimeBy(2.hours)
            assertEquals(before, device.sent.size, "$inSpace")

            // The clock of the outbox stands still, so no wait has passed.
            device.upload = { HttpStatusCode.Created to "{}" }
            device.round()
            assertEquals(before + 1, device.sent.size, "$inSpace")
            assertEquals(SentTake("ann", place, EVENT, "audio-1"), device.sent.last(), "$inSpace")
            assertEquals(0, device.kept(), "$inSpace")
        }

    @Test fun `a take is not sent over and over while the server is unavailable or busy`() = eachPlace { inSpace, _ ->
        for (answer in listOf(HttpStatusCode.InternalServerError to "{}", HttpStatusCode.Conflict to BUSY)) {
            val device = device().apply { signIn("ann") }
            device.round()
            device.upload = { answer }
            device.take(inSpace).leave()
            advanceTimeBy(1.minutes)
            assertEquals(1, device.sent.size, "$inSpace $answer")
            device.upload = { HttpStatusCode.Created to "{}" }
            device.round()
            assertEquals(2, device.sent.size, "$inSpace $answer")
            assertEquals(0, device.kept(), "$inSpace $answer")
        }
    }

    @Test fun `a session that ended says nothing of the event of a take`() = eachPlace { inSpace, place ->
        for (pageKnown in listOf(true, false)) {
            val device = device().apply { signIn("ann") }
            if (!pageKnown) device.page = { HttpStatusCode.NotFound to "{}" }
            device.upload = { HttpStatusCode.Unauthorized to "{}" }
            device.take(inSpace).leave()
            val note = device.note()
            device.round()
            assertEquals(1, device.sent.size, "$inSpace $pageKnown")
            assertEquals(note, device.note(), "$inSpace $pageKnown")

            device.upload = { HttpStatusCode.Created to "{}" }
            device.signIn("ann", "ann-again")
            device.round()
            assertEquals(SentTake("ann-again", place, EVENT, "audio-1"), device.sent.last(), "$inSpace $pageKnown")
            assertEquals(0, device.kept(), "$inSpace $pageKnown")
        }
    }

    @Test fun `a session that changed while the page was asked for leaves the take as it was`() =
        eachPlace { inSpace, _ ->
            val device = device().apply { signIn("ann") }
            val asked = CompletableDeferred<Unit>()
            val answer = CompletableDeferred<Unit>()
            device.page = {
                asked.complete(Unit)
                answer.await()
                HttpStatusCode.NotFound to "{}"
            }
            device.take(inSpace).leave()
            val note = device.note()
            device.round()
            assertTrue(asked.isCompleted, "$inSpace")
            device.signIn("bob")
            answer.complete(Unit)
            device.round()
            assertEquals(emptyList<SentTake>(), device.sent, "$inSpace")
            assertEquals(note, device.note(), "$inSpace")
        }

    @Test fun `another person who signs in sends nothing of the first one's`() = eachPlace { inSpace, _ ->
        val device = device().apply { signIn("ann") }
        device.take(inSpace).leave()
        device.signIn("bob")
        device.take(inSpace).leave()
        device.round()
        assertEquals(listOf("bob" to "audio-2"), device.sent.map { it.token to it.bytes }, "$inSpace")
        device.signIn("ann", "ann-again")
        device.round()
        assertEquals("ann-again" to "audio-1", device.sent.last().let { it.token to it.bytes }, "$inSpace")
        assertEquals(0, device.kept(), "$inSpace")
    }

    @Test fun `a take at an event whose creation waits goes after it under the id of the server`() =
        eachPlace { inSpace, place ->
            for (day in listOf("", "@2026-10-16")) {
                val device = device().apply { signIn("ann") }
                device.creates = false
                val made = device.createEvent(inSpace)
                device.take(inSpace, made + day).leave()
                device.take(inSpace, null).leave()
                device.round()
                assertEquals(listOf("audio-2"), device.sent.map { it.bytes }, "$inSpace $day")
                device.creates = true
                // The queue tries again by itself, and the outbox follows it.
                advanceTimeBy(2.minutes)
                val event = EVENT_ON_SERVER + day
                assertEquals(SentTake("ann", place, event, "audio-1"), device.sent.last(), "$inSpace $day")
                assertEquals(2, device.sent.size, "$inSpace $day")
                assertEquals(0, device.kept(), "$inSpace $day")
            }
        }

    @Test fun `a space's takes become the person's own when it is lost or read-only, or stay while nobody can say`() =
        runTest {
            val rows = mapOf<String, Device.() -> Unit>(
                "lost" to { listsSpace = false },
                "viewer" to { role = "viewer" },
                "unknown" to {
                    listsSpace = false
                    project = HttpStatusCode.InternalServerError to "{}"
                },
            )
            for ((cause, happens) in rows) {
                val device = device().apply { signIn("ann") }
                device.learnsSpaces()
                device.take(inSpace = true).leave()
                device.happens()
                device.round()
                val own = listOf(SentTake("ann", null, null, "audio-1")).filter { cause != "unknown" }
                assertEquals(own, device.sent, cause)
                assertEquals(if (cause == "unknown") 1 else 0, device.kept(), cause)
            }
        }

    @Test fun `a take of a shared project that came back goes to the person's own recordings with its event`() =
        runTest {
            val moved = """{"error":{"code":"item_moved","details":{"itemId":"$EVENT","spaceId":null}}}"""
            for (earlierRun in listOf(false, true)) {
                for (learnedBefore in listOf(false, true)) {
                    var device = device().apply { signIn("ann") }
                    device.learnsSpaces()
                    val take = device.take(inSpace = true)
                    device.listsSpace = false
                    device.project = HttpStatusCode.Gone to moved
                    if (learnedBefore) {
                        // Another take, which a screen left before, has the device learn of the return.
                        device.take(inSpace = true).leave()
                        device.round()
                        assertEquals("audio-2", device.sent.single().bytes)
                        device.sent.clear()
                    }
                    if (earlierRun) {
                        val answers = device.project
                        device = device.restarted().apply {
                            listsSpace = false
                            project = answers
                        }
                    } else {
                        take.leave()
                    }
                    device.round()
                    val label = "earlierRun=$earlierRun learnedBefore=$learnedBefore"
                    assertEquals(listOf(SentTake("ann", null, EVENT, "audio-1")), device.sent, label)
                    assertEquals(0, device.kept(), label)
                }
            }
        }

    @Test fun `a take whose space ends while it is sent is decided by what became of the space`() = runTest {
        val moved = """{"error":{"code":"item_moved","details":{"itemId":"$EVENT","spaceId":null}}}"""
        val rows = mapOf(HttpStatusCode.NotFound to "{}" to null, HttpStatusCode.Gone to moved to EVENT)
        for ((became, event) in rows) {
            val device = device().apply { signIn("ann") }
            device.learnsSpaces()
            device.upload = {
                if (it.space == null) {
                    HttpStatusCode.Created to "{}"
                } else {
                    device.listsSpace = false
                    device.project = became
                    HttpStatusCode.NotFound to "{}"
                }
            }
            device.take(inSpace = true).leave()
            device.round()
            val expected = listOf(SentTake("ann", SPACE_A, EVENT, "audio-1"), SentTake("ann", null, event, "audio-1"))
            assertEquals(expected, device.sent, "$became")
            assertEquals(0, device.kept(), "$became")
        }
    }

    @Test fun `a take of a space that cannot be made the person's own yet never goes to the space`() = runTest {
        val moved = """{"error":{"code":"item_moved","details":{"itemId":"$EVENT","spaceId":null}}}"""
        val rows = listOf<Triple<String, String?, Device.() -> Unit>>(
            Triple("viewer", null) { role = "viewer" },
            Triple("lost", null) { listsSpace = false },
            Triple("came back", EVENT) {
                listsSpace = false
                project = HttpStatusCode.Gone to moved
            },
        )
        for ((cause, event, happens) in rows) {
            val device = device().apply { signIn("ann") }
            device.learnsSpaces()
            device.take(inSpace = true).leave()
            device.rewrites = false
            device.happens()
            device.round()
            // The person may write in the space again before the disk takes the note.
            device.role = "editor"
            device.listsSpace = true
            device.round()
            assertEquals(emptyList<SentTake>(), device.sent, cause)
            device.rewrites = true
            device.round()
            assertEquals(listOf(SentTake("ann", null, event, "audio-1")), device.sent, cause)
            assertEquals(0, device.kept(), cause)
        }
    }

    @Test fun `a take its screen lets go of while a round reads the directory does not go to the space`() = runTest {
        val device = device().apply { signIn("ann") }
        device.take(inSpace = true).leave()
        val held = device.take(inSpace = true)
        // The round decides the space, and only the listing before it sends finds the first take without a note.
        device.onSpaces = {
            device.onSpaces = {}
            device.deleteNote("audio-1")
            device.onRepair = {
                device.onRepair = {}
                held.handOverLater()
            }
        }
        device.round()
        val expected = setOf(SentTake("ann", SPACE_A, EVENT, "audio-1"), SentTake("ann", null, null, "audio-2"))
        assertEquals(expected, device.sent.toSet())
        assertEquals(2, device.sent.size)
        assertEquals(0, device.kept())
    }

    @Test fun `a take held as the directory was listed is not answered although its screen let go of it since`() {
        val files = KeptRecordingFiles(newTestDirectory(), Json, ::writeCacheFile)
        for (id in listOf("held", "free")) {
            val note = RecordingNote(1, id, SPACE_A, EVENT, null, "a.m4a", "audio/mp4", "2026-10-16T10:00:00Z")
            assertTrue(files.add("ann", note, byteArrayOf(1)))
        }
        assertEquals(listOf("free"), files.list("ann") { setOf("held") }.map { it.id })
        assertEquals(2, files.list("ann") { emptySet() }.size)
    }

    @Test fun `a take whose event is gone and whose note cannot be written does not go to the space again`() = runTest {
        val device = device().apply { signIn("ann") }
        device.page = { HttpStatusCode.NotFound to "{}" }
        device.upload = { if (it.space == null) HttpStatusCode.Created to "{}" else HttpStatusCode.NotFound to "{}" }
        device.take(inSpace = true).leave()
        device.rewrites = false
        device.round()
        device.round()
        assertEquals(listOf<String?>(SPACE_A), device.sent.map { it.space })
        device.rewrites = true
        device.round()
        assertEquals(listOf(SPACE_A, null), device.sent.map { it.space })
        assertFalse(device.kept() > 0)
    }
}
