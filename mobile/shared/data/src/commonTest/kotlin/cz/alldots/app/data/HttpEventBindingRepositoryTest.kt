package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.EventBinding
import cz.alldots.app.domain.EventBindingState
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

class HttpEventBindingRepositoryTest {
    private fun binding(state: String, userId: String?, privateDetails: Boolean, writeThrough: Boolean) =
        """{"state":"$state","userId":${userId?.let { "\"$it\"" }},"privateDetails":$privateDetails,""" +
            """"writeThrough":$writeThrough}"""

    @Test fun `the binding of a space event is read from its route in the form of the space`() = runTest {
        val recorder = Recorder { json(binding("active", "u3", privateDetails = true, writeThrough = false)) }

        val result = HttpEventBindingRepository(recorder.api.inSpace("s1")).binding("e1")

        val request = recorder.requests.single()
        assertEquals("GET /api/spaces/s1/api/events/e1/binding", "${request.method.value} ${request.url.encodedPath}")
        assertEquals(
            RepositoryResult.Content(EventBinding(EventBindingState.ACTIVE, "u3", true, false)),
            result,
        )
    }

    @Test fun `an ended binding and one whose member is gone are read as they are`() = runTest {
        val ended = Recorder { json(binding("ended", null, privateDetails = false, writeThrough = true)) }

        assertEquals(
            RepositoryResult.Content(EventBinding(EventBindingState.ENDED, null, false, true)),
            HttpEventBindingRepository(ended.api.inSpace("s1")).binding("e1"),
        )
    }

    @Test fun `an event without a binding is no binding and other failures keep their kind`() = runTest {
        val none = Recorder { json("""{"error":{"code":"not_found"}}""", HttpStatusCode.NotFound) }
        assertEquals(RepositoryResult.Content(null), HttpEventBindingRepository(none.api.inSpace("s1")).binding("e1"))

        val unreachable = Recorder { json("{}", HttpStatusCode.InternalServerError) }
        assertEquals(
            RepositoryResult.Failure(FailureKind.UNAVAILABLE),
            HttpEventBindingRepository(unreachable.api.inSpace("s1")).binding("e1"),
        )
    }

    @Test fun `an answer the app cannot read is invalid data`() = runTest {
        val unknown = Recorder { json(binding("paused", "u3", privateDetails = false, writeThrough = false)) }
        val broken = Recorder { json("{}") }

        listOf(unknown, broken).forEach {
            assertEquals(
                RepositoryResult.Failure(FailureKind.INVALID_DATA),
                HttpEventBindingRepository(it.api.inSpace("s1")).binding("e1"),
            )
        }
    }
}
