package cz.alldots.app.data

import cz.alldots.app.core.BlockingEvent
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectCopiedParts
import cz.alldots.app.core.ProjectInvitee
import cz.alldots.app.core.ProjectKeptLinks
import cz.alldots.app.core.ProjectKeptParts
import cz.alldots.app.core.ProjectSharedApart
import cz.alldots.app.core.ProjectSharedParts
import cz.alldots.app.core.ProjectSharingBlock
import cz.alldots.app.core.ProjectSharingContents
import cz.alldots.app.core.ProjectSharingRefusal
import cz.alldots.app.core.ProjectTransferDirection
import cz.alldots.app.core.ProjectTransferObstacle
import cz.alldots.app.core.ProjectTransferProgress
import cz.alldots.app.core.ProjectUnsharedParts
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.ProjectSharing
import cz.alldots.app.domain.ProjectSharingOutcome
import cz.alldots.app.domain.ProjectSharingPreview
import cz.alldots.app.domain.ProjectSharingStatus
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

private fun sharingAnswer(
    state: String,
    role: String = "owner",
    spaceId: String = "null",
    progress: String = "null",
    failure: String = "null",
) = """{"sharing":{"projectId":"p1","rootProjectId":"r1","rootProjectName":"Chalupa","state":"$state",
    "role":"$role","spaceId":$spaceId,"progress":$progress,"failure":$failure}}"""

private fun failure(direction: String) = """{"direction":"$direction","errorCode":"copy_failed"}"""

private const val CONTENTS = """{"shared":{"subprojects":1,"tasks":2,"pages":3,"files":4,"fileBytes":5000000000,
    "events":6,"recordings":7,"transcripts":8,"databases":9,"heartbeats":10,"mailThreads":18,"lockedEvents":19,
    "hasAgentInstructions":true},
    "copied":{"people":11,"companies":12,"healthRecords":20},
    "staysYours":{"links":[{"databaseKey":"tasks","databaseName":null,"count":13},
    {"databaseKey":null,"databaseName":"Books","count":14}],"trashedItems":15,"hasOlderPageVersions":true,
    "agentRuns":16,"mcpTools":17},
    "notShared":{"sharedSubprojects":[{"projectId":"p9","name":"Zahrada"}]},"connectedCalendarEvents":21}"""

private val READ_CONTENTS = ProjectSharingContents(
    shared = ProjectSharedParts(1, 2, 3, 4, 5_000_000_000, 6, 7, 8, 9, 10, 18, 19, true),
    copied = ProjectCopiedParts(11, 12, 20),
    staysYours = ProjectKeptParts(
        listOf(ProjectKeptLinks("tasks", null, 13), ProjectKeptLinks(null, "Books", 14)),
        15,
        true,
        16,
        17,
    ),
    notShared = ProjectUnsharedParts(listOf(ProjectSharedApart("p9", "Zahrada"))),
    connectedCalendarEvents = 21,
)

private fun preview(blocked: String = "null", contents: String = CONTENTS) =
    """{"preview":{"projectId":"p1","blocked":$blocked,"contents":$contents}}"""

private const val EVENTS = """[{"id":"e1","name":"Kotel","date":"2027-03-14","account":"jana@example.com"},
    {"id":"e2","name":null,"date":null,"account":null}]"""

private val READ_EVENTS = listOf(
    BlockingEvent("e1", "Kotel", "2027-03-14", "jana@example.com"),
    BlockingEvent("e2", null, null, null),
)

private fun stoppedBy(direction: String, reason: String, events: String = "[]") =
    """{"direction":"$direction","errorCode":"copy_failed","reason":$reason,"events":$events}"""

private val FRIEND = ProjectInvitee("a@example.com", SpaceRole.EDITOR)

private val INVALID = RepositoryResult.Failure(FailureKind.INVALID_DATA)

class HttpProjectSharingRepositoryTest {
    private fun recorder(status: HttpStatusCode = HttpStatusCode.OK, body: String) = Recorder { json(body, status) }

    private fun repository(recorder: Recorder) = HttpProjectSharingRepository(recorder.api)

    private fun <T> RepositoryResult<T>.content(): T = assertIs<RepositoryResult.Content<T>>(this).value

    private fun <T> RepositoryResult<ProjectSharingOutcome<T>>.done(): T =
        assertIs<ProjectSharingOutcome.Done<T>>(content()).value

    private val calls: List<suspend (HttpProjectSharingRepository) -> RepositoryResult<ProjectSharingOutcome<Any>>> =
        listOf(
            { it.sharing("p1") },
            { it.preview("p1") },
            { it.start("p1", listOf(FRIEND), true) },
            { it.end("p1", false) },
        )

    @Test fun `each request goes to its route of the person's own data with its body`() = runTest {
        val friends = listOf(FRIEND, ProjectInvitee("b@example.com", SpaceRole.VIEWER))
        val requests: List<Triple<String, String, suspend (HttpProjectSharingRepository) -> Unit>> = listOf(
            Triple("GET /api/projects/p1/sharing", "") { it.sharing("p1").done() },
            Triple("GET /api/projects/p1/sharing/preview", "") { it.preview("p1").done() },
            Triple(
                "POST /api/projects/p1/sharing",
                """{"invitations":[{"email":"a@example.com","role":"editor"},""" +
                    """{"email":"b@example.com","role":"viewer"}],"calendarWriteThrough":false}""",
            ) { it.start("p1", friends, false).done() },
            Triple("POST /api/projects/p1/sharing/end", """{"trash":true}""") { it.end("p1", true).done() },
        )

        requests.forEach { (route, body, call) ->
            val answered = if (route.endsWith("preview")) preview() else sharingAnswer("none")
            val recorder = recorder(body = answered)
            call(repository(recorder))
            val request = recorder.requests.single()
            assertEquals(route, "${request.method.value} ${request.url.encodedPath}")
            assertEquals(body, recorder.bodies.single().decodeToString(), route)
        }
    }

    @Test fun `every state of the sharing is read with every field`() = runTest {
        val base = ProjectSharing(
            "p1",
            "r1",
            "Chalupa",
            ProjectSharingStatus.NONE,
            SpaceRole.OWNER,
            spaceId = null,
            progress = null,
            failed = null,
        )
        listOf(
            sharingAnswer("none") to base,
            sharingAnswer("preparing", progress = """{"bytesDone":5,"bytesTotal":10}""") to
                base.copy(status = ProjectSharingStatus.PREPARING, progress = ProjectTransferProgress(5, 10)),
            sharingAnswer("shared", role = "viewer", spaceId = "\"s1\"") to
                base.copy(status = ProjectSharingStatus.SHARED, role = SpaceRole.VIEWER, spaceId = "s1"),
            sharingAnswer("ending", spaceId = "\"s1\"", progress = """{"bytesDone":0,"bytesTotal":0}""") to
                base.copy(
                    status = ProjectSharingStatus.ENDING,
                    spaceId = "s1",
                    progress = ProjectTransferProgress(0, 0),
                ),
            sharingAnswer("failed", failure = failure("share")) to
                base.copy(status = ProjectSharingStatus.FAILED, failed = ProjectTransferDirection.SHARE),
            sharingAnswer("failed", role = "editor", spaceId = "\"s1\"", failure = failure("return")) to
                base.copy(
                    status = ProjectSharingStatus.FAILED,
                    role = SpaceRole.EDITOR,
                    spaceId = "s1",
                    failed = ProjectTransferDirection.RETURN,
                ),
        ).forEach { (body, expected) ->
            assertEquals(expected, repository(recorder(body = body)).sharing("p1").done(), body)
        }
    }

    @Test fun `a preview is read with its contents or with why it is blocked`() = runTest {
        assertEquals(
            ProjectSharingPreview(null, READ_CONTENTS),
            repository(recorder(body = preview())).preview("p1").done(),
        )
        listOf(
            "transferRunning" to ProjectSharingBlock.TRANSFER_RUNNING,
            "systemProject" to ProjectSharingBlock.SYSTEM_PROJECT,
            "partOfShared" to ProjectSharingBlock.PART_OF_SHARED,
            "accountInactive" to ProjectSharingBlock.ACCOUNT_INACTIVE,
        ).forEach { (word, block) ->
            val body = preview("\"$word\"", "null")
            assertEquals(ProjectSharingPreview(block, null), repository(recorder(body = body)).preview("p1").done())
        }
    }

    @Test fun `each refusal code of the server is its own refusal on every request`() = runTest {
        val refusals = listOf(
            Triple(HttpStatusCode.NotFound, "not_found", ProjectSharingRefusal.NOT_FOUND),
            Triple(HttpStatusCode.Forbidden, "space_owner_required", ProjectSharingRefusal.OWNER_REQUIRED),
            Triple(HttpStatusCode.TooManyRequests, "rate_limited", ProjectSharingRefusal.RATE_LIMITED),
            Triple(HttpStatusCode.BadRequest, "validation_failed", ProjectSharingRefusal.VALIDATION_FAILED),
            Triple(HttpStatusCode.Conflict, "project_not_shareable", ProjectSharingRefusal.NOT_SHAREABLE),
            Triple(HttpStatusCode.Conflict, "project_transfer_running", ProjectSharingRefusal.TRANSFER_RUNNING),
            Triple(HttpStatusCode.Conflict, "project_shared", ProjectSharingRefusal.ALREADY_SHARED),
            Triple(HttpStatusCode.Conflict, "project_not_shared", ProjectSharingRefusal.NOT_SHARED),
        )

        refusals.forEach { (status, code, refusal) ->
            val repository = repository(recorder(status, """{"error":{"code":"$code"}}"""))
            calls.forEach { call ->
                assertEquals(ProjectSharingOutcome.Refused(refusal), call(repository).content(), code)
            }
        }
        calls.forEach { call ->
            assertEquals(
                ProjectSharingOutcome.Refused(ProjectSharingRefusal.NOT_FOUND),
                call(repository(recorder(HttpStatusCode.NotFound, ""))).content(),
            )
        }
    }

    @Test fun `an answer the app cannot read is invalid data`() = runTest {
        val missing = """{"sharing":{"projectId":"p1","rootProjectId":"r1","rootProjectName":"Chalupa",
            "state":"none","role":"owner","spaceId":null,"progress":null}}"""
        listOf(
            "{}",
            missing,
            sharingAnswer("moving"),
            sharingAnswer("none", role = "guest"),
            sharingAnswer("failed"),
            sharingAnswer("failed", failure = failure("sideways")),
            sharingAnswer("shared"),
            sharingAnswer("ending"),
            sharingAnswer("failed", failure = failure("return")),
        ).forEach { body ->
            assertEquals(INVALID, repository(recorder(body = body)).sharing("p1"), body)
        }
        listOf(
            "{}",
            preview("\"something\"", "null"),
            preview("null", "null"),
            preview(contents = """{"shared":{}}"""),
            preview(contents = CONTENTS.replace("\"databaseKey\":null,", "")),
            preview(contents = CONTENTS.replace("\"mailThreads\":18,", "")),
            preview(contents = CONTENTS.replace("\"lockedEvents\":19,", "")),
            preview(contents = CONTENTS.replace(",\"healthRecords\":20", "")),
        ).forEach { body ->
            assertEquals(INVALID, repository(recorder(body = body)).preview("p1"), body)
        }
    }

    @Test fun `a server error and no connection are unavailable`() = runTest {
        val failing = listOf(
            Recorder { json("""{"error":{"code":"internal"}}""", HttpStatusCode.InternalServerError) },
            Recorder { error("no network") },
        )

        failing.forEach { recorder ->
            calls.forEach { call ->
                assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), call(repository(recorder)))
            }
        }
    }

    @Test fun `no route of the sharing is kept or queued`() {
        val routes = listOf(
            HttpMethod.Get to "/api/projects/p1/sharing",
            HttpMethod.Get to "/api/projects/p1/sharing/preview",
            HttpMethod.Post to "/api/projects/p1/sharing",
            HttpMethod.Post to "/api/projects/p1/sharing/end",
        )

        assertEquals(routes.map { null }, routes.map { (method, path) -> QueuedRoute.of(method, path) })
    }

    @Test fun `a preview blocked by events names them`() = runTest {
        listOf(
            "eventsNotSaved" to ProjectSharingBlock.EVENTS_NOT_SAVED,
            "calendarSignIn" to ProjectSharingBlock.CALENDAR_SIGN_IN,
        ).forEach { (word, block) ->
            val body = """{"preview":{"projectId":"p1","blocked":"$word","blockedEvents":$EVENTS,"contents":null}}"""
            assertEquals(
                ProjectSharingPreview(block, null, READ_EVENTS),
                repository(recorder(body = body)).preview("p1").done(),
            )
        }
    }

    @Test fun `a failed move says why and what stands in the way`() = runTest {
        data class Case(val failure: String, val obstacle: ProjectTransferObstacle?, val events: List<BlockingEvent>)
        listOf(
            Case(
                stoppedBy("share", "\"eventsNotSaved\"", EVENTS),
                ProjectTransferObstacle.EVENTS_NOT_SAVED,
                READ_EVENTS,
            ),
            Case(
                stoppedBy("share", "\"calendarSignIn\"", EVENTS),
                ProjectTransferObstacle.CALENDAR_SIGN_IN,
                READ_EVENTS,
            ),
            Case(
                stoppedBy("return", "\"calendarSignIn\"", EVENTS),
                ProjectTransferObstacle.CALENDAR_SIGN_IN,
                READ_EVENTS,
            ),
            Case(stoppedBy("return", "\"storageFull\""), ProjectTransferObstacle.STORAGE_FULL, emptyList()),
            Case(stoppedBy("share", "\"somethingNew\""), null, emptyList()),
            Case(stoppedBy("share", "null"), null, emptyList()),
            Case(failure("share"), null, emptyList()),
        ).forEach { case ->
            val body = sharingAnswer("failed", spaceId = "\"s1\"", failure = case.failure)
            val read = repository(recorder(body = body)).sharing("p1").done()
            assertEquals(case.obstacle, read.obstacle, case.failure)
            assertEquals(case.events, read.obstacleEvents, case.failure)
        }
    }

    @Test fun `a start refused for events hands them over`() = runTest {
        fun refusal(details: String) =
            """{"error":{"code":"project_not_shareable","details":$details}}"""
        listOf(
            refusal("""{"reason":"eventsNotSaved","events":$EVENTS}""") to ProjectSharingOutcome.Refused(
                ProjectSharingRefusal.NOT_SHAREABLE,
                ProjectTransferObstacle.EVENTS_NOT_SAVED,
                READ_EVENTS,
            ),
            refusal("""{"reason":"calendarSignIn","events":$EVENTS}""") to ProjectSharingOutcome.Refused(
                ProjectSharingRefusal.NOT_SHAREABLE,
                ProjectTransferObstacle.CALENDAR_SIGN_IN,
                READ_EVENTS,
            ),
            refusal("""{"reason":"systemProject","events":[]}""") to
                ProjectSharingOutcome.Refused(ProjectSharingRefusal.NOT_SHAREABLE),
        ).forEach { (body, expected) ->
            val answered = repository(recorder(HttpStatusCode.Conflict, body)).start("p1", listOf(FRIEND), true)
            assertEquals(expected, answered.content(), body)
        }
    }
}
