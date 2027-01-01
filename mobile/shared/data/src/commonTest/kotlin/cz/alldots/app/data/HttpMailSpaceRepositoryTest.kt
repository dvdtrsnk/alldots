package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailContentUnavailable
import cz.alldots.app.core.MailSharePreview
import cz.alldots.app.core.MailSpaceRefusal
import cz.alldots.app.domain.MailSpaceItemRef
import cz.alldots.app.domain.MailSpaceOutcome
import cz.alldots.app.domain.MailSpaceProject
import cz.alldots.app.domain.MailSpaceTask
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.launchIn
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals

private const val PROJECT_ID = "p1"
private const val LINK = "/api/mail/threads/t1/space-project"
private const val TASK = "/api/mail/threads/t1/space-tasks"
private const val COPY = "/api/mail/messages/e1/attachments/a1/copy-to-space"
private const val OWNED =
    """{"spaces":[{"id":"$SPACE_A","role":"owner","timezone":"UTC","name":"S","locale":"en",""" +
        """"project":{"id":"p-$SPACE_A","name":"S"}}]}"""
private const val NONE = """{"spaces":[]}"""

private fun refused(code: String, details: String = "{}") =
    """{"error":{"code":"$code","message":"No","details":$details}}"""

private const val TARGET = """"spaceId":"$SPACE_A","projectId":"$PROJECT_ID""""

private typealias SpaceWrite = suspend (HttpMailSpaceRepository) -> RepositoryResult<MailSpaceOutcome<*>>

@OptIn(ExperimentalCoroutinesApi::class)
class HttpMailSpaceRepositoryTest {
    private val project = MailSpaceProject(SPACE_A, PROJECT_ID)
    private val task = MailSpaceTask("Call Petr", "2026-12-24", "key-1")

    private val link: SpaceWrite = { it.link("t1", project) }
    private val unlink: SpaceWrite = { it.unlink("t1", project) }
    private val createTask: SpaceWrite = { it.createTask("t1", project, task) }
    private val copy: SpaceWrite = { it.copyAttachment("e1", "a1", project) }
    private val preview: suspend (HttpMailSpaceRepository) -> RepositoryResult<*> = { it.preview("t1", project) }

    private fun Recorder.sent() = requests.map { "${it.method.value} ${it.url.encodedPath}" }

    /** A server that answers the spaces of the person with [spaces] and every other request with [body]. */
    private fun server(body: String, status: HttpStatusCode = HttpStatusCode.OK, spaces: String = OWNED) =
        Recorder { request ->
            if (request.url.encodedPath == "/api/spaces") json(spaces) else json(body, status)
        }

    @Test fun `a link names the space and the project in its body and an unlink in its query`() = runTest {
        val recorder = server("""{"threadId":"t1","spaceProject":null}""")

        assertEquals(RepositoryResult.Content(MailSpaceOutcome.Done(Unit)), link(HttpMailSpaceRepository(recorder.api)))
        assertEquals(
            RepositoryResult.Content(MailSpaceOutcome.Done(Unit)),
            unlink(HttpMailSpaceRepository(recorder.api)),
        )

        assertEquals(listOf("PUT $LINK", "DELETE $LINK"), recorder.sent())
        assertEquals(
            Json.parseToJsonElement("{$TARGET}"),
            recorder.bodyJson(),
        )
        assertEquals("", recorder.bodies[1].decodeToString())
        val removed = recorder.requests[1].url.parameters
        assertEquals(SPACE_A to PROJECT_ID, removed["spaceId"] to removed["projectId"])
    }

    @Test fun `a preview asks for a dry run of the link and answers what the project would see`() = runTest {
        val recorder = server(
            """{"preview":{"messages":3,"attachments":2,"attachmentBytes":5000000000,"attachmentsKnown":false}}""",
        )

        val answer = HttpMailSpaceRepository(recorder.api).preview("t1", project)

        assertEquals(RepositoryResult.Content(MailSharePreview(3, 2, 5_000_000_000, false)), answer)
        assertEquals(listOf("PUT $LINK"), recorder.sent())
        assertEquals(Json.parseToJsonElement("""{$TARGET,"dryRun":true}"""), recorder.bodyJson())
    }

    @Test fun `a preview announces no change`() = runTest {
        val preview = """{"preview":{"messages":1,"attachments":0,"attachmentBytes":0,"attachmentsKnown":true}}"""
        val recorder = server(preview)
        var announced = 0
        val listening = recorder.api.changes.events.onEach { announced++ }
            .launchIn(TestScope(UnconfinedTestDispatcher(testScheduler)))

        HttpMailSpaceRepository(recorder.api).preview("t1", project)

        assertEquals(0, announced)
        listening.cancel()
    }

    @Test fun `a preview a server cannot give is a failure`() = runTest {
        val recorder = server(refused("validation_failed"), HttpStatusCode.BadRequest)

        val answer = HttpMailSpaceRepository(recorder.api).preview("t1", project)

        assertEquals(RepositoryResult.Failure(FailureKind.REJECTED), answer)
    }

    @Test fun `a task names its target name day and the key of its submission and answers where it is`() = runTest {
        val cases = listOf(
            task to """{$TARGET,"name":"Call Petr","date":"2026-12-24"}""",
            task.copy(day = null) to """{$TARGET,"name":"Call Petr"}""",
        )
        for ((sent, body) in cases) {
            val recorder = server("""{"spaceId":"$SPACE_A","taskId":"k1"}""", HttpStatusCode.Created)

            val answer = HttpMailSpaceRepository(recorder.api).createTask("t1", project, sent)

            assertEquals(RepositoryResult.Content(MailSpaceOutcome.Done(MailSpaceItemRef(SPACE_A, "k1"))), answer)
            assertEquals(listOf("POST $TASK"), recorder.sent())
            assertEquals(Json.parseToJsonElement(body), recorder.bodyJson())
            assertEquals("key-1", recorder.requests.single().headers["Idempotency-Key"])
        }
    }

    @Test fun `a copy of an attachment names its target and answers the file of the space`() = runTest {
        val recorder = server("""{"spaceId":"$SPACE_A","fileItemId":"f1"}""")

        val answer = copy(HttpMailSpaceRepository(recorder.api))

        assertEquals(RepositoryResult.Content(MailSpaceOutcome.Done(MailSpaceItemRef(SPACE_A, "f1"))), answer)
        assertEquals(listOf("POST $COPY"), recorder.sent())
        assertEquals(Json.parseToJsonElement("{$TARGET}"), recorder.bodyJson())
    }

    @Test fun `each refusal keeps the reason the person can read`() = runTest {
        val cases = listOf(
            Triple(HttpStatusCode.NotFound, refused("not_found"), MailSpaceRefusal.NOT_FOUND),
            Triple(HttpStatusCode.Forbidden, refused("space_owner_required"), MailSpaceRefusal.NOT_OWNER),
            Triple(HttpStatusCode.Conflict, refused("mail_thread_not_linked"), MailSpaceRefusal.NOT_LINKED),
            Triple(HttpStatusCode.Conflict, refused("mail_thread_link_changed"), MailSpaceRefusal.LINK_CHANGED),
            Triple(HttpStatusCode.Conflict, refused("space_project_unavailable"), MailSpaceRefusal.PROJECT_UNAVAILABLE),
            Triple(
                HttpStatusCode.BadRequest,
                refused("validation_failed", """{"field":"projectId"}"""),
                MailSpaceRefusal.PROJECT_UNAVAILABLE,
            ),
        )
        for ((status, body, refusal) in cases) {
            for (write in listOf(link, unlink, createTask, copy)) {
                val answer = write(HttpMailSpaceRepository(server(body, status).api))

                assertEquals(RepositoryResult.Content(MailSpaceOutcome.Refused(refusal)), answer, "$refusal")
            }
        }
    }

    @Test fun `any other failure keeps its kind`() = runTest {
        val cases = listOf(
            Triple(HttpStatusCode.Conflict, refused("upload_attach_conflict"), FailureKind.REJECTED),
            Triple(
                HttpStatusCode.BadRequest,
                refused("validation_failed", """{"field":"name"}"""),
                FailureKind.REJECTED,
            ),
            Triple(HttpStatusCode.BadGateway, "", FailureKind.UNAVAILABLE),
        )
        for ((status, body, kind) in cases) {
            for (write in listOf(link, unlink, createTask, copy)) {
                assertEquals(
                    RepositoryResult.Failure(kind),
                    write(HttpMailSpaceRepository(server(body, status).api)),
                    "$status",
                )
            }
        }
    }

    @Test fun `a copy says why the bytes of the attachment could not be fetched`() = runTest {
        val cases = listOf(
            Triple(
                HttpStatusCode.Conflict,
                refused("mail_content_unavailable", """{"reason":"attachmentTooLarge"}"""),
                MailContentUnavailable.ATTACHMENT_TOO_LARGE,
            ),
            Triple(HttpStatusCode.TooManyRequests, refused("rate_limited"), MailContentUnavailable.RATE_LIMITED),
        )
        for ((status, body, reason) in cases) {
            assertEquals(
                RepositoryResult.Content(MailSpaceOutcome.Unavailable(reason)),
                copy(HttpMailSpaceRepository(server(body, status).api)),
            )
        }
    }

    @Test fun `a refusal that names the space reads the spaces of the person again`() =
        runTest {
            val refusals = listOf(
                HttpStatusCode.Forbidden to refused("space_owner_required"),
                HttpStatusCode.NotFound to refused("not_found"),
            )
            for ((status, body) in refusals) {
                for ((write, reads) in listOf(link to 1, createTask to 1, copy to 1, unlink to 1, preview to 1)) {
                    val recorder = server(body, status)

                    write(HttpMailSpaceRepository(recorder.api))

                    assertEquals(reads, recorder.sent().count { it == "GET /api/spaces" }, "$status")
                }
            }
            val conflict = server(refused("space_project_unavailable"), HttpStatusCode.Conflict)
            link(HttpMailSpaceRepository(conflict.api))
            assertEquals(listOf("PUT $LINK"), conflict.sent())
        }

    @Test fun `a refused owner loses the ownership and a space that is not listed any more is lost`() = runTest {
        val demoted = server(refused("space_owner_required"), HttpStatusCode.Forbidden)
        val access = demoted.api.spaceAccess(SPACE_A)
        access.refresh()
        assertEquals(true, access.owner.value)
        createTask(HttpMailSpaceRepository(demoted.api))
        assertEquals(false, access.owner.value)

        val removed = server(refused("not_found"), HttpStatusCode.NotFound, spaces = NONE)
        val lost = mutableListOf<String>()
        backgroundScope.launch { removed.api.lostSpaces.toList(lost) }
        runCurrent()
        link(HttpMailSpaceRepository(removed.api))
        runCurrent()
        assertEquals(listOf(SPACE_A), lost)
    }
}
