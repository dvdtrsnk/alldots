package cz.alldots.app.data

import cz.alldots.app.core.EventLock
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.EventBinding
import cz.alldots.app.domain.EventBindingRole
import cz.alldots.app.domain.EventBindingState
import cz.alldots.app.domain.EventBindings
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

class HttpEventBindingRepositoryTest {
    private fun binding(id: String, role: String, state: String, userId: String?) =
        """{"id":"$id","role":"$role","state":"$state","userId":${userId?.let { "\"$it\"" }}}"""

    private fun answer(
        bindings: List<String>,
        privateDetails: Boolean = false,
        writeThrough: Boolean = false,
        canChange: Boolean = true,
        lock: String? = null,
    ) = """{"bindings":[${bindings.joinToString(",")}],"privateDetails":$privateDetails,""" +
        """"writeThrough":$writeThrough,"canChange":$canChange,"lock":${lock?.let { "\"$it\"" }}}"""

    @Test fun `the bindings of a space event are read from their route in the form of the space`() = runTest {
        val recorder = Recorder {
            json(
                answer(
                    listOf(
                        binding("b1", "sourceOfTruth", "active", "u3"),
                        binding("b2", "observer", "active", "u1"),
                        binding("b3", "attendee", "ended", "u4"),
                    ),
                    privateDetails = true,
                    writeThrough = true,
                    canChange = false,
                    lock = "guestsInvited",
                ),
            )
        }

        val result = HttpEventBindingRepository(recorder.api.inSpace("s1")).bindings("e1")

        val request = recorder.requests.single()
        assertEquals("GET /api/spaces/s1/api/events/e1/bindings", "${request.method.value} ${request.url.encodedPath}")
        assertEquals(
            RepositoryResult.Content(
                EventBindings(
                    listOf(
                        EventBinding(EventBindingRole.SOURCE_OF_TRUTH, EventBindingState.ACTIVE, "u3"),
                        EventBinding(EventBindingRole.OBSERVER, EventBindingState.ACTIVE, "u1"),
                        EventBinding(EventBindingRole.ATTENDEE, EventBindingState.ENDED, "u4"),
                    ),
                    privateDetails = true,
                    writeThrough = true,
                    canChange = false,
                    lock = EventLock.GUESTS_INVITED,
                ),
            ),
            result,
        )
    }

    @Test fun `an event without bindings and one whose member is gone are read as they are`() = runTest {
        val none = Recorder { json(answer(emptyList())) }
        assertEquals(
            RepositoryResult.Content(
                EventBindings(emptyList(), privateDetails = false, writeThrough = false, canChange = true, lock = null),
            ),
            HttpEventBindingRepository(none.api.inSpace("s1")).bindings("e1"),
        )

        val gone = Recorder { json(answer(listOf(binding("b1", "sourceOfTruth", "ended", null)))) }
        assertEquals(
            RepositoryResult.Content(
                EventBindings(
                    listOf(EventBinding(EventBindingRole.SOURCE_OF_TRUTH, EventBindingState.ENDED, null)),
                    privateDetails = false,
                    writeThrough = false,
                    canChange = true,
                    lock = null,
                ),
            ),
            HttpEventBindingRepository(gone.api.inSpace("s1")).bindings("e1"),
        )
    }

    @Test fun `an answer that does not say what the person may change is read without it`() = runTest {
        val old = Recorder { json("""{"bindings":[],"privateDetails":false,"writeThrough":false}""") }

        assertEquals(
            RepositoryResult.Content(
                EventBindings(emptyList(), privateDetails = false, writeThrough = false, canChange = null, lock = null),
            ),
            HttpEventBindingRepository(old.api.inSpace("s1")).bindings("e1"),
        )
    }

    @Test fun `an unknown event has no bindings and other failures keep their kind`() = runTest {
        val unknown = Recorder { json("""{"error":{"code":"not_found"}}""", HttpStatusCode.NotFound) }
        assertEquals(
            RepositoryResult.Content(
                EventBindings(emptyList(), privateDetails = false, writeThrough = false, canChange = true, lock = null),
            ),
            HttpEventBindingRepository(unknown.api.inSpace("s1")).bindings("e1"),
        )

        val unreachable = Recorder { json("{}", HttpStatusCode.InternalServerError) }
        assertEquals(
            RepositoryResult.Failure(FailureKind.UNAVAILABLE),
            HttpEventBindingRepository(unreachable.api.inSpace("s1")).bindings("e1"),
        )
    }

    @Test fun `an answer the app cannot read is invalid data`() = runTest {
        val unknownRole = Recorder { json(answer(listOf(binding("b1", "mirror", "active", "u3")))) }
        val unknownState = Recorder { json(answer(listOf(binding("b1", "observer", "paused", "u3")))) }
        val oneUnknownAmongKnown = Recorder {
            json(answer(listOf(binding("b1", "observer", "active", "u3"), binding("b2", "mirror", "active", "u4"))))
        }
        val unknownLock = Recorder { json(answer(emptyList(), canChange = false, lock = "frozen")) }
        val broken = Recorder { json("{}") }

        listOf(unknownRole, unknownState, oneUnknownAmongKnown, unknownLock, broken).forEach {
            assertEquals(
                RepositoryResult.Failure(FailureKind.INVALID_DATA),
                HttpEventBindingRepository(it.api.inSpace("s1")).bindings("e1"),
            )
        }
    }

    @Test fun `each lock is read by its name`() = runTest {
        val locks = mapOf(
            "organizedByOthers" to EventLock.ORGANIZED_BY_OTHERS,
            "readOnlyCalendar" to EventLock.READ_ONLY_CALENDAR,
            "guestsInvited" to EventLock.GUESTS_INVITED,
        )
        locks.forEach { (wire, lock) ->
            val recorder = Recorder { json(answer(emptyList(), canChange = false, lock = wire)) }
            val result = HttpEventBindingRepository(recorder.api.inSpace("s1")).bindings("e1")
            assertEquals(lock, (result as RepositoryResult.Content).value.lock)
        }
    }
}
