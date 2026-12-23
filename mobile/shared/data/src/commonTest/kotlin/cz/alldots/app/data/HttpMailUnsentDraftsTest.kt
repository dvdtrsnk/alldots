package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailDraft
import cz.alldots.app.domain.RepositoryResult
import io.ktor.client.request.HttpRequestData
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

private const val DATABASES =
    """{"databases":[{"id":"db-e","key":"emails","name":"E"},{"id":"db-f","key":"folders","name":"F"}]}"""

private fun items(vararg ids: String) =
    """{"items":[${ids.joinToString(",") { """{"id":"$it","databaseId":"db","version":"1","properties":{}}""" }}]}"""

private fun draft(id: String, updatedAt: String) =
    """{"id":"$id","mailboxId":"m1","from":"me@x.cz","mode":"new","version":"1","updatedAt":"$updatedAt"}"""

class HttpMailUnsentDraftsTest {
    private fun server(copy: Pair<HttpStatusCode, String>) = MailTestServer { answers(it, copy) }

    private fun answers(request: HttpRequestData, copy: Pair<HttpStatusCode, String>? = null) =
        when (request.url.encodedPath) {
            "/api/databases" -> ok(DATABASES)
            "/api/databases/db-f/query" -> ok(items("f1", "f2"))
            "/api/databases/db-e/query" -> ok(items("d1", "copy", "d2"))
            "/api/mail/drafts/d1" -> ok(draft("d1", "2026-12-20T10:00:00Z"))
            "/api/mail/drafts/d2" -> ok(draft("d2", "2026-12-21T10:00:00Z"))
            "/api/mail/drafts/copy" -> copy
            else -> null
        }

    @Test
    fun theDraftsOfEveryDraftsFolderAreReadOnceNewestFirstWithoutCopies() = runTest {
        val refusals = listOf(
            HttpStatusCode.NotFound to "{}",
            HttpStatusCode.Conflict to """{"error":{"code":"mail_draft_not_editable"}}""",
        )
        for (refusal in refusals) {
            val server = server(refusal)

            val repository = HttpMailDraftRepository(server.api())

            val answer = repository.unsent()

            val drafts = assertIs<RepositoryResult.Content<List<MailDraft>>>(answer).value
            assertEquals(listOf("d2", "d1"), drafts.map { it.id })
            assertEquals(3, server.requests.count { it.url.encodedPath.startsWith("/api/mail/drafts/") })
            val folders = server.bodies.filter { "\"folder\"" in it }
            assertTrue("\"f1\"" in folders[0] && "\"f2\"" in folders[1])
            assertTrue(server.bodies.any { "specialPurpose" in it && "drafts" in it })

            // A draft that did not change is not read again; one whose files did is.
            repository.detach("d1", "f9")
            val before = server.requests.size
            repository.unsent()
            assertEquals(
                listOf("/api/mail/drafts/d1", "/api/mail/drafts/copy"),
                server.requests.drop(before).map { it.url.encodedPath }.filter { "/drafts/" in it },
            )
        }
    }

    private fun drafts(server: MailTestServer) =
        server.requests.count { it.url.encodedPath == "/api/mail/drafts/d1" }

    @Test
    fun aFileTakenOffWhileTheListIsReadIsNotForgotten() = runTest {
        val reading = CompletableDeferred<Unit>()
        val gate = CompletableDeferred<Unit>()
        val server = MailTestServer { request ->
            if (request.url.encodedPath == "/api/mail/drafts/d2") {
                reading.complete(Unit)
                gate.await()
            }
            answers(request)
        }
        val repository = HttpMailDraftRepository(server.api())
        val list = async { repository.unsent() }
        reading.await()
        repository.detach("d1", "f9")
        gate.complete(Unit)
        list.await()

        val before = drafts(server)
        repository.unsent()
        assertEquals(before + 1, drafts(server))
        repository.unsent()
        assertEquals(before + 1, drafts(server))
    }

    @Test
    fun aFileTakenOffByACallerThatIsGoneIsNotForgotten() = runTest {
        val detaching = CompletableDeferred<Unit>()
        val gate = CompletableDeferred<Unit>()
        val server = MailTestServer { request ->
            if ("/attachments/" in request.url.encodedPath) {
                detaching.complete(Unit)
                gate.await()
            }
            answers(request)
        }
        val repository = HttpMailDraftRepository(server.api())
        repository.unsent()
        val caller = launch { repository.detach("d1", "f9") }
        detaching.await()
        caller.cancel()
        gate.complete(Unit)
        caller.join()

        val before = drafts(server)
        repository.unsent()
        assertEquals(before + 1, drafts(server))
    }

    @Test
    fun aDraftThatCouldNotBeReadFailsTheList() = runTest {
        val answer = HttpMailDraftRepository(server(HttpStatusCode.ServiceUnavailable to "{}").api()).unsent()

        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), answer)
    }
}
