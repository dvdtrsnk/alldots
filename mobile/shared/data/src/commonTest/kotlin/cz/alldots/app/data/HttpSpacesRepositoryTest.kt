package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.SpaceRefusal
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.AcceptedInvitation
import cz.alldots.app.domain.CalendarWriteThrough
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpaceFeedLink
import cz.alldots.app.domain.SpaceFeedLinkCreated
import cz.alldots.app.domain.SpaceInvitation
import cz.alldots.app.domain.SpaceInvitationOffer
import cz.alldots.app.domain.SpaceMember
import cz.alldots.app.domain.SpaceMemberState
import cz.alldots.app.domain.SpaceOutcome
import cz.alldots.app.domain.SpaceProfileChange
import cz.alldots.app.domain.SpaceProject
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull

private const val SPACE = """{"id":"s1","role":"owner","timezone":"Europe/Prague","name":"Rodina","locale":"cs",
    "color":"blue","icon":"home"}"""

private const val SPACES = """{"spaces":[$SPACE,{"id":"s2","role":"viewer","timezone":"UTC","name":"Tým",
    "locale":"en","color":null,"icon":null}]}"""

private const val MEMBERS = """{"members":[
    {"userId":"u1","displayName":"Jana","email":"jana@example.com","role":"owner","state":"active"},
    {"userId":"u2","displayName":null,"email":"petr@example.com","role":"editor","state":"active"},
    {"userId":"u3","displayName":"Eva","email":"eva@example.com","role":"viewer","state":"left"},
    {"userId":"u4","displayName":"Karel","email":"karel@example.com","role":"viewer","state":"removed"}]}"""

private const val INVITATIONS = """{"invitations":[{"id":"i1","email":"a@example.com","role":"editor",
    "createdAt":"2026-12-01T10:00:00.000Z","expiresAt":"2026-12-15T10:00:00.000Z"}]}"""

private const val OFFERS = """{"invitations":[{"id":"o1","spaceName":"Rodina","inviterName":"Jana","role":"viewer",
    "createdAt":"2026-12-01T10:00:00.000Z","expiresAt":"2026-12-15T10:00:00.000Z"}]}"""

private fun refusalBody(code: String) = """{"error":{"code":"$code"}}"""

class HttpSpacesRepositoryTest {
    private fun recorder(status: HttpStatusCode = HttpStatusCode.OK, body: String) = Recorder { json(body, status) }

    private fun repository(recorder: Recorder) = HttpSpacesRepository(recorder.api)

    private fun <T> RepositoryResult<T>.content(): T = assertIs<RepositoryResult.Content<T>>(this).value

    private fun <T> RepositoryResult<SpaceOutcome<T>>.done(): T =
        assertIs<SpaceOutcome.Done<T>>(content()).value

    private val owned = Space("s1", SpaceRole.OWNER, "Europe/Prague", "Rodina", "cs")

    @Test fun `the spaces are read with their role and every other field the app uses`() = runTest {
        val recorder = recorder(body = SPACES)

        val spaces = repository(recorder).spaces().content()

        assertEquals("GET /api/spaces", recorder.requests.single().let { "${it.method.value} ${it.url.encodedPath}" })
        assertEquals(listOf(owned, Space("s2", SpaceRole.VIEWER, "UTC", "Tým", "en")), spaces)
    }

    @Test fun `a space with a role the app does not know is unreadable`() = runTest {
        val body = """{"spaces":[{"id":"s1","role":"admin","timezone":"UTC","name":"A","locale":"cs"}]}"""

        assertEquals(RepositoryResult.Failure(FailureKind.INVALID_DATA), repository(recorder(body = body)).spaces())
    }

    @Test fun `creating a space sends the name and answers the new space`() = runTest {
        val recorder = recorder(HttpStatusCode.Created, """{"space":$SPACE}""")

        val created = repository(recorder).create("Rodina").done()

        val request = recorder.requests.single()
        assertEquals("POST /api/spaces", "${request.method.value} ${request.url.encodedPath}")
        assertEquals("Rodina", recorder.bodyJson().getValue("name").jsonPrimitive.content)
        assertEquals(owned, created)
    }

    @Test fun `changing a space sends only the fields that change`() = runTest {
        val recorder = recorder(body = """{"space":$SPACE}""")

        val changed = repository(recorder).update("s1", SpaceProfileChange(name = "Rodina", locale = "en")).done()

        val request = recorder.requests.single()
        assertEquals("PATCH /api/spaces/s1", "${request.method.value} ${request.url.encodedPath}")
        assertEquals(setOf("name", "locale"), recorder.bodyJson().keys)
        assertEquals(owned, changed)
    }

    @Test fun `deleting a space sends the typed name`() = runTest {
        val recorder = recorder(body = """{"ok":true}""")

        repository(recorder).delete("s1", "Rodina").done()

        val request = recorder.requests.single()
        assertEquals("DELETE /api/spaces/s1", "${request.method.value} ${request.url.encodedPath}")
        assertEquals(setOf("name"), recorder.bodyJson().keys)
    }

    @Test fun `the members keep their state and an empty display name`() = runTest {
        val recorder = recorder(body = MEMBERS)

        val members = repository(recorder).members("s1").done()

        assertEquals("/api/spaces/s1/members", recorder.requests.single().url.encodedPath)
        assertEquals(
            listOf(
                SpaceMember("u1", "Jana", "jana@example.com", SpaceRole.OWNER, SpaceMemberState.ACTIVE),
                SpaceMember("u2", "", "petr@example.com", SpaceRole.EDITOR, SpaceMemberState.ACTIVE),
                SpaceMember("u3", "Eva", "eva@example.com", SpaceRole.VIEWER, SpaceMemberState.LEFT),
                SpaceMember("u4", "Karel", "karel@example.com", SpaceRole.VIEWER, SpaceMemberState.REMOVED),
            ),
            members,
        )
    }

    @Test fun `the pending invitations of a space are read`() = runTest {
        val recorder = recorder(body = INVITATIONS)

        val invitations = repository(recorder).invitations("s1").done()

        assertEquals("/api/spaces/s1/invitations", recorder.requests.single().url.encodedPath)
        assertEquals(
            listOf(
                SpaceInvitation(
                    "i1",
                    "a@example.com",
                    SpaceRole.EDITOR,
                    "2026-12-01T10:00:00.000Z",
                    "2026-12-15T10:00:00.000Z",
                ),
            ),
            invitations,
        )
    }

    @Test fun `inviting sends the address and the role of the invitation`() = runTest {
        val recorder = recorder(HttpStatusCode.Accepted, """{"ok":true}""")

        repository(recorder).invite("s1", "a@example.com", SpaceRole.VIEWER).done()

        val request = recorder.requests.single()
        assertEquals("POST /api/spaces/s1/invitations", "${request.method.value} ${request.url.encodedPath}")
        assertEquals("""{"email":"a@example.com","role":"viewer"}""", recorder.bodies.single().decodeToString())
    }

    @Test fun `each other write goes to its route with its body`() = runTest {
        val writes: List<Triple<String, String?, suspend (HttpSpacesRepository) -> Unit>> = listOf(
            Triple("POST /api/spaces/s1/invitations/i1/revoke", null) { it.revoke("s1", "i1").done() },
            Triple("PATCH /api/spaces/s1/members/u2", """{"role":"viewer"}""") {
                it.changeRole("s1", "u2", SpaceRole.VIEWER).done()
            },
            Triple("POST /api/spaces/s1/members/u2/remove", null) { it.remove("s1", "u2").done() },
            Triple("POST /api/spaces/s1/ownership", """{"userId":"u2"}""") { it.transferOwnership("s1", "u2").done() },
            Triple("POST /api/spaces/s1/leave", null) { it.leave("s1").done() },
            Triple("POST /api/space-invitations/o1/accept", null) { it.accept("o1").done() },
            Triple("POST /api/space-invitations/o1/decline", null) { it.decline("o1").done() },
        )

        writes.forEach { (route, body, call) ->
            val recorder = recorder(body = """{"ok":true}""")
            call(repository(recorder))
            // A leave and an acceptance read the list of spaces again.
            val reread = route.endsWith("/leave") || route.endsWith("/accept")
            assertEquals(
                listOfNotNull(route, "GET /api/spaces".takeIf { reread }),
                recorder.requests.map { "${it.method.value} ${it.url.encodedPath}" },
            )
            assertEquals(body.orEmpty(), recorder.bodies.first().decodeToString(), route)
        }
    }

    @Test fun `the feed link of a space is read made and ended in the path of the space`() = runTest {
        val read = recorder(body = """{"active":true,"createdAt":"2026-12-20T10:00:00.000Z"}""")
        assertEquals(
            SpaceFeedLink(active = true, createdAt = "2026-12-20T10:00:00.000Z"),
            repository(read).feedLink("s1").done(),
        )
        val inactive = recorder(body = """{"active":false,"createdAt":null}""")
        assertEquals(SpaceFeedLink(active = false, createdAt = null), repository(inactive).feedLink("s1").done())

        val made = recorder(body = """{"path":"/api/calendar/feeds/tok","createdAt":"2026-12-20T11:00:00.000Z"}""")
        assertEquals(
            SpaceFeedLinkCreated("https://s.example/api/calendar/feeds/tok", "2026-12-20T11:00:00.000Z"),
            repository(made).replaceFeedLink("s1").done(),
        )

        val ended = recorder(HttpStatusCode.NoContent, "")
        repository(ended).revokeFeedLink("s1").done()

        val routes = listOf(read, made, ended).map { it.requests.single() }
        assertEquals(
            listOf(
                "GET /api/spaces/s1/api/calendar/feed-link",
                "POST /api/spaces/s1/api/calendar/feed-link",
                "DELETE /api/spaces/s1/api/calendar/feed-link",
            ),
            routes.map { "${it.method.value} ${it.url.encodedPath}" },
        )
        assertEquals(listOf("", "", ""), listOf(read, made, ended).map { it.bodies.single().decodeToString() })
    }

    @Test fun `the member's switch is read and set in the path of the space`() = runTest {
        val read = recorder(body = """{"writeThrough":true}""")
        assertEquals(CalendarWriteThrough(true, 0), repository(read).writeThrough("s1").done())
        val connected = recorder(body = """{"writeThrough":false,"connectedEvents":3}""")
        assertEquals(CalendarWriteThrough(false, 3), repository(connected).writeThrough("s1").done())
        val off = recorder(body = """{"writeThrough":false,"connectedEvents":3}""")
        assertEquals(CalendarWriteThrough(false, 3), repository(off).setWriteThrough("s1", false).done())

        assertEquals(
            listOf("GET /api/spaces/s1/api/calendar/write-through", "PUT /api/spaces/s1/api/calendar/write-through"),
            listOf(read, off).map { it.requests.single() }.map { "${it.method.value} ${it.url.encodedPath}" },
        )
        assertEquals("", read.bodies.single().decodeToString())
        assertEquals("""{"writeThrough":false}""", off.bodies.single().decodeToString())
        assertEquals(
            RepositoryResult.Failure(FailureKind.INVALID_DATA),
            repository(recorder(body = "{}")).writeThrough("s1"),
        )
    }

    @Test fun `a feed link answer the app cannot read is invalid data and the address needs a session`() = runTest {
        assertEquals(
            RepositoryResult.Failure(FailureKind.INVALID_DATA),
            repository(recorder(body = "{}")).feedLink("s1"),
        )
        assertEquals(
            RepositoryResult.Failure(FailureKind.INVALID_DATA),
            repository(recorder(body = """{"path":"/x"}""")).replaceFeedLink("s1"),
        )

        val signedOut = recorder(body = """{"path":"/x","createdAt":"c"}""")
        signedOut.storage.save(null)
        assertEquals(RepositoryResult.Failure(FailureKind.UNAUTHORIZED), repository(signedOut).replaceFeedLink("s1"))
        assertEquals(emptyList(), signedOut.requests)
    }

    @Test fun `the invitations addressed to the person are read`() = runTest {
        val recorder = recorder(body = OFFERS)

        val offers = repository(recorder).offers().content()

        assertEquals("/api/space-invitations", recorder.requests.single().url.encodedPath)
        assertEquals(
            listOf(
                SpaceInvitationOffer(
                    "o1",
                    "Rodina",
                    "Jana",
                    SpaceRole.VIEWER,
                    "2026-12-01T10:00:00.000Z",
                    "2026-12-15T10:00:00.000Z",
                ),
            ),
            offers,
        )
    }

    @Test fun `a space its members and its invitations are read with and without a project`() = runTest {
        val project = """"project":{"id":"p1","name":"Chalupa"}"""
        val spaces = repository(recorder(body = """{"spaces":[$SPACE,${SPACE.dropLast(1)},$project}]}"""))
            .spaces().content()
        assertEquals(listOf(null, SpaceProject("p1", "Chalupa")), spaces.map { it.project })

        val members = """{"members":[{"userId":"u1","displayName":"Jana","email":null,"role":"owner",
            "state":"active"}]}"""
        assertEquals("", repository(recorder(body = members)).members("s1").done().single().email)

        val offer = """"inviterName":"Jana","role":"viewer","createdAt":"c","expiresAt":"e""""
        val offers = """{"invitations":[{"id":"o1","spaceName":"Rodina",$offer},
            {"id":"o2",$offer,$project},{"id":"o3",$offer}]}"""
        assertEquals(
            listOf("Rodina" to null, "Chalupa" to SpaceProject("p1", "Chalupa"), "" to null),
            repository(recorder(body = offers)).offers().content().map { it.spaceName to it.project },
        )
    }

    @Test fun `an acceptance says which project it gave when the server names one`() = runTest {
        listOf(
            "" to null,
            "accepted" to null,
            """{"ok":true}""" to null,
            """{"spaceId":"s1"}""" to null,
            """{"spaceId":"s1","project":{"id":"p1","name":"Chalupa"}}""" to
                AcceptedInvitation("s1", SpaceProject("p1", "Chalupa")),
        ).forEach { (body, accepted) ->
            assertEquals(accepted, repository(recorder(body = body)).accept("o1").done(), body)
        }
    }

    @Test fun `a leave and an acceptance stand when the list of spaces cannot be read after them`() = runTest {
        listOf<suspend (HttpSpacesRepository) -> RepositoryResult<SpaceOutcome<Any?>>>(
            { it.leave("s1") },
            { it.accept("o1") },
        ).forEach { call ->
            val recorder = Recorder { request ->
                if (request.url.encodedPath == "/api/spaces") {
                    json("", HttpStatusCode.InternalServerError)
                } else {
                    json("""{"ok":true}""")
                }
            }
            assertIs<SpaceOutcome.Done<Any?>>(call(repository(recorder)).content())
            assertEquals("/api/spaces", recorder.requests.last().url.encodedPath)
        }
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test fun `after a leave the space is named as lost`() = runTest {
        val recorder = Recorder { request ->
            json(if (request.url.encodedPath == "/api/spaces") """{"spaces":[]}""" else """{"ok":true}""")
        }
        val lost = mutableListOf<String>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            recorder.api.lostSpaces.collect { lost += it }
        }

        repository(recorder).leave("s1").done()

        assertEquals(listOf("s1"), lost)
    }

    @Test fun `each refusal code of the server is its own refusal on every write`() = runTest {
        val refusals = listOf(
            HttpStatusCode.NotFound to ("not_found" to SpaceRefusal.NOT_FOUND),
            HttpStatusCode.Forbidden to ("space_owner_required" to SpaceRefusal.OWNER_REQUIRED),
            HttpStatusCode.Conflict to ("space_owner_cannot_leave" to SpaceRefusal.OWNER_CANNOT_LEAVE),
            HttpStatusCode.Conflict to ("space_member_is_owner" to SpaceRefusal.MEMBER_IS_OWNER),
            HttpStatusCode.TooManyRequests to ("rate_limited" to SpaceRefusal.RATE_LIMITED),
            HttpStatusCode.BadRequest to ("validation_failed" to SpaceRefusal.VALIDATION_FAILED),
            HttpStatusCode.Conflict to ("project_transfer_running" to SpaceRefusal.TRANSFER_RUNNING),
        )

        refusals.forEach { (status, coded) ->
            val (code, refusal) = coded
            val repository = repository(recorder(status, refusalBody(code)))
            val answers = listOf(
                repository.create("A"),
                repository.update("s1", SpaceProfileChange(name = "A")),
                repository.delete("s1", "A"),
                repository.members("s1"),
                repository.invitations("s1"),
                repository.invite("s1", "a@example.com", SpaceRole.EDITOR),
                repository.revoke("s1", "i1"),
                repository.changeRole("s1", "u2", SpaceRole.EDITOR),
                repository.remove("s1", "u2"),
                repository.transferOwnership("s1", "u2"),
                repository.leave("s1"),
                repository.accept("o1"),
                repository.decline("o1"),
                repository.feedLink("s1"),
                repository.replaceFeedLink("s1"),
                repository.revokeFeedLink("s1"),
                repository.writeThrough("s1"),
                repository.setWriteThrough("s1", true),
            )
            answers.forEach { assertEquals(SpaceOutcome.Refused(refusal), it.content(), code) }
        }
    }

    @Test fun `a not found answer without a body is the not found refusal`() = runTest {
        val repository = repository(recorder(HttpStatusCode.NotFound, ""))

        assertEquals(SpaceOutcome.Refused(SpaceRefusal.NOT_FOUND), repository.accept("o1").content())
    }

    @Test fun `a failure without a known code stays its kind`() = runTest {
        val answers = listOf(
            HttpStatusCode.Forbidden to FailureKind.UNAUTHORIZED,
            HttpStatusCode.BadRequest to FailureKind.REJECTED,
            HttpStatusCode.InternalServerError to FailureKind.UNAVAILABLE,
        )

        answers.forEach { (status, kind) ->
            val repository = repository(recorder(status, refusalBody("something_else")))
            assertEquals(RepositoryResult.Failure(kind), repository.leave("s1"), status.toString())
            assertEquals(RepositoryResult.Failure(kind), repository.spaces(), status.toString())
        }
    }

    @Test fun `an unreadable answer is invalid data`() = runTest {
        val repository = repository(recorder(body = """{"members":[{"userId":"u1"}]}"""))

        assertEquals(RepositoryResult.Failure(FailureKind.INVALID_DATA), repository.members("s1"))
        assertNull((repository.offers() as? RepositoryResult.Content)?.value)
    }
}

/** The three reads of the spaces are kept on the device and every write of them waits for the server. */
@OptIn(ExperimentalCoroutinesApi::class)
class HttpSpacesRepositoryOfflineTest {
    private val directory = newTestDirectory()
    private val requests = mutableListOf<String>()
    private var reachable = true
    private var members = MEMBERS
    private var answersRefused = false

    private fun TestScope.repository(): HttpSpacesRepository {
        val engine = MockEngine { request ->
            if (!reachable) error("no network")
            requests += "${request.method.value} ${request.url.encodedPath}"
            val path = request.url.encodedPath
            if (answersRefused && path.startsWith("/api/space-invitations/")) {
                return@MockEngine respond(refusalBody("not_found"), HttpStatusCode.NotFound)
            }
            val body = when (request.url.encodedPath) {
                "/api/spaces" -> if (request.method == HttpMethod.Get) SPACES else """{"space":$SPACE}"""
                "/api/spaces/s1/members" -> members
                "/api/space-invitations" -> OFFERS
                else -> """{"ok":true}"""
            }
            respond(body, HttpStatusCode.OK, headersOf(HttpHeaders.ContentType, "application/json"))
        }
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        val layer = OfflineLayer(OfflineStore(directory, StandardTestDispatcher(testScheduler)), backgroundScope)
        return HttpSpacesRepository(AuthenticatedApi(ApiClient(engine), storage, offline = layer) {})
    }

    private fun <T> RepositoryResult<T>.content(): T = assertIs<RepositoryResult.Content<T>>(this).value

    @Test fun `the spaces the members and the invitations are answered without a connection`() = runTest {
        val repository = repository()
        val spaces = repository.spaces().content()
        val members = repository.members("s1").content()
        val offers = repository.offers().content()
        val sent = requests.size
        reachable = false

        assertEquals(spaces, repository.spaces().content())
        assertEquals(members, repository.members("s1").content())
        assertEquals(offers, repository.offers().content())
        assertEquals(sent, requests.size)
    }

    @Test fun `after a refused answer to an invitation the list is read from the server`() = runTest {
        listOf<suspend (HttpSpacesRepository) -> RepositoryResult<SpaceOutcome<Any?>>>(
            { it.accept("o1") },
            { it.decline("o1") },
        ).forEach { answer ->
            val repository = repository()
            repository.offers().content()
            answersRefused = true
            assertEquals(SpaceOutcome.Refused(SpaceRefusal.NOT_FOUND), answer(repository).content())
            requests.clear()

            repository.offers().content()

            assertEquals(listOf("GET /api/space-invitations"), requests)
        }
    }

    @Test fun `the current members are read from the server past the kept answer which stays as it was`() = runTest {
        val repository = repository()
        val kept = repository.members("s1").content()
        members = MEMBERS.replace("\"left\"", "\"active\"")

        val current = assertIs<SpaceOutcome.Done<List<SpaceMember>>>(repository.currentMembers("s1").content()).value

        assertEquals(SpaceMemberState.ACTIVE, current.single { it.userId == "u3" }.state)
        assertEquals(kept, repository.members("s1").content())
        assertEquals(listOf("GET /api/spaces/s1/members", "GET /api/spaces/s1/members"), requests)

        reachable = false
        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), repository.currentMembers("s1"))
    }

    @Test fun `a write without a connection fails as unavailable and is not queued`() = runTest {
        val repository = repository()
        repository.spaces()
        reachable = false

        val writes = listOf(
            repository.create("A"),
            repository.update("s1", SpaceProfileChange(name = "A")),
            repository.delete("s1", "A"),
            repository.invite("s1", "a@example.com", SpaceRole.EDITOR),
            repository.revoke("s1", "i1"),
            repository.changeRole("s1", "u2", SpaceRole.VIEWER),
            repository.remove("s1", "u2"),
            repository.transferOwnership("s1", "u2"),
            repository.leave("s1"),
            repository.accept("o1"),
            repository.decline("o1"),
            repository.replaceFeedLink("s1"),
            repository.revokeFeedLink("s1"),
            repository.setWriteThrough("s1", true),
        )

        writes.forEach { assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), it) }
        reachable = true
        repository.spaces()
        assertEquals(listOf("GET /api/spaces"), requests)
    }

    @Test fun `no route of the spaces is a queued write`() {
        val writes = listOf(
            HttpMethod.Post to "/api/spaces",
            HttpMethod.Patch to "/api/spaces/s1",
            HttpMethod.Delete to "/api/spaces/s1",
            HttpMethod.Post to "/api/spaces/s1/invitations",
            HttpMethod.Post to "/api/spaces/s1/invitations/i1/revoke",
            HttpMethod.Patch to "/api/spaces/s1/members/u2",
            HttpMethod.Post to "/api/spaces/s1/members/u2/remove",
            HttpMethod.Post to "/api/spaces/s1/ownership",
            HttpMethod.Post to "/api/spaces/s1/leave",
            HttpMethod.Post to "/api/space-invitations/o1/accept",
            HttpMethod.Post to "/api/space-invitations/o1/decline",
            HttpMethod.Post to "/api/spaces/s1/api/calendar/feed-link",
            HttpMethod.Delete to "/api/spaces/s1/api/calendar/feed-link",
            HttpMethod.Put to "/api/spaces/s1/api/calendar/write-through",
        )

        assertEquals(writes.map { null }, writes.map { (method, path) -> QueuedRoute.of(method, path) })
    }
}
