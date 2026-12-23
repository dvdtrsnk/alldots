package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailRefusal
import cz.alldots.app.domain.MailDraft
import cz.alldots.app.domain.MailDraftAttachment
import cz.alldots.app.domain.MailDraftFile
import cz.alldots.app.domain.MailOutcome
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs

private const val DRAFT = """{"id":"d1","mailboxId":"m1","from":"me@x.cz","mode":"new","createdBy":"user","version":"7",
    "attachments":[{"fileItemId":"f1","blobId":"b1","filename":"plan.pdf","byteSize":12}]}"""

class HttpMailDraftAttachmentsTest {
    private val file = MailDraftFile("plan.pdf", "application/pdf", "obsah".encodeToByteArray())

    private fun MailTestServer.calls() = requests.map { it.method to it.url.encodedPath }

    @Test
    fun aFileIsStoredInFilesAndThenAttached() = runTest {
        val server = MailTestServer { if (it.url.encodedPath == "/api/files") ok("""{"id":"f1"}""") else ok(DRAFT) }

        val answer = HttpMailDraftRepository(server.api()).attach("d1", file)

        val draft = assertIs<MailOutcome.Done<MailDraft>>(assertIs<RepositoryResult.Content<*>>(answer).value).value
        assertEquals(listOf(MailDraftAttachment("f1", "plan.pdf", 12)), draft.attachments)
        assertEquals("7", draft.version)
        assertEquals(
            listOf(HttpMethod.Post to "/api/files", HttpMethod.Post to "/api/mail/drafts/d1/attachments"),
            server.calls(),
        )
        assertEquals("plan.pdf", server.requests.first().headers["X-Filename"])
        assertEquals("obsah", server.bodies.first())
        assertEquals("""{"fileItemId":"f1"}""", server.bodies.last())
    }

    @Test
    fun aFileTheDraftDoesNotTakeIsDeletedFromFilesAgain() = runTest {
        val server = MailTestServer {
            when (it.url.encodedPath) {
                "/api/files" -> ok("""{"id":"f1"}""")
                "/api/items/f1" -> ok("{}")
                else -> HttpStatusCode.PayloadTooLarge to """{"error":{"code":"mail_attachment_too_large"}}"""
            }
        }

        val answer = HttpMailDraftRepository(server.api()).attach("d1", file)

        assertEquals(RepositoryResult.Content(MailOutcome.Refused(MailRefusal.ATTACHMENT_TOO_LARGE)), answer)
        assertEquals(HttpMethod.Delete to "/api/items/f1", server.calls().last())
    }

    @Test
    fun aFileIsKeptWhenTheServerDidNotSayWhetherTheDraftTookIt() = runTest {
        val unclear = listOf(HttpStatusCode.BadGateway to "{}", HttpStatusCode.RequestTimeout to "{}", ok("[]"))
        val asked = HttpMethod.Get to "/api/mail/drafts/d1"
        for (answer in unclear) {
            for (holdsFile in listOf(true, false)) {
                val server = MailTestServer {
                    when (it.url.encodedPath) {
                        "/api/files" -> ok("""{"id":"f1"}""")
                        "/api/mail/drafts/d1" -> ok(if (holdsFile) DRAFT else DRAFT.replace("\"f1\"", "\"f0\""))
                        else -> answer
                    }
                }

                val attached = HttpMailDraftRepository(server.api()).attach("d1", file)

                assertEquals(asked, server.calls().last(), "$answer")
                if (holdsFile) {
                    val outcome = assertIs<RepositoryResult.Content<MailOutcome<MailDraft>>>(attached).value
                    val files = assertIs<MailOutcome.Done<MailDraft>>(outcome).value.attachments
                    assertEquals("f1", files.single().fileItemId)
                } else {
                    assertIs<RepositoryResult.Failure>(attached)
                }
            }
        }
    }

    @Test
    fun aRefusalWithoutAKnownCodeAlsoDeletesTheFile() = runTest {
        val server = MailTestServer {
            if (it.url.encodedPath == "/api/files") ok("""{"id":"f1"}""") else HttpStatusCode.NotFound to "{}"
        }

        val answer = HttpMailDraftRepository(server.api()).attach("d1", file)

        assertEquals(RepositoryResult.Failure(FailureKind.NOT_FOUND), answer)
        assertEquals(HttpMethod.Delete to "/api/items/f1", server.calls().last())
    }

    @Test
    fun aStoredFileIsAttachedOrDeletedAlsoWhenTheCallerIsGone() = runTest {
        for (isRefused in listOf(false, true)) {
            val attaching = CompletableDeferred<Unit>()
            val gate = CompletableDeferred<Unit>()
            val server = MailTestServer {
                when (it.url.encodedPath) {
                    "/api/files" -> ok("""{"id":"f1"}""")
                    "/api/items/f1" -> ok("{}")
                    else -> {
                        attaching.complete(Unit)
                        gate.await()
                        if (isRefused) HttpStatusCode.NotFound to "{}" else ok(DRAFT)
                    }
                }
            }
            var answered = false
            val caller = launch {
                HttpMailDraftRepository(server.api()).attach("d1", file)
                answered = true
            }
            attaching.await()
            caller.cancel()
            gate.complete(Unit)
            caller.join()

            assertFalse(answered)
            val last = if (isRefused) "/api/items/f1" else "/api/mail/drafts/d1/attachments"
            assertEquals(last, server.calls().last().second)
        }
    }

    @Test
    fun aFileThatCouldNotBeStoredIsNotAttached() = runTest {
        val server = MailTestServer { HttpStatusCode.ServiceUnavailable to "{}" }

        val answer = HttpMailDraftRepository(server.api()).attach("d1", file)

        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), answer)
        assertEquals(listOf(HttpMethod.Post to "/api/files"), server.calls())
    }

    @Test
    fun aFileIsTakenOffTheDraft() = runTest {
        val server = MailTestServer { ok(DRAFT) }

        HttpMailDraftRepository(server.api()).detach("d1", "f1")

        assertEquals(listOf(HttpMethod.Delete to "/api/mail/drafts/d1/attachments/f1"), server.calls())
    }
}
