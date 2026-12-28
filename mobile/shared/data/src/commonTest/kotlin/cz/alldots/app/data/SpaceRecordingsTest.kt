package cz.alldots.app.data

import cz.alldots.app.core.CapturedAudio
import cz.alldots.app.core.PlaybackSource
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

private const val SPACE = "/api/spaces/$SPACE_A"

private val TAKE = CapturedAudio("/tmp/take.m4a", "take.m4a", "audio/mp4", "2026-10-16T10:00:00+02:00", 42)

class SpaceRecordingsTest {
    private val recorder = Recorder { json("{}", HttpStatusCode.OK) }
    private val api get() = recorder.api.inSpace(SPACE_A)

    private fun sent() = recorder.requests.map { it.method to it.url.encodedPath }

    @Test
    fun `the recordings of a space are listed and uploaded in the space`() = runTest {
        val recordings = HttpRecordingsRepository(api) { byteArrayOf(1) }

        recordings.list(eventId = null)
        recordings.upload(TAKE, null)

        assertEquals(
            listOf(HttpMethod.Get to "$SPACE/api/transcripts", HttpMethod.Post to "$SPACE/api/recordings"),
            sent(),
        )
        assertEquals("take.m4a", recorder.requests[1].headers["X-Filename"])
        assertEquals("Bearer tok", recorder.requests[1].headers["Authorization"])
    }

    @Test
    fun `a transcript of a space is read and changed in the space`() = runTest {
        val transcripts = HttpTranscriptRepository(api)

        transcripts.detail("tr-1")
        transcripts.candidates("tr-1")
        transcripts.assignSpeaker("tr-1", "SPEAKER_01", "p1")
        transcripts.note("tr-1", 2, noted = true)
        transcripts.addTask("tr-1", 2)
        transcripts.removeTask("tr-1", 2)

        val transcript = "$SPACE/api/transcripts/tr-1"
        assertEquals(
            listOf(
                HttpMethod.Get to transcript,
                HttpMethod.Get to "$transcript/speaker-candidates",
                HttpMethod.Put to "$transcript/speakers/SPEAKER_01",
                HttpMethod.Put to "$transcript/action-items/2/state",
                HttpMethod.Post to "$transcript/action-items/2/task",
                HttpMethod.Delete to "$transcript/action-items/2/task",
            ),
            sent(),
        )
    }

    @Test
    fun `the audio of a space recording streams from the space's blob and a personal one's from the server's`() =
        runTest {
            val inSpace = assertIs<RepositoryResult.Content<PlaybackSource>>(
                HttpTranscriptRepository(api).playback("blob-1"),
            ).value
            val personal = assertIs<RepositoryResult.Content<PlaybackSource>>(
                HttpTranscriptRepository(recorder.api).playback("blob-1"),
            ).value

            assertEquals("https://s.example$SPACE/api/blobs/blob-1", inSpace.url)
            assertEquals("https://s.example/api/blobs/blob-1", personal.url)
            assertEquals("Bearer tok", inSpace.authorization)
            assertEquals(0, recorder.requests.size)
        }

    @Test
    fun `an upload the server refuses as read-only ends the right to write in that space only`() = runTest {
        val refusing = Recorder { json("""{"error":{"code":"space_read_only"}}""", HttpStatusCode.Forbidden) }
        val space = refusing.api.inSpace(SPACE_A)
        val editor = refusing.api.spaceAccess(SPACE_A)
        val other = refusing.api.spaceAccess(SPACE_B)

        val result = HttpRecordingsRepository(space) { byteArrayOf(1) }.upload(TAKE, null)

        assertIs<RepositoryResult.Failure>(result)
        assertEquals(true, editor.readOnly.value)
        assertEquals(false, other.readOnly.value)
    }
}
