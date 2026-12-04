package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.AttendanceAnswer
import cz.alldots.app.domain.AttendanceStatus
import cz.alldots.app.domain.EventAttendance
import cz.alldots.app.domain.EventAttendee
import cz.alldots.app.domain.EventInvitee
import cz.alldots.app.domain.EventOrganizer
import cz.alldots.app.domain.RepositoryResult
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

private const val ATTENDANCE =
    """{"organizer":{"name":"Daniel","email":"daniel@example.test","isSelf":false},"attendees":[""" +
        """{"name":"Me","email":"me@example.test","isSelf":true,"status":"accepted","personId":null},""" +
        """{"name":null,"email":"eva@example.test","isSelf":false,"status":"tentative"},""" +
        """{"name":"Jana","email":null,"isSelf":false,"status":"declined"},""" +
        """{"name":"Petr","email":"petr@example.test","isSelf":false,"status":"needsAction","personId":"p-petr"},""" +
        """{"name":"Odd","email":"odd@example.test","isSelf":false,"status":null},""" +
        """{"name":"New","email":"new@example.test","isSelf":false,"status":"delegated"}],""" +
        """"canRespond":true,"canInvite":true,"canRemove":false,"recurring":true}"""

class HttpEventAttendanceRepositoryTest {
    private val requests = mutableListOf<HttpRequestData>()
    private val bodies = mutableListOf<String>()
    private var handler: suspend MockRequestHandleScope.(HttpRequestData) -> HttpResponseData = { json(ATTENDANCE) }

    private fun repository(): HttpEventAttendanceRepository {
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        val engine = MockEngine { request ->
            requests += request
            bodies += request.body.toByteArray().decodeToString()
            handler(request)
        }
        return HttpEventAttendanceRepository(AuthenticatedApi(ApiClient(engine), storage) {})
    }

    private fun MockRequestHandleScope.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))

    @Test fun `the attendance is read with every status and the organizer`() = runTest {
        val result = repository().attendance("s1@2026-11-24")

        assertEquals(
            EventAttendance(
                organizer = EventOrganizer("Daniel", "daniel@example.test", isSelf = false),
                attendees = listOf(
                    EventAttendee("Me", "me@example.test", AttendanceStatus.ACCEPTED, isSelf = true),
                    EventAttendee(null, "eva@example.test", AttendanceStatus.TENTATIVE, isSelf = false),
                    EventAttendee("Jana", null, AttendanceStatus.DECLINED, isSelf = false),
                    EventAttendee("Petr", "petr@example.test", AttendanceStatus.NEEDS_ACTION, isSelf = false, "p-petr"),
                    EventAttendee("Odd", "odd@example.test", AttendanceStatus.UNKNOWN, isSelf = false),
                    EventAttendee("New", "new@example.test", AttendanceStatus.UNKNOWN, isSelf = false),
                ),
                canRespond = true,
                recurring = true,
                canInvite = true,
                canRemove = false,
            ),
            assertIs<RepositoryResult.Content<EventAttendance>>(result).value,
        )
        assertEquals(HttpMethod.Get, requests.single().method)
        assertEquals("/api/calendar/events/s1@2026-11-24/attendance", requests.single().url.encodedPath)
    }

    @Test fun `an event outside an account calendar has no organizer and no attendees`() = runTest {
        handler = { json("""{"organizer":null,"attendees":[],"canRespond":false,"recurring":false}""") }
        val result = repository().attendance("e1")
        assertEquals(
            EventAttendance(null, emptyList(), canRespond = false, recurring = false),
            assertIs<RepositoryResult.Content<EventAttendance>>(result).value,
        )
    }

    @Test fun `a missing event and an unreadable answer are failures`() = runTest {
        handler = { json("""{"error":"notFound"}""", HttpStatusCode.NotFound) }
        assertEquals(FailureKind.NOT_FOUND, assertIs<RepositoryResult.Failure>(repository().attendance("e9")).kind)

        handler = { json("""{"attendees":"nope"}""") }
        assertEquals(FailureKind.INVALID_DATA, assertIs<RepositoryResult.Failure>(repository().attendance("e1")).kind)
    }

    @Test fun `each answer is sent with its wire name and only an occurrence answer names it`() = runTest {
        handler = { json("""{"queued":true}""", HttpStatusCode.Accepted) }
        val repository = repository()
        listOf(
            Triple(AttendanceAnswer.ACCEPT, false, """{"response":"accepted"}"""),
            Triple(AttendanceAnswer.TENTATIVE, true, """{"response":"tentative","onlyOccurrence":true}"""),
            Triple(AttendanceAnswer.DECLINE, false, """{"response":"declined"}"""),
        ).forEachIndexed { index, (answer, onlyOccurrence, body) ->
            assertEquals(RepositoryResult.Content(Unit), repository.respond("e1", answer, onlyOccurrence))
            assertEquals(HttpMethod.Post, requests[index].method)
            assertEquals("/api/calendar/events/e1/attendance/respond", requests[index].url.encodedPath)
            assertEquals(Json.parseToJsonElement(body), Json.parseToJsonElement(bodies[index]))
        }
    }

    @Test fun `an answer the meeting already held is done too`() = runTest {
        handler = { json("""{"queued":false}""") }
        assertEquals(RepositoryResult.Content(Unit), repository().respond("e1", AttendanceAnswer.ACCEPT, false))
    }

    @Test fun `an answer the server refuses is a failure`() = runTest {
        handler = { json("""{"error":"conflict"}""", HttpStatusCode.Conflict) }
        val result = repository().respond("e1", AttendanceAnswer.ACCEPT, false)
        assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(result).kind)
    }

    @Test fun `an invitee change is sent with only what it holds`() = runTest {
        handler = { json("""{"queued":true}""", HttpStatusCode.Accepted) }
        val repository = repository()
        val eva = EventInvitee("eva@example.test", "Eva", "p-eva")
        val typed = EventInvitee("new@example.test", null, null)
        listOf(
            InviteesCall(listOf(eva, typed), emptyList(), false, null) to
                """{"add":[{"email":"eva@example.test","name":"Eva","personId":"p-eva"},""" +
                """{"email":"new@example.test"}]}""",
            InviteesCall(emptyList(), listOf("petr@example.test"), true, null) to
                """{"remove":["petr@example.test"],"onlyOccurrence":true}""",
            InviteesCall(listOf(eva), listOf("petr@example.test"), false, "m2") to
                """{"add":[{"email":"eva@example.test","name":"Eva","personId":"p-eva"}],""" +
                """"remove":["petr@example.test"],"mailboxId":"m2"}""",
        ).forEachIndexed { index, (call, body) ->
            val result = repository.changeInvitees("s1@2026-11-24", call.add, call.remove, call.only, call.mailbox)
            assertEquals(RepositoryResult.Content(Unit), result)
            assertEquals(HttpMethod.Post, requests[index].method)
            assertEquals("/api/calendar/events/s1@2026-11-24/attendance/invitees", requests[index].url.encodedPath)
            assertEquals(Json.parseToJsonElement(body), Json.parseToJsonElement(bodies[index]))
        }
    }

    @Test fun `an invitee change the server refuses is a failure and one by mail is done at once`() = runTest {
        handler = { json("""{"error":"conflict"}""", HttpStatusCode.Conflict) }
        val refused = repository().changeInvitees("e1", emptyList(), listOf("a@b.test"), false, null)
        assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(refused).kind)

        handler = { json("""{"queued":false}""") }
        val invite = listOf(EventInvitee("a@b.test", null, "p-a"))
        val result = repository().changeInvitees("e1", invite, emptyList(), false, null)
        assertEquals(RepositoryResult.Content(Unit), result)
    }

    private data class InviteesCall(
        val add: List<EventInvitee>,
        val remove: List<String>,
        val only: Boolean,
        val mailbox: String?,
    )
}
