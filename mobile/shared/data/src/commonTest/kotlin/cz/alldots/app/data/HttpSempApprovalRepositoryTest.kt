package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempApprovalExecution
import cz.alldots.app.domain.SempApprovalRisk
import cz.alldots.app.domain.SempApprovalSource
import cz.alldots.app.domain.SempApprovalStatus
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockEngineConfig
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val ROW =
    """{"id":"a1","toolName":"item.delete","riskClass":"destructive","riskLevel":"irreversible",""" +
        """"requestedAt":"2026-10-21T13:24:00.000Z","safeSummary":{"kind":"genericOperation",""" +
        """"operationName":"item.delete","argKeys":["databaseId","itemId"]},"agentRunId":"r1","projectItemId":"p",""" +
        """"projectName":"Finance","reason":null,"description":{"key":"approval.itemDelete","params":""" +
        """{"itemName":"Tax return","databaseName":"Tasks","linkedCount":2,"restorableDays":30,""" +
        """"projectName":null}},""" +
        """"breaksLinks":[{"itemId":"x"}],"endsInheritance":[],"source":{"kind":"chat","threadId":"th",""" +
        """"threadTitle":"Plan","heartbeatId":null,"heartbeatName":null,"mcpClientName":null}}"""

class HttpSempApprovalRepositoryTest {
    private val requests = mutableListOf<HttpRequestData>()
    private val bodies = mutableListOf<String>()

    private fun repository(
        handler: suspend MockRequestHandleScope.(HttpRequestData) -> HttpResponseData,
    ): HttpSempApprovalRepository {
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        val engine = MockEngine { request ->
            requests += request
            bodies += request.body.toByteArray().decodeToString()
            handler(request)
        }
        return HttpSempApprovalRepository(AuthenticatedApi(ApiClient(engine), storage) {})
    }

    private fun MockRequestHandleScope.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))

    @Test
    fun `the pending queue asks for pending requests and maps a row with its description and source`() = runTest {
        val repository = repository { json("""{"rows":[$ROW],"nextCursor":"n"}""") }

        val page = (repository.list(pending = true, cursor = "c") as RepositoryResult.Content).value

        val request = requests.single()
        assertEquals("/api/approval-requests", request.url.encodedPath)
        assertEquals("pending", request.url.parameters["status"])
        assertEquals("c", request.url.parameters["cursor"])
        assertEquals("n", page.nextCursor)
        val row = page.rows.single()
        assertEquals(SempApprovalRisk.IRREVERSIBLE, row.risk)
        assertEquals(SempApprovalSource.CHAT, row.source)
        assertEquals("Plan", row.threadTitle)
        assertEquals("approval.itemDelete", row.description?.key)
        assertEquals("Tax return", row.description?.params?.get("itemName"))
        assertEquals("2", row.description?.params?.get("linkedCount"))
        assertNull(row.description?.params?.get("projectName"))
        assertEquals("item.delete", row.call.label)
        assertEquals(listOf("databaseId", "itemId"), row.call.argumentKeys)
        assertEquals("Finance", row.projectName)
        assertTrue(row.breaksLink)
        assertEquals(SempApprovalStatus.PENDING, row.status)
        assertEquals(SempApprovalExecution.NOT_RUN, row.execution)
    }

    @Test
    fun `the decided list maps how an approved request came out`() = runTest {
        val decided = ROW.dropLast(1) +
            ""","status":"approved","decidedAt":"t","executionStatus":"conflict","conflictReason":""" +
            """{"key":"approval.conflict.deleted"}}"""
        val repository = repository { json("""{"rows":[$decided],"nextCursor":null}""") }

        val row = (repository.list(pending = false, cursor = null) as RepositoryResult.Content).value.rows.single()

        assertEquals("decided", requests.single().url.parameters["status"])
        assertEquals(SempApprovalStatus.APPROVED, row.status)
        assertEquals(SempApprovalExecution.CONFLICT, row.execution)
        assertEquals("approval.conflict.deleted", row.conflictKey)
    }

    @Test
    fun `an mcp request names its server and tool and a row of an unknown source is skipped`() = runTest {
        val mcp = ROW.replace(
            """{"kind":"genericOperation","operationName":"item.delete","argKeys":["databaseId","itemId"]}""",
            """{"kind":"mcpInvoke","mcpServerName":"Gmail","mcpToolName":"send_email","argKeys":["to"]}""",
        ).replace(""""kind":"chat"""", """"kind":"mcp"""")
        val unknown = ROW.replace(""""kind":"chat"""", """"kind":"fax"""")
        val repository = repository { json("""{"rows":[$mcp,$unknown],"nextCursor":null}""") }

        val rows = (repository.list(pending = true, cursor = null) as RepositoryResult.Content).value.rows

        assertEquals(1, rows.size)
        assertEquals(SempApprovalSource.MCP, rows[0].source)
        assertEquals("Gmail - send_email", rows[0].call.label)
    }

    @Test
    fun `the count asks for pending requests`() = runTest {
        val repository = repository { json("""{"count":3}""") }

        assertEquals(RepositoryResult.Content(3), repository.pendingCount())
        assertEquals("/api/approval-requests/count", requests.single().url.encodedPath)
        assertEquals("pending", requests.single().url.parameters["status"])
    }

    @Test
    fun `one request is read by its id in whatever status it has`() = runTest {
        val repository = repository {
            json(ROW.dropLast(1) + ""","status":"approved","executionStatus":"succeeded"}""")
        }

        val row = (repository.get("a1") as RepositoryResult.Content).value

        assertEquals("/api/approval-requests/a1", requests.single().url.encodedPath)
        assertEquals(SempApprovalExecution.SUCCEEDED, row.execution)
    }

    @Test
    fun `a decision patches the request and answers it as it stands`() = runTest {
        val repository = repository {
            json(ROW.dropLast(1) + ""","status":"approved","executionStatus":"queued","outcome":"decided"}""")
        }

        val row = (repository.decide("a1", approve = true) as RepositoryResult.Content).value

        assertEquals(HttpMethod.Patch, requests.single().method)
        assertEquals("/api/approval-requests/a1", requests.single().url.encodedPath)
        assertEquals("""{"decision":"approved"}""", bodies.single())
        assertEquals(SempApprovalExecution.QUEUED, row.execution)
    }

    @Test
    fun `a rejection says rejected and a request that is gone is not found`() = runTest {
        val repository = repository { json("{}", HttpStatusCode.NotFound) }

        assertEquals(RepositoryResult.Failure(FailureKind.NOT_FOUND), repository.decide("a1", approve = false))
        assertEquals("""{"decision":"rejected"}""", bodies.single())
    }

    @Test
    fun `a decided row says when it was decided`() = runTest {
        val decided = ROW.dropLast(1) + ""","status":"rejected","decidedAt":"2026-10-21T14:00:00.000Z"}"""
        val repository = repository { json("""{"rows":[$decided],"nextCursor":null}""") }

        val row = (repository.list(pending = false, cursor = null) as RepositoryResult.Content).value.rows.single()

        assertEquals("2026-10-21T14:00:00.000Z", row.decidedAt)
    }

    @Test
    fun `the requests of a space are listed counted read and decided in the space`() = runTest {
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        val engine = MockEngine { request ->
            requests += request
            json("{}")
        }
        val space = HttpSempApprovalRepository(AuthenticatedApi(ApiClient(engine), storage) {}.inSpace("S1"))

        space.list(pending = true, cursor = null)
        space.pendingCount()
        space.get("a1")
        space.decide("a1", approve = true)

        val path = "/api/spaces/S1/api/approval-requests"
        assertEquals(
            listOf("GET $path", "GET $path/count", "GET $path/a1", "PATCH $path/a1"),
            requests.map { "${it.method.value} ${it.url.encodedPath}" },
        )
    }

    /** The approvals of a device that keeps what it reads, of the space [spaceId] or the person's own. */
    @OptIn(ExperimentalCoroutinesApi::class)
    private fun TestScope.kept(spaceId: String?, answer: (HttpRequestData) -> String?): HttpSempApprovalRepository {
        val config = MockEngineConfig()
        config.dispatcher = StandardTestDispatcher(testScheduler)
        config.addHandler { request ->
            requests += request
            json(answer(request) ?: error("no network"))
        }
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        val layer = OfflineLayer(
            OfflineStore(newTestDirectory(), StandardTestDispatcher(testScheduler)),
            backgroundScope,
        )
        val api = AuthenticatedApi(ApiClient(MockEngine(config)), storage, offline = layer) {}
        return HttpSempApprovalRepository(spaceId?.let(api::inSpace) ?: api)
    }

    @Test
    fun `with kept data a decision answers as the server does and what follows is read from the server`() = runTest {
        for (spaceId in listOf(null, "S1")) {
            var execution = "queued"
            val repository = kept(spaceId) {
                ROW.dropLast(1) + ""","status":"approved","executionStatus":"$execution"}"""
            }

            val decided = (repository.decide("a1", approve = true) as RepositoryResult.Content).value
            val first = (repository.current("a1") as RepositoryResult.Content).value
            execution = "succeeded"
            val second = (repository.current("a1") as RepositoryResult.Content).value

            assertEquals(
                listOf(SempApprovalExecution.QUEUED, SempApprovalExecution.QUEUED, SempApprovalExecution.SUCCEEDED),
                listOf(decided, first, second).map { it.execution },
            )
        }
        val path = "/api/approval-requests/a1"
        val personal = listOf("PATCH $path", "GET $path", "GET $path")
        assertEquals(
            personal + personal.map { it.replace("/api/", "/api/spaces/S1/api/") },
            requests.map { "${it.method.value} ${it.url.encodedPath}" },
        )
    }

    @Test
    fun `with kept data a decision without a connection fails and is not sent later`() = runTest {
        for (spaceId in listOf(null, "S1")) {
            var reachable = false
            val repository = kept(spaceId) { if (reachable) """{"count":1}""" else null }

            assertEquals(
                RepositoryResult.Failure(FailureKind.UNAVAILABLE),
                repository.decide("a1", approve = true),
            )
            reachable = true
            requests.clear()
            repository.pendingCount()
            testScheduler.advanceTimeBy(60_000)

            assertEquals(emptyList(), requests.filter { it.method == HttpMethod.Patch })
        }
    }
}
