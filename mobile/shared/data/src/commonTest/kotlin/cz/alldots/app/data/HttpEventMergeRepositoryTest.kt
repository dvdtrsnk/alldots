package cz.alldots.app.data

import cz.alldots.app.core.EventMergeRefusal
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.EventMergeOutcome
import cz.alldots.app.domain.EventMergeProposal
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedEvent
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

class HttpEventMergeRepositoryTest {
    private fun refusing(status: HttpStatusCode, error: String) = Recorder { json("""{"error":$error}""", status) }

    private fun notMergeable(reason: String) =
        """{"code":"event_not_mergeable","message":"No","details":{"reason":"$reason"}}"""

    private val notFound = """{"code":"not_found","message":"Not found"}"""

    private val serverFailure = """{"code":"internal","message":"No"}"""

    private fun Recorder.request(): String = requests.single().let { "${it.method.value} ${it.url.encodedPath}" }

    @Test fun `the proposals of an event are listed in the order the server names them`() = runTest {
        val recorder = Recorder {
            json(
                """[{"id":"m1","spaceId":"s1","spaceName":"Family","spaceEventId":"e-s1","spaceEventName":"Dentist"},
                    {"id":"m2","spaceId":"s2","spaceName":"Club","spaceEventId":"e-s2","spaceEventName":"Training"}]""",
            )
        }

        val result = HttpEventMergeRepository(recorder.api).proposals("e1")

        assertEquals("GET /api/events/e1/merge-proposals", recorder.request())
        val proposals = listOf(
            EventMergeProposal("m1", "s1", "Family", "e-s1", "Dentist"),
            EventMergeProposal("m2", "s2", "Club", "e-s2", "Training"),
        )
        assertEquals(RepositoryResult.Content(proposals), result)
    }

    @Test fun `a list the app cannot read is invalid data`() = runTest {
        val recorder = Recorder { json("""[{"id":"m1"}]""") }

        val result = HttpEventMergeRepository(recorder.api).proposals("e1")

        assertEquals(RepositoryResult.Failure(FailureKind.INVALID_DATA), result)
    }

    @Test fun `accepting posts to the proposal and answers the space event`() = runTest {
        val recorder = Recorder { json("""{"spaceId":"s1","eventId":"e-s1"}""") }

        val result = HttpEventMergeRepository(recorder.api).accept("m1")

        assertEquals("POST /api/calendar/merge-proposals/m1/accept", recorder.request())
        assertEquals(RepositoryResult.Content(EventMergeOutcome.Merged(SharedEvent("s1", "e-s1"))), result)
    }

    @Test fun `each answer of accept that says why nothing merged keeps its reason`() = runTest {
        val cases = listOf(
            Triple(HttpStatusCode.NotFound, notFound, EventMergeOutcome.Gone),
            Triple(
                HttpStatusCode.Conflict,
                notMergeable("linkedContent"),
                EventMergeOutcome.Refused(EventMergeRefusal.LINKED_CONTENT),
            ),
            Triple(
                HttpStatusCode.Conflict,
                notMergeable("spaceEventGone"),
                EventMergeOutcome.Refused(EventMergeRefusal.SPACE_EVENT_GONE),
            ),
            Triple(
                HttpStatusCode.Conflict,
                notMergeable("notPairable"),
                EventMergeOutcome.Refused(EventMergeRefusal.NOT_PAIRABLE),
            ),
        )
        for ((status, error, outcome) in cases) {
            val result = HttpEventMergeRepository(refusing(status, error).api).accept("m1")

            assertEquals(RepositoryResult.Content(outcome), result, "$status $error")
        }
    }

    @Test fun `a failure of accept that is no answer about the proposal keeps its kind`() = runTest {
        val cases = listOf(
            HttpStatusCode.Conflict to notMergeable("somethingNew"),
            HttpStatusCode.Conflict to """{"code":"conflict","message":"Changed meanwhile"}""",
            HttpStatusCode.InternalServerError to serverFailure,
        )
        for ((status, error) in cases) {
            val result = HttpEventMergeRepository(refusing(status, error).api).accept("m1")

            assertIs<RepositoryResult.Failure>(result, "$status $error")
        }
    }

    @Test fun `dismissing posts to the proposal and a proposal that is not open counts as dismissed`() = runTest {
        val cases = listOf(
            HttpStatusCode.OK to """{"id":"m1","state":"dismissed"}""",
            HttpStatusCode.NotFound to """{"error":$notFound}""",
        )
        for ((status, body) in cases) {
            val recorder = Recorder { json(body, status) }

            val result = HttpEventMergeRepository(recorder.api).dismiss("m1")

            assertEquals("POST /api/calendar/merge-proposals/m1/dismiss", recorder.request(), "$status")
            assertEquals(RepositoryResult.Content(Unit), result, "$status")
        }
    }

    @Test fun `a dismissal the server did not take is a failure`() = runTest {
        val recorder = refusing(HttpStatusCode.InternalServerError, serverFailure)

        val result = HttpEventMergeRepository(recorder.api).dismiss("m1")

        assertIs<RepositoryResult.Failure>(result)
    }
}
