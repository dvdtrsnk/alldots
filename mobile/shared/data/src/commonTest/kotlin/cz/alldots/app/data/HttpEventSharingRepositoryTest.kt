package cz.alldots.app.data

import cz.alldots.app.core.EventShareRefusal
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.EventShareOutcome
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedEvent
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

class HttpEventSharingRepositoryTest {
    private fun refusing(status: HttpStatusCode, error: String) = Recorder { json("""{"error":$error}""", status) }

    private fun notAttachable(reason: String) =
        """{"code":"event_not_attachable","message":"No","details":{"reason":"$reason"}}"""

    @Test fun `sharing posts the space the project and the private choice to the event and answers the space event`() =
        runTest {
            val recorder = Recorder { json("""{"spaceId":"s1","eventId":"space-e1"}""") }

            val result = HttpEventSharingRepository(recorder.api).share("e1", "s1", "p1", privateDetails = true)

            val request = recorder.requests.single()
            assertEquals("POST /api/events/e1/attach-to-space", "${request.method.value} ${request.url.encodedPath}")
            val body = recorder.bodyJson()
            assertEquals(setOf("spaceId", "projectId", "privateDetails"), body.keys)
            assertEquals("s1", body.getValue("spaceId").jsonPrimitive.content)
            assertEquals("p1", body.getValue("projectId").jsonPrimitive.content)
            assertEquals(true, body.getValue("privateDetails").jsonPrimitive.boolean)
            val shared = EventShareOutcome.Shared(SharedEvent("s1", "space-e1"))
            assertEquals(RepositoryResult.Content(shared), result)
        }

    @Test fun `no project is sent as null`() = runTest {
        val recorder = Recorder { json("""{"spaceId":"s1","eventId":"space-e1"}""") }

        HttpEventSharingRepository(recorder.api).share("e1", "s1", null, privateDetails = false)

        assertEquals(JsonNull, recorder.bodyJson().getValue("projectId"))
        assertEquals(false, recorder.bodyJson().getValue("privateDetails").jsonPrimitive.boolean)
    }

    @Test fun `each refusal of the route is a refusal that keeps its reason`() = runTest {
        val cases = listOf(
            Triple(
                HttpStatusCode.NotFound,
                """{"code":"not_found","message":"Not found"}""",
                EventShareRefusal.NOT_FOUND,
            ),
            Triple(
                HttpStatusCode.Forbidden,
                """{"code":"space_read_only","message":"Read-only"}""",
                EventShareRefusal.SPACE_READ_ONLY,
            ),
            Triple(
                HttpStatusCode.Conflict,
                notAttachable("notAccountCalendar"),
                EventShareRefusal.NOT_ACCOUNT_CALENDAR,
            ),
            Triple(HttpStatusCode.Conflict, notAttachable("readOnlyCalendar"), EventShareRefusal.READ_ONLY_CALENDAR),
            Triple(HttpStatusCode.Conflict, notAttachable("invitation"), EventShareRefusal.INVITATION),
            Triple(HttpStatusCode.Conflict, notAttachable("linkedContent"), EventShareRefusal.LINKED_CONTENT),
            Triple(
                HttpStatusCode.BadRequest,
                """{"code":"validation_failed","message":"No","details":{"field":"projectId"}}""",
                EventShareRefusal.PROJECT_NOT_IN_SPACE,
            ),
        )
        for ((status, error, refusal) in cases) {
            val result = HttpEventSharingRepository(refusing(status, error).api).share("e1", "s1", null, false)

            assertEquals(RepositoryResult.Content(EventShareOutcome.Refused(refusal)), result, "$status $refusal")
        }
    }

    @Test fun `a failure that is no refusal of the route keeps its kind`() = runTest {
        val cases = listOf(
            HttpStatusCode.Conflict to """{"code":"conflict","message":"Changed while it was being attached"}""",
            HttpStatusCode.Conflict to notAttachable("somethingNew"),
            HttpStatusCode.BadRequest to
                """{"code":"validation_failed","message":"No","details":{"field":"spaceId"}}""",
            HttpStatusCode.InternalServerError to """{"code":"internal","message":"No"}""",
        )
        for ((status, error) in cases) {
            val result = HttpEventSharingRepository(refusing(status, error).api).share("e1", "s1", null, false)

            assertIs<RepositoryResult.Failure>(result, "$status $error")
        }
    }

    @Test fun `an answer the app cannot read is invalid data`() = runTest {
        val recorder = Recorder { json("""{"spaceId":"s1"}""") }

        val result = HttpEventSharingRepository(recorder.api).share("e1", "s1", null, false)

        assertEquals(RepositoryResult.Failure(FailureKind.INVALID_DATA), result)
    }
}
