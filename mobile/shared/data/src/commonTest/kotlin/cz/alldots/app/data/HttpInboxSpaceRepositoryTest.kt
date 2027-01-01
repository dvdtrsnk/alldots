package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InboxSpaceRefusal
import cz.alldots.app.domain.InboxCard
import cz.alldots.app.domain.InboxCardKind
import cz.alldots.app.domain.InboxCardStatus
import cz.alldots.app.domain.InboxOutcome
import cz.alldots.app.domain.InboxSpaceConfirmation
import cz.alldots.app.domain.InboxSpaceProject
import cz.alldots.app.domain.InboxSpaceReopening
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals

private const val CONFIRM = "POST /api/proposals/c1/confirm"
private const val REOPEN = "POST /api/proposals/c1/reopen"
private const val SPACES = "GET /api/spaces"
private const val OWNER_OF_A =
    """{"spaces":[{"id":"$SPACE_A","role":"owner","timezone":"UTC","name":"S","locale":"en",""" +
        """"project":{"id":"p-$SPACE_A","name":"S"}}]}"""

private fun error(code: String, details: String = "{}") =
    """{"error":{"code":"$code","message":"No","details":$details}}"""

@OptIn(ExperimentalCoroutinesApi::class)
class HttpInboxSpaceRepositoryTest {
    private val project = InboxSpaceProject(SPACE_A, "p1")
    private val card = InboxCard(
        id = "c1",
        kind = InboxCardKind.TASK,
        baseKind = InboxCardKind.TASK,
        status = InboxCardStatus.PROPOSED,
        version = "3",
        origin = null,
        targets = emptyList(),
        envelope = null,
        schema = null,
    )

    private fun Recorder.sent() = requests.map { "${it.method.value} ${it.url.encodedPath}" }

    /** A server that answers the spaces of the person with [spaces] and every other request with [body]. */
    private fun server(body: String, status: HttpStatusCode = HttpStatusCode.OK, spaces: String = OWNER_OF_A) =
        Recorder { request ->
            if (request.url.encodedPath == "/api/spaces") json(spaces) else json(body, status)
        }

    private suspend fun confirm(server: Recorder) = HttpInboxSpaceRepository(server.api).confirm(card, project)

    private suspend fun reject(server: Recorder) = HttpInboxSpaceRepository(server.api).reject(card)

    private suspend fun reopen(server: Recorder) = HttpInboxSpaceRepository(server.api).reopen("c1")

    @Test fun `a confirmation names the version the space and the project and answers the primary item of the space`() =
        runTest {
            val recorder = server(
                """{"id":"c1","results":[
                    {"itemId":"x1","databaseKey":"people","label":"Petr","role":"step","spaceId":"$SPACE_A"},
                    {"itemId":"k1","databaseKey":"tasks","label":"Call","role":"primary","spaceId":"$SPACE_A"}]}""",
            )

            assertEquals(
                RepositoryResult.Content(
                    InboxSpaceConfirmation.Confirmed(InboxOutcome("Call", "tasks", "k1", SPACE_A)),
                ),
                confirm(recorder),
            )

            assertEquals(listOf(CONFIRM), recorder.sent())
            assertEquals(
                Json.parseToJsonElement("""{"ifVersion":"3","space":{"spaceId":"$SPACE_A","projectId":"p1"}}"""),
                recorder.bodyJson(),
            )
        }

    @Test fun `each refusal keeps the reason the person can read`() = runTest {
        val cases = listOf(
            Triple(HttpStatusCode.NotFound, error("not_found"), InboxSpaceRefusal.NOT_FOUND),
            Triple(HttpStatusCode.Forbidden, error("space_owner_required"), InboxSpaceRefusal.NOT_OWNER),
            Triple(
                HttpStatusCode.BadRequest,
                error("validation_failed", """{"field":"projectId"}"""),
                InboxSpaceRefusal.PROJECT_UNAVAILABLE,
            ),
            Triple(HttpStatusCode.Forbidden, error("app_module_disabled"), InboxSpaceRefusal.MODULE_OFF),
            Triple(HttpStatusCode.Conflict, error("proposal_not_for_space"), InboxSpaceRefusal.NOT_FOR_SPACE),
            Triple(HttpStatusCode.Conflict, error("cardinality_violation"), InboxSpaceRefusal.PROJECT_HAS_COMPANY),
            Triple(HttpStatusCode.Conflict, error("version_conflict"), InboxSpaceRefusal.CARD_CHANGED),
            Triple(
                HttpStatusCode.BadRequest,
                error("validation_failed", """{"field":"status","currentStatus":"rejected"}"""),
                InboxSpaceRefusal.CARD_CHANGED,
            ),
            Triple(
                HttpStatusCode.BadRequest,
                error("validation_failed", """{"field":"status","currentStatus":null}"""),
                InboxSpaceRefusal.CARD_CHANGED,
            ),
        )
        for ((status, body, refusal) in cases) {
            assertEquals(
                RepositoryResult.Content(InboxSpaceConfirmation.Refused(refusal)),
                confirm(server(body, status)),
                "$refusal",
            )
        }
    }

    @Test fun `any other failure of a decision keeps its kind`() = runTest {
        val cases = listOf(
            Triple(HttpStatusCode.BadRequest, error("validation_failed", """{"field":"name"}"""), FailureKind.REJECTED),
            Triple(HttpStatusCode.Conflict, error("proposal_not_open"), FailureKind.REJECTED),
            Triple(HttpStatusCode.BadGateway, "", FailureKind.UNAVAILABLE),
        )
        for ((status, body, kind) in cases) {
            assertEquals(RepositoryResult.Failure(kind), confirm(server(body, status)), "$status")
            assertEquals(RepositoryResult.Failure(kind), reopen(server(body, status)), "$status")
            assertEquals(RepositoryResult.Failure(kind), reject(server(body, status)), "$status")
        }
    }

    @Test fun `a refusal that names the space reads the spaces of the person again and any other reads nothing`() =
        runTest {
            val cases = listOf(
                Triple(HttpStatusCode.Forbidden, "space_owner_required", listOf(CONFIRM, SPACES)),
                Triple(HttpStatusCode.NotFound, "not_found", listOf(CONFIRM, SPACES)),
                Triple(HttpStatusCode.Conflict, "version_conflict", listOf(CONFIRM)),
            )
            for ((status, code, sent) in cases) {
                val recorder = server(error(code), status)
                confirm(recorder)
                assertEquals(sent, recorder.sent(), code)
            }

            val removed = server(error("not_found"), HttpStatusCode.NotFound, spaces = """{"spaces":[]}""")
            val lost = mutableListOf<String>()
            backgroundScope.launch { removed.api.lostSpaces.toList(lost) }
            runCurrent()
            confirm(removed)
            runCurrent()
            assertEquals(listOf(SPACE_A), lost)
        }

    @Test fun `a confirmation into the personal tenant names no space and reads none again`() = runTest {
        val confirmed = server("""{"id":"c1","results":[{"itemId":"k1","label":"Call","role":"primary"}]}""")
        HttpInboxSpaceRepository(confirmed.api).confirm(card, null)
        assertEquals(Json.parseToJsonElement("""{"ifVersion":"3"}"""), confirmed.bodyJson())

        val refused = server(error("not_found"), HttpStatusCode.NotFound)
        HttpInboxSpaceRepository(refused.api).confirm(card, null)
        assertEquals(listOf(CONFIRM), refused.sent())
    }

    @Test fun `a discard names the version of the card`() = runTest {
        val recorder = server("""{"id":"c1"}""")
        assertEquals(RepositoryResult.Content(Unit), reject(recorder))
        assertEquals(listOf("POST /api/proposals/c1/reject"), recorder.sent())
        assertEquals(Json.parseToJsonElement("""{"ifVersion":"3"}"""), recorder.bodyJson())
    }

    @Test fun `a decision goes on when the screen that made it is gone`() = runTest {
        val arrived = CompletableDeferred<Unit>()
        val answered = CompletableDeferred<Unit>()
        val recorder = Recorder { request ->
            if (request.url.encodedPath == "/api/spaces") {
                json(OWNER_OF_A)
            } else {
                arrived.complete(Unit)
                answered.await()
                json(error("space_owner_required"), HttpStatusCode.Forbidden)
            }
        }
        val screen = launch { confirm(recorder) }
        arrived.await()

        screen.cancel()
        answered.complete(Unit)
        screen.join()

        assertEquals(listOf(CONFIRM, SPACES), recorder.sent(), "The answer was read and acted on")
    }

    @Test fun `an undo names the items that stay in the space`() = runTest {
        val recorder = server(
            """{"id":"c1","keptItems":[
                {"itemId":"k1","databaseKey":"tasks","label":"Call","reason":"spaceNotOwned"},
                {"itemId":"k2","databaseKey":"files","label":"Plan","reason":"attachmentMovedToFiles"}]}""",
        )

        assertEquals(
            RepositoryResult.Content(InboxSpaceReopening.Reopened(listOf("Call", "Plan"))),
            reopen(recorder),
        )
        assertEquals(listOf(REOPEN), recorder.sent())
        assertEquals(
            RepositoryResult.Content(InboxSpaceReopening.Reopened(emptyList())),
            reopen(server("""{"id":"c1"}""")),
        )
    }

    @Test fun `an undo refused over a changed item names it and one refused over the card does not`() = runTest {
        val item = """{"itemId":"k1","databaseKey":"tasks","label":"Call"}"""
        assertEquals(
            RepositoryResult.Content(InboxSpaceReopening.ItemChanged("Call")),
            reopen(server(error("version_conflict", item), HttpStatusCode.Conflict)),
        )
        assertEquals(
            RepositoryResult.Failure(FailureKind.REJECTED),
            reopen(server(error("version_conflict"), HttpStatusCode.Conflict)),
        )
    }
}
