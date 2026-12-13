package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

private const val APP_MODULE_DISABLED =
    """{"error":{"code":"app_module_disabled","message":"Database d1 is closed."}}"""
private val AUDIO = RawBody("audio/mp4", byteArrayOf(1, 2, 3))

/** Whether a refusal of the server reads as a closed app module or as the session it is keyed on. */
class AppModuleRefusalTest {
    /** Sends one request that the server answers with [status] and [body], as a `send` and as an `upload`. */
    private suspend fun answers(status: HttpStatusCode, body: String): Triple<ApiResponse, ApiResponse, Int> {
        val recorder = Recorder { json(body, status) }
        val sent = recorder.api.send(HttpMethod.Post, "/api/databases/d1/items", body = "{}")
        val uploaded = recorder.api.upload("/api/recordings", AUDIO, emptyList())
        return Triple(sent, uploaded, recorder.rejected)
    }

    @Test fun `a refusal of a switched-off app module reads as not found and keeps its status and body`() = runTest {
        val (sent, uploaded, rejected) = answers(HttpStatusCode.Forbidden, APP_MODULE_DISABLED)

        assertEquals(ApiResponse.Failure(FailureKind.NOT_FOUND, 403, APP_MODULE_DISABLED), sent)
        assertEquals(ApiResponse.Failure(FailureKind.NOT_FOUND, 403, APP_MODULE_DISABLED), uploaded)
        assertEquals(0, rejected, "The session is valid; only a 401 signs the window out")
    }

    @Test fun `with the app module on the same requests succeed`() = runTest {
        val (sent, uploaded, rejected) = answers(HttpStatusCode.Created, """{"id":"i1"}""")

        assertEquals(ApiResponse.Success(201, """{"id":"i1"}"""), sent)
        assertEquals(ApiResponse.Success(201, """{"id":"i1"}"""), uploaded)
        assertEquals(0, rejected)
    }

    @Test fun `every other refusal keeps the kind of its status`() = runTest {
        val others = listOf(
            HttpStatusCode.Forbidden to """{"error":{"code":"owner_violation"}}""",
            HttpStatusCode.Forbidden to "{}",
            HttpStatusCode.Forbidden to "not json",
            HttpStatusCode.Forbidden to "",
            HttpStatusCode.Unauthorized to APP_MODULE_DISABLED,
            HttpStatusCode.Conflict to APP_MODULE_DISABLED,
        )
        for ((status, body) in others) {
            val (sent, uploaded, rejected) = answers(status, body)

            val expected = failureKind(status)
            assertEquals(expected, (sent as ApiResponse.Failure).kind, "send $status $body")
            assertEquals(expected, (uploaded as ApiResponse.Failure).kind, "upload $status $body")
            assertEquals(status.value, sent.status)
            assertEquals(if (status == HttpStatusCode.Unauthorized) 2 else 0, rejected, "$status $body")
        }
    }

    @Test fun `the status alone still decides the kind`() {
        assertEquals(FailureKind.UNAUTHORIZED, failureKind(HttpStatusCode.Forbidden))
    }
}
