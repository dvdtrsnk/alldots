package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectTreeRefusal
import cz.alldots.app.domain.ProjectMoveOutcome
import cz.alldots.app.domain.RepositoryResult
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

private const val PARENT_ITEM = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"

/** A refusal of the project tree guard, as the server words it: a validation error with a reason in its details. */
private fun refusal(reason: String, status: HttpStatusCode = HttpStatusCode.BadRequest) =
    Pair(status, """{"error":{"code":"validation_failed","message":"refused","details":{"code":"$reason"}}}""")

class HttpProjectMoveTest {
    private fun writes(recorder: Recorder) = HttpCollectionWrites(recorder.api, HttpCollectionReads(recorder.api))

    private suspend fun move(answer: Pair<HttpStatusCode, String>): RepositoryResult<ProjectMoveOutcome> {
        val recorder = Recorder { json(answer.second, answer.first) }
        return writes(recorder).moveProject(PROJECT_ITEM, PARENT_ITEM)
    }

    private suspend fun refusedAs(reason: String, status: HttpStatusCode = HttpStatusCode.BadRequest) =
        assertIs<RepositoryResult.Content<ProjectMoveOutcome>>(move(refusal(reason, status))).value

    @Test
    fun movingUnderAParentSetsItsParentRelationToThatProject() = runTest {
        val recorder = Recorder { json("{}") }

        val outcome = writes(recorder).moveProject(PROJECT_ITEM, PARENT_ITEM)

        assertEquals(RepositoryResult.Content(ProjectMoveOutcome.Moved), outcome)
        val request = recorder.requests.single()
        assertEquals(HttpMethod.Put, request.method)
        assertEquals("/api/items/$PROJECT_ITEM/relations/parent", request.url.encodedPath)
        assertEquals(PARENT_ITEM, recorder.bodyJson(0).getValue("targetItemId").jsonPrimitive.content)
    }

    @Test
    fun clearingTheParentSendsANullTarget() = runTest {
        val recorder = Recorder { json("{}") }

        val outcome = writes(recorder).moveProject(PROJECT_ITEM, null)

        assertEquals(RepositoryResult.Content(ProjectMoveOutcome.Moved), outcome)
        assertEquals(JsonNull, recorder.bodyJson(0).getValue("targetItemId"))
        assertEquals("/api/items/$PROJECT_ITEM/relations/parent", recorder.requests.single().url.encodedPath)
    }

    @Test
    fun aMoveThatIsAnsweredWithAnEmptyBodyIsMoved() = runTest {
        val recorder = Recorder { respond("", HttpStatusCode.NoContent) }

        assertEquals(
            RepositoryResult.Content(ProjectMoveOutcome.Moved),
            writes(recorder).moveProject(PROJECT_ITEM, PARENT_ITEM),
        )
    }

    @Test
    fun aProjectThatWouldBeItsOwnParentIsRefusedAsOwnParent() = runTest {
        assertEquals(ProjectMoveOutcome.Refused(ProjectTreeRefusal.OWN_PARENT), refusedAs("projectParentSelf"))
    }

    @Test
    fun aSystemProjectOnEitherSideIsRefusedAsNotNestable() = runTest {
        assertEquals(
            ProjectMoveOutcome.Refused(ProjectTreeRefusal.SYSTEM_NOT_NESTABLE),
            refusedAs("projectSystemNotNestable"),
        )
    }

    @Test
    fun aParentInsideTheProjectsOwnSubtreeIsRefusedAsACycle() = runTest {
        assertEquals(ProjectMoveOutcome.Refused(ProjectTreeRefusal.CYCLE), refusedAs("projectParentCycle"))
    }

    @Test
    fun aTreeThatWouldBecomeTooDeepIsRefusedAsDepthExceeded() = runTest {
        assertEquals(
            ProjectMoveOutcome.Refused(ProjectTreeRefusal.DEPTH_EXCEEDED),
            refusedAs("projectDepthExceeded"),
        )
    }

    @Test
    fun aRefusalIsToldByItsReasonAndNotByTheStatusOfTheAnswer() = runTest {
        assertEquals(
            ProjectMoveOutcome.Refused(ProjectTreeRefusal.CYCLE),
            refusedAs("projectParentCycle", HttpStatusCode.Conflict),
        )
    }

    @Test
    fun aRefusalIsOneAttemptWithNoRetry() = runTest {
        val recorder = Recorder { json(refusal("projectParentCycle").second, HttpStatusCode.BadRequest) }

        val outcome = writes(recorder).moveProject(PROJECT_ITEM, PARENT_ITEM)

        assertEquals(RepositoryResult.Content(ProjectMoveOutcome.Refused(ProjectTreeRefusal.CYCLE)), outcome)
        assertEquals(1, recorder.requests.size)
    }

    @Test
    fun aValidationErrorWithAnUnknownReasonStaysARejection() = runTest {
        val result = move(refusal("somethingNew"))

        assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(result).kind)
    }

    @Test
    fun aValidationErrorWithoutDetailsStaysARejection() = runTest {
        val result = move(HttpStatusCode.BadRequest to """{"error":{"code":"validation_failed"}}""")

        assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(result).kind)
    }

    @Test
    fun detailsThatAreNotAnObjectOrWhoseCodeIsNotATextAreIgnored() = runTest {
        val odd = listOf(
            """{"error":{"code":"validation_failed","details":"projectParentCycle"}}""",
            """{"error":{"code":"validation_failed","details":["projectParentCycle"]}}""",
            """{"error":{"code":"validation_failed","details":{"code":5}}}""",
            """{"error":{"code":"validation_failed","details":{"code":null}}}""",
            """{"error":{"code":"validation_failed","details":null}}""",
        )
        for (body in odd) {
            val result = move(HttpStatusCode.BadRequest to body)
            assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(result).kind, body)
        }
    }

    @Test
    fun anAnswerThatIsNotAnErrorDocumentStaysItsStatusFailure() = runTest {
        val result = move(HttpStatusCode.BadRequest to "not a document")

        assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(result).kind)
    }

    @Test
    fun aProjectThatIsGoneIsNotFound() = runTest {
        val result = move(HttpStatusCode.NotFound to "")

        assertEquals(FailureKind.NOT_FOUND, assertIs<RepositoryResult.Failure>(result).kind)
    }

    @Test
    fun aRejectedSessionIsUnauthorized() = runTest {
        val result = move(HttpStatusCode.Unauthorized to "{}")

        assertEquals(FailureKind.UNAUTHORIZED, assertIs<RepositoryResult.Failure>(result).kind)
    }

    @Test
    fun theGenericRelationWriteStillReportsARefusedParentAsARejection() = runTest {
        val recorder = Recorder { json(refusal("projectParentCycle").second, HttpStatusCode.BadRequest) }

        val result = writes(recorder).setRelation(PROJECT_ITEM, "parent", PARENT_ITEM)

        assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(result).kind)
    }
}
