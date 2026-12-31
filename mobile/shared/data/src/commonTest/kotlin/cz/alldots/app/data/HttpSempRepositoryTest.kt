package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempChangeKind
import cz.alldots.app.domain.SempHandoff
import cz.alldots.app.domain.SempHandoffOutcome
import cz.alldots.app.domain.SempMentionHit
import cz.alldots.app.domain.SempMessageStatus
import cz.alldots.app.domain.SempRefInput
import cz.alldots.app.domain.SempRefKind
import cz.alldots.app.domain.SempRevertConflict
import cz.alldots.app.domain.SempReviewMark
import cz.alldots.app.domain.SempReviewSegment
import cz.alldots.app.domain.SempRole
import cz.alldots.app.domain.SempSendRequest
import cz.alldots.app.domain.SempStepStatus
import cz.alldots.app.domain.SempThreadKind
import cz.alldots.app.domain.SempThreadsQuery
import cz.alldots.app.domain.SempUpload
import cz.alldots.app.domain.Tenant
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val SERVER = "https://s.example"

private const val THREAD_LIST =
    """{"rows":[""" +
        """{"id":"t1","kind":"chat","title":"Plan","preview":"Done.","lastActivityAt":"2026-10-21T13:21:00.000Z",""" +
        """"hasPendingApproval":true,"heartbeat":null,"subject":null},""" +
        """{"id":"t2","kind":"tick","title":"Weekly","preview":{"key":"approval.outcome.executed","params":{}},""" +
        """"lastActivityAt":"2026-10-20T21:00:00.000Z","hasPendingApproval":false,""" +
        """"heartbeat":{"id":"h","name":"Weekly","projectItemId":"p","projectName":"Diary"},"subject":null},""" +
        """{"id":"t3","kind":"item","title":null,"preview":null,"lastActivityAt":"2026-10-19T08:00:00.000Z",""" +
        """"hasPendingApproval":false,"heartbeat":null,"subject":{"inboxItemId":"i1","exists":true}},""" +
        """{"id":"t4","kind":"future","title":null,"preview":null,"lastActivityAt":"2026-10-18T08:00:00.000Z"}""" +
        """],"nextCursor":"next"}"""

private const val MESSAGES =
    """{"rows":[""" +
        """{"id":"a1","role":"assistant","text":"Hotovo.","system":null,"context":null,"replyToMessageId":"u1",""" +
        """"attempt":2,"replaced":false,"agentRunId":"r1","status":"done",""" +
        """"createdAt":"2026-10-21T13:24:06.000000Z",""" +
        """"steps":[{"kind":"tool","status":"ok","durationMs":400,"label":{"key":"k","params":{}},""" +
        """"detail":{"key":"d","params":{}}},{"kind":"tool","status":"wait","durationMs":0,""" +
        """"approvalRequestId":"ap1","approval":{"status":"pending","executionStatus":"not_approved",""" +
        """"conflictReason":null}},{"kind":"model","status":"surprise","durationMs":1}],""" +
        """"changes":[{"itemId":"i","databaseId":"d","change":"updated","changedKeys":["date"],""" +
        """"resolved":{"label":"Send invoice","databaseKey":"tasks","state":"active"}}],""" +
        """"outcome":"incomplete","incompleteReason":"toolTimeout","run":null},""" +
        """{"id":"u1","role":"user","text":"Move it","system":null,"context":[{"kind":"item","itemId":"i",""" +
        """"databaseId":"d","resolved":{"label":"Send invoice","databaseKey":"tasks","state":"active"}},""" +
        """{"kind":"mailThread","threadId":"m1","resolved":{"label":null,"databaseKey":null,"state":"purged"}},""" +
        """{"kind":"sleepNight","night":"2026-10-20"}],"replyToMessageId":null,"agentRunId":null,"status":null,""" +
        """"createdAt":"2026-10-21T13:24:00.000000Z","outcome":"complete","run":null},""" +
        """{"id":"s1","role":"system","text":null,"system":{"key":"approval.outcome.rejected","params":null},""" +
        """"context":[],"replyToMessageId":null,"agentRunId":null,"status":null,""" +
        """"createdAt":"2026-10-21T13:25:00.000000Z","outcome":"complete","run":null},""" +
        """{"id":"e1","role":"assistant","text":null,"context":null,"replyToMessageId":"u2","agentRunId":null,""" +
        """"status":"error","createdAt":"2026-10-21T13:26:00.000000Z","outcome":"complete","run":null,""" +
        """"error":{"code":"modelError","message":"The model failed."}},""" +
        """{"id":"x","role":"robot","text":null,"createdAt":"2026-10-21T13:27:00.000000Z"}""" +
        """],"nextCursor":null}"""

class HttpSempRepositoryTest {
    private val requests = mutableListOf<HttpRequestData>()
    private val bodies = mutableListOf<String>()
    private val tenants = ItemTenants()

    private fun repository(
        handler: suspend MockRequestHandleScope.(HttpRequestData) -> HttpResponseData,
    ): HttpSempRepository {
        val storage = InMemorySessionStorage().apply { save(StoredSession(SERVER, "tok")) }
        val engine = MockEngine { request ->
            requests += request
            bodies += request.body.toByteArray().decodeToString()
            handler(request)
        }
        val api = AuthenticatedApi(ApiClient(engine), storage) {}
        return HttpSempRepository(api, { api.inSpace(it) }, tenants)
    }

    private fun MockRequestHandleScope.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))

    @Test
    fun `a review keeps its marked segments and a mark this app does not know refuses it`() = runTest {
        fun review(mark: String) = """{"itemId":"i1","databaseId":"d1","databaseKey":"tasks","spaceId":null,
            "title":"Plan","change":"updated","revertible":true,"revertedAt":null,"properties":[],
            "segments":[{"mark":"$mark","markdown":"Hi"}]}"""

        val read = repository { json(review("added")) }.review("m1", "i1") as RepositoryResult.Content
        val refused = repository { json(review("moved")) }.review("m1", "i1")

        assertEquals("/api/semp/messages/m1/changes/i1", requests.first().url.encodedPath)
        assertEquals(listOf(SempReviewSegment(SempReviewMark.ADDED, "Hi")), read.value.segments)
        assertEquals(RepositoryResult.Failure(FailureKind.INVALID_DATA), refused)
    }

    @Test
    fun `a file goes up as its bytes under its encoded name and answers its item`() = runTest {
        val repository = repository { json("""{"id":"i1","databaseId":"d1"}""") }

        val result = repository.uploadFile("žluť.txt", "text/plain", "abc".encodeToByteArray())

        assertEquals(RepositoryResult.Content(SempUpload("i1", "d1")), result)
        assertEquals("/api/files", requests.single().url.encodedPath)
        assertEquals("abc", bodies.single())
        assertEquals("%C5%BElu%C5%A5.txt", requests.single().headers["X-Filename"])
        assertEquals("text/plain", requests.single().body.contentType?.toString())
    }

    @Test
    fun `a mention search sends the query and maps what it finds`() = runTest {
        val repository = repository {
            json(
                """{"results":[{"itemId":"i1","databaseId":"d1","databaseKey":"tasks","title":"Plan",
                    "projectTitle":"Home"}]}""",
            )
        }

        val result = repository.mentions("Pl")

        assertEquals("Pl", requests.single().url.parameters["q"])
        assertEquals(RepositoryResult.Content(listOf(SempMentionHit("i1", "d1", "tasks", "Plan", "Home"))), result)
    }

    @Test
    fun `a revert posts to the message and says which items changed since`() = runTest {
        val repository = repository {
            json(
                """{"revertedAt":"2026-01-01T00:00:00Z","reverted":["i1"],
                    "conflicts":[{"itemId":"i2","reason":"changedSince"}]}""",
            )
        }

        val result = (repository.revert("m1") as RepositoryResult.Content).value

        assertEquals("/api/semp/messages/m1/revert", requests.single().url.encodedPath)
        assertEquals(HttpMethod.Post, requests.single().method)
        assertEquals(listOf(SempRevertConflict("i2", changedSince = true)), result.conflicts)
    }

    @Test
    fun `the history asks for the kinds the search and the page and maps every row it can read`() = runTest {
        val repository = repository { json(THREAD_LIST) }

        val query = SempThreadsQuery(
            setOf(SempThreadKind.CHAT, SempThreadKind.TICK),
            search = "faktura",
            cursor = "c1",
            subjectInboxItemId = "i1",
        )
        val page = (repository.threads(query) as RepositoryResult.Content).value
        val request = requests.single()

        assertEquals("chat,tick", request.url.parameters["kind"])
        assertEquals("faktura", request.url.parameters["q"])
        assertEquals("c1", request.url.parameters["cursor"])
        assertEquals("i1", request.url.parameters["subjectInboxItemId"])
        assertEquals("50", request.url.parameters["limit"])
        val rows = page.rows
        assertEquals(listOf("t1", "t2", "t3"), rows.map { it.id })
        assertEquals("next", page.nextCursor)
        assertEquals("Done.", rows[0].preview?.text)
        assertTrue(rows[0].hasPendingApproval)
        assertEquals("approval.outcome.executed", rows[1].preview?.systemKey)
        assertEquals("Diary", rows[1].projectName)
        assertEquals(SempThreadKind.ITEM, rows[2].kind)
        assertEquals("i1", rows[2].subjectInboxItemId)
        assertNull(rows[2].preview)
    }

    @Test
    fun `a tick thread keeps its automation and its running run`() = runTest {
        val repository = repository {
            json(
                """{"id":"t2","kind":"tick","title":"Weekly","createdAt":"x","lastActivityAt":"y","heartbeat":""" +
                    """{"id":"h","name":"Weekly","rule":{"kind":"cron"},"enabled":true,"projectItemId":"p",""" +
                    """"projectName":null,"canTrigger":true},"activeRun":{"agentRunId":"r9","startedAt":"z"}}""",
            )
        }

        val thread = (repository.thread("t2") as RepositoryResult.Content).value

        assertEquals("/api/semp/threads/t2", requests.single().url.encodedPath)
        assertEquals(SempThreadKind.TICK, thread.kind)
        assertEquals("h", thread.tick?.heartbeatId)
        assertTrue(thread.tick?.canTrigger == true)
        assertNull(thread.tick?.projectName)
        assertEquals("r9", thread.activeRunId)
    }

    @Test
    fun `a thread of an unknown kind is invalid data`() = runTest {
        val repository = repository { json("""{"id":"t","kind":"voice","createdAt":"x","lastActivityAt":"y"}""") }

        assertEquals(RepositoryResult.Failure(FailureKind.INVALID_DATA), repository.thread("t"))
    }

    @Test
    fun `messages map the reply the steps the changes the context and the failure`() = runTest {
        val repository = repository { json(MESSAGES) }

        val page = (repository.messages("t1", "before-1") as RepositoryResult.Content).value
        val request = requests.single()

        assertEquals("/api/semp/threads/t1/messages", request.url.encodedPath)
        assertEquals("before-1", request.url.parameters["before"])
        assertEquals(listOf("a1", "u1", "s1", "e1"), page.rows.map { it.id })
        val reply = page.rows[0]
        assertEquals(SempRole.ASSISTANT, reply.role)
        assertEquals(2, reply.attempt)
        assertEquals("u1", reply.replyToMessageId)
        assertEquals("r1", reply.agentRunId)
        assertTrue(reply.incomplete)
        assertEquals(listOf(SempStepStatus.OK, SempStepStatus.WAIT), reply.steps.map { it.status })
        assertEquals("pending", reply.steps[1].approval?.status)
        assertEquals("ap1", reply.steps[1].approvalRequestId)
        assertEquals(SempChangeKind.UPDATED, reply.changes.single().kind)
        assertEquals("Send invoice", reply.changes.single().label)
        assertTrue(reply.changes.single().active)
        val user = page.rows[1]
        assertEquals(SempMessageStatus.DONE, user.status)
        assertEquals(listOf(SempRefKind.ITEM, SempRefKind.MAIL_THREAD, SempRefKind.OTHER), user.context.map { it.kind })
        assertEquals("Send invoice", user.context[0].label)
        assertEquals("tasks", user.context[0].databaseKey)
        assertEquals("d", user.context[0].databaseId)
        assertTrue(!user.context[1].exists)
        assertEquals("approval.outcome.rejected", page.rows[2].systemKey)
        val failed = page.rows[3]
        assertEquals(SempMessageStatus.ERROR, failed.status)
        assertEquals("modelError", failed.error?.code)
        assertEquals("The model failed.", failed.error?.message)
    }

    @Test
    fun `a message to a new chat carries only the references the server takes`() = runTest {
        val repository = repository { request ->
            if (request.url.encodedPath == "/api/items/i2") {
                json("""{"id":"i2","databaseId":"d2"}""")
            } else {
                json("""{"threadId":"t9","messageId":"m1","assistantMessageId":"m2"}""")
            }
        }

        val receipt = repository.send(
            SempSendRequest(
                threadId = null,
                subjectInboxItemId = null,
                text = "Move it",
                context = listOf(
                    SempRefInput(SempRefKind.ITEM, "i1", "d1"),
                    SempRefInput(SempRefKind.ITEM, "i2", null),
                    SempRefInput(SempRefKind.AGENT_RUN, "r1", null),
                    SempRefInput(SempRefKind.OTHER, "x", null),
                ),
            ),
        )

        assertEquals("t9", (receipt as RepositoryResult.Content).value.threadId)
        assertEquals(listOf("/api/items/i2", "/api/semp/threads"), requests.map { it.url.encodedPath })
        val request = requests.last()
        assertEquals(HttpMethod.Post, request.method)
        val body = Json.parseToJsonElement(bodies.last()).jsonObject
        assertEquals("Move it", body.getValue("text").jsonPrimitive.content)
        val context = body.getValue("context").toString()
        assertEquals(
            """[{"kind":"item","itemId":"i1","databaseId":"d1"},{"kind":"item","itemId":"i2","databaseId":"d2"},""" +
                """{"kind":"agentRun","agentRunId":"r1"}]""",
            context,
        )
        assertTrue("subject" !in body)
    }

    @Test
    fun `an occurrence that is not stored is sent as its series`() = runTest {
        val repository = repository { request ->
            if (request.url.encodedPath == "/api/items/s1") {
                json("""{"id":"s1","databaseId":"d2"}""")
            } else {
                json("""{"threadId":"t9","messageId":"m1","assistantMessageId":"m2"}""")
            }
        }

        val occurrence = SempRefInput(SempRefKind.ITEM, "s1@2026-12-22", null)
        repository.send(SempSendRequest(null, null, "Hi", listOf(occurrence)))

        val context = Json.parseToJsonElement(bodies.last()).jsonObject.getValue("context").toString()
        assertEquals("""[{"kind":"item","itemId":"s1","databaseId":"d2"}]""", context)
    }

    @Test
    fun `a change names the space the server does`() = runTest {
        fun change(id: String, space: String) =
            """{"itemId":"$id","databaseId":"d","change":"updated","changedKeys":[]$space,""" +
                """"resolved":{"label":"x","databaseKey":"tasks","state":"active"}}"""
        val changes = listOf(change("a", ""","spaceId":"s1""""), change("b", ""","spaceId":null"""), change("c", ""))
        val repository = repository {
            json(
                """{"rows":[{"id":"a1","role":"assistant","text":"","context":[],""" +
                    """"createdAt":"2026-10-21T13:24:06.000000Z","steps":[],""" +
                    """"changes":[${changes.joinToString(",")}]}],"nextCursor":null}""",
            )
        }

        val read = (repository.messages("t1", null) as RepositoryResult.Content).value

        assertEquals(listOf(Tenant.Space("s1"), null, null), read.rows.single().changes.map { it.tenant })
    }

    @Test
    fun `an item of a shared project is looked up there when the message is sent`() = runTest {
        val repository = repository { request ->
            when {
                request.url.encodedPath.contains("/api/items/") ->
                    json("""{"id":"x","databaseId":"there-${request.url.encodedPath.substringAfterLast('/')}"}""")
                else -> json("""{"threadId":"t9","messageId":"m1","assistantMessageId":"m2"}""")
            }
        }
        tenants.learn(listOf("moved", "s1"), Tenant.Space("s"))

        repository.send(
            SempSendRequest(
                null,
                null,
                "Hi",
                listOf(
                    SempRefInput(SempRefKind.ITEM, "attached", "old", Tenant.Space("s")),
                    SempRefInput(SempRefKind.ITEM, "moved", "old"),
                    SempRefInput(SempRefKind.ITEM, "s1@2026-12-22", null),
                ),
            ),
        )

        assertEquals(
            listOf("/api/spaces/s/api/items/moved", "/api/spaces/s/api/items/s1", "/api/semp/threads"),
            requests.map { it.url.encodedPath },
        )
        assertEquals(
            """[{"kind":"item","itemId":"attached","databaseId":"old"},""" +
                """{"kind":"item","itemId":"moved","databaseId":"there-moved"},""" +
                """{"kind":"item","itemId":"s1","databaseId":"there-s1"}]""",
            Json.parseToJsonElement(bodies.last()).jsonObject.getValue("context").toString(),
        )
    }

    @Test
    fun `an item whose database cannot be read is not sent without it`() = runTest {
        val repository = repository { request ->
            if (request.url.encodedPath == "/api/items/i2") json("{}", HttpStatusCode.NotFound) else json("{}")
        }

        val request = SempSendRequest(null, null, "Move it", listOf(SempRefInput(SempRefKind.ITEM, "i2", null)))

        val receipt = repository.send(request)

        assertEquals(RepositoryResult.Failure(FailureKind.NOT_FOUND), receipt)
        assertEquals(listOf("/api/items/i2"), requests.map { it.url.encodedPath })
    }

    @Test
    fun `a message about an inbox item names its subject and sends no context`() = runTest {
        val repository = repository { json("""{"threadId":"t9","messageId":"m1","assistantMessageId":"m2"}""") }

        repository.send(SempSendRequest(null, "inbox-1", "Change it", emptyList()))

        val body = Json.parseToJsonElement(bodies.single()).jsonObject
        assertEquals("inbox-1", body.getValue("subject").jsonObject.getValue("inboxItemId").jsonPrimitive.content)
        assertTrue("context" !in body)
    }

    @Test
    fun `a message to a thread goes to its messages and the retry and the regeneration to theirs`() = runTest {
        val repository = repository { json("""{"threadId":"t1","messageId":"m1","assistantMessageId":"m2"}""") }

        repository.send(SempSendRequest("t1", null, "Hi", emptyList()))
        repository.retry("t1", "a1")
        repository.regenerate("t1", "a2")

        assertEquals(
            listOf(
                "/api/semp/threads/t1/messages",
                "/api/semp/threads/t1/messages/a1/retry",
                "/api/semp/threads/t1/messages/a2/regenerate",
            ),
            requests.map { it.url.encodedPath },
        )
        assertEquals(listOf(HttpMethod.Post, HttpMethod.Post, HttpMethod.Post), requests.map { it.method })
    }

    @Test
    fun `answers that are not usable become the failure they stand for`() = runTest {
        val missing = repository { json("{}", HttpStatusCode.NotFound) }
        val busy = repository { json("{}", HttpStatusCode.ServiceUnavailable) }
        val garbled = repository { json("""{"rows":"no"}""") }

        assertEquals(RepositoryResult.Failure(FailureKind.NOT_FOUND), missing.messages("t1", null))
        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), busy.retry("t1", "a1"))
        assertEquals(RepositoryResult.Failure(FailureKind.INVALID_DATA), garbled.threads(SempThreadsQuery(emptySet())))
    }

    @Test
    fun `a message that ends a hand-off says how it ended and where its run is`() = runTest {
        val names = """"spaceId":"S1","spaceName":"Family","projectItemId":"p1","agentRunId":"r1""""
        fun handoff(outcome: SempHandoffOutcome, space: String? = "Family", project: String? = "Trip") =
            SempHandoff(outcome, "S1", space, project, "r1")
        val cases: List<Pair<String, SempHandoff?>> = listOf(
            """{"key":"handoff.outcome.done","params":{$names,"projectName":"Trip","result":"Booked."}}""" to
                handoff(SempHandoffOutcome.Done("Booked.")),
            """{"key":"handoff.outcome.done","params":{$names,"projectName":null,"result":""}}""" to
                handoff(SempHandoffOutcome.Done(null), project = null),
            """{"key":"handoff.outcome.error","params":{$names,"projectName":"Trip","errorCode":"modelError"}}""" to
                handoff(SempHandoffOutcome.Failed("modelError")),
            """{"key":"handoff.outcome.done","params":{"spaceId":"S1","spaceName":null,"agentRunId":"r1"}}""" to
                handoff(SempHandoffOutcome.Done(null), space = null, project = null),
            """{"key":"handoff.outcome.done","params":{"spaceId":"S1"}}""" to null,
            """{"key":"handoff.outcome.error","params":null}""" to null,
            """{"key":"approval.outcome.executed","params":{$names}}""" to null,
        )
        val rows = cases.mapIndexed { index, (system, _) ->
            """{"id":"m$index","role":"system","text":null,"system":$system,"createdAt":"2026-12-22"}"""
        }
        val repository = repository { json("""{"rows":[${rows.joinToString(",")}],"nextCursor":null}""") }

        val messages = (repository.messages("t1", null) as RepositoryResult.Content).value.rows

        assertEquals(cases.map { it.second }, messages.map { it.handoff })
        assertEquals("handoff.outcome.done", messages.first().systemKey)
    }
}
