package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.ProjectMailMissing
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.MailAdder
import cz.alldots.app.domain.MailNamedRef
import cz.alldots.app.domain.ProjectMailPage
import cz.alldots.app.domain.ProjectMailThread
import cz.alldots.app.domain.RepositoryResult
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockEngineConfig
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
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
import kotlin.test.assertIs
import kotlin.test.assertNull

private const val BASE = "/api/spaces/$SPACE_A"

private const val ROW = """{"threadId":"th1","subject":"Offer","lastMessageAt":"2026-12-20T10:00:00Z",
    "lastSender":{"name":"Jan","address":"jan@example.com"},"messageCount":2,"preview":"Hello",
    "hasAttachment":true,"project":{"id":"p2","name":"Garden"},
    "addedBy":[{"userId":"u1","displayName":"Eva"}],"mine":"own-1"}"""

private const val BARE_ROW = """{"threadId":"th2","lastMessageAt":"2026-12-19T10:00:00Z",
    "lastSender":{"name":"","address":"a@example.com"}}"""

private fun remoteMessage(id: String) =
    """{"emailId":"$id","contentState":"remote","preview":"snippet of $id","date":"2026-12-20T10:00:00Z"}"""

private val REASONS = mapOf(
    "pending" to ProjectMailMissing.PENDING,
    "mailboxUnavailable" to ProjectMailMissing.MAILBOX_UNAVAILABLE,
    "reauthorizationRequired" to ProjectMailMissing.REAUTHORIZATION_REQUIRED,
    "messageNotFound" to ProjectMailMissing.MESSAGE_NOT_FOUND,
    "providerUnreachable" to ProjectMailMissing.PROVIDER_UNREACHABLE,
    "attachmentTooLarge" to ProjectMailMissing.ATTACHMENT_TOO_LARGE,
    "somethingNew" to ProjectMailMissing.PROVIDER_UNREACHABLE,
)

private const val DATABASES =
    """{"databases":[{"id":"db-threads","databaseId":"db-threads","key":"threads","name":"Threads"}]}"""

private val THREAD = """{"threadId":"th1","itemId":"i1","subject":"Offer",
    "projects":[{"id":"p1","name":"House"}],
    "messages":[{"emailId":"full","isOwn":true,"from":{"name":"Me","address":"me@example.com"},
        "to":[{"name":"Jan","address":"jan@example.com"}],"cc":[{"name":"C","address":"c@example.com"}],
        "date":"2026-12-20T10:00:00Z","bodyText":"Text","bodyHtml":"<p>Text</p>","contentState":"full",
        "preview":"Text","attachments":[{"attachmentId":"a1","filename":"plan.pdf","contentType":"application/pdf",
        "size":3,"status":"stored","blobId":"b1"}]},
        ${REASONS.keys.joinToString(",") { remoteMessage(it) }}],
    "tasks":[{"id":"t1","name":"Call"}],"addedBy":[{"userId":"u1","displayName":"Eva"}],"mine":"own-1",
    "canRemove":true}"""

private data class SentMail(val method: String, val path: String, val query: String, val body: String)

@OptIn(ExperimentalCoroutinesApi::class)
class HttpProjectMailRepositoryTest {
    private val directory = newTestDirectory()
    private val sent = mutableListOf<SentMail>()
    private var down = false

    /** The message whose content the server fails to answer. */
    private var broken: String? = null

    private fun TestScope.api(offline: Boolean = false): AuthenticatedApi {
        val config = MockEngineConfig().apply {
            dispatcher = StandardTestDispatcher(testScheduler)
            addHandler { request ->
                check(!down) { "no network" }
                val path = request.url.encodedPath
                val body = request.body.toByteArray().decodeToString()
                sent += SentMail(request.method.value, path, request.url.encodedQuery, body)
                if (path.endsWith("/messages/$broken/content")) {
                    respond("", HttpStatusCode.InternalServerError)
                } else if (path.contains("/api/blobs/")) {
                    respond("pdf", HttpStatusCode.OK)
                } else {
                    val answer = answerOf(request.method, path.removePrefix(BASE))
                    respond(answer, HttpStatusCode.OK, headersOf(HttpHeaders.ContentType, "application/json"))
                }
            }
        }
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        val layer = OfflineLayer(OfflineStore(directory, StandardTestDispatcher(testScheduler)), backgroundScope)
            .takeIf { offline }
        return AuthenticatedApi(ApiClient(MockEngine(config)), storage, offline = layer) {}.inSpace(SPACE_A)
    }

    /** The member who added the conversation gave no name. */
    private var nameless = false

    private fun answerOf(method: HttpMethod, path: String): String {
        val answer = namedAnswerOf(method, path)
        return if (nameless) answer.replace(""""displayName":"Eva"""", """"displayName":null""") else answer
    }

    private fun namedAnswerOf(method: HttpMethod, path: String): String = when {
        path == "/api/mail/threads" -> """{"threads":[$ROW,$BARE_ROW],"nextCursor":"next"}"""
        path == "/api/databases" -> DATABASES
        path.endsWith("/content") -> contentOf(path.removePrefix("/api/mail/messages/").removeSuffix("/content"))
        path.endsWith("/save") -> """{"fileItemId":"file-1"}"""
        path.endsWith("/tasks") -> """{"id":"task-1","name":"Offer"}"""
        method == HttpMethod.Delete -> "{}"
        else -> THREAD
    }

    private fun contentOf(emailId: String): String = if (emailId == "full") {
        """{"emailId":"full","contentState":"full","bodyText":"Text","bodyHtml":"<img>",
            "attachments":[{"attachmentId":"a1","filename":"plan.pdf","contentType":"application/pdf","size":3,
            "status":"stored","blobId":"b1"}]}"""
    } else {
        """{"emailId":"$emailId","contentState":"remote","reason":"$emailId"}"""
    }

    private fun <T> RepositoryResult<T>.value(): T = assertIs<RepositoryResult.Content<T>>(this).value

    @Test fun `a member without a name is read in the list and in a conversation`() = runTest {
        nameless = true
        val mail = HttpProjectMailRepository(api())

        assertEquals(listOf(MailAdder("u1", "")), mail.threads("p1", null).value().threads.first().addedBy)
        assertEquals(listOf(MailAdder("u1", "")), mail.thread("th1").value().addedBy)
    }

    @Test fun `the list is asked of the project in its space and every field is read`() = runTest {
        val mail = HttpProjectMailRepository(api())

        val page: ProjectMailPage = mail.threads("p1", null).value()
        mail.threads("p1", "next")

        assertEquals(
            listOf(
                SentMail("GET", "$BASE/api/mail/threads", "projectId=p1", ""),
                SentMail("GET", "$BASE/api/mail/threads", "projectId=p1&cursor=next", ""),
            ),
            sent,
        )
        assertEquals("next", page.nextCursor)
        val (full, bare) = page.threads
        assertEquals("Offer", full.subject)
        assertEquals("Jan" to "jan@example.com", full.senderName to full.senderAddress)
        assertEquals(2, full.messageCount)
        assertEquals("Hello", full.preview)
        assertEquals(true, full.hasAttachment)
        assertEquals(MailNamedRef("p2", "Garden"), full.project)
        assertEquals(listOf(MailAdder("u1", "Eva")), full.addedBy)
        assertEquals("own-1", full.ownThreadId)
        assertNull(bare.preview)
        assertNull(bare.project)
        assertNull(bare.ownThreadId)
    }

    @Test fun `a conversation has every field and each message without text its reason`() = runTest {
        val thread: ProjectMailThread = HttpProjectMailRepository(api()).thread("th1").value()

        assertEquals("$BASE/api/mail/threads/th1", sent.first().path)
        assertEquals("i1", thread.itemId)
        assertEquals("db-threads", thread.databaseId)
        assertEquals(listOf(MailNamedRef("p1", "House")), thread.projects)
        assertEquals(listOf(MailAdder("u1", "Eva")), thread.addedBy)
        assertEquals("own-1", thread.ownThreadId)
        assertEquals(true, thread.canRemove)
        assertEquals(listOf("t1"), thread.tasks.map { it.id })
        val full = thread.messages.first()
        assertEquals(true, full.own)
        assertEquals("Text", full.bodyText)
        assertEquals("<p>Text</p>", full.bodyHtml)
        assertEquals(listOf("c@example.com"), full.cc.map { it.address })
        assertEquals(listOf("plan.pdf"), full.attachments.map { it.filename })
        assertNull(full.missing)
        assertEquals(REASONS, thread.messages.drop(1).associate { it.emailId to it.missing })
        assertEquals("snippet of pending", thread.messages[1].preview)
        val contents = sent.filter { it.path.endsWith("/content") }
        assertEquals(REASONS.size, contents.size)
    }

    @Test fun `a message whose content cannot be read is not shown as an empty one`() = runTest {
        broken = "pending"

        val thread = HttpProjectMailRepository(api()).thread("th1").value()

        val message = thread.messages.single { it.emailId == "pending" }
        assertEquals(ProjectMailMissing.PROVIDER_UNREACHABLE, message.missing)
    }

    @Test fun `the writes and the content send their address query and body`() = runTest {
        val mail = HttpProjectMailRepository(api())

        assertEquals("<img>", mail.content("full", remoteImages = true).value().bodyHtml)
        assertEquals("file-1", mail.saveAttachment("full", "a1").value())
        assertEquals("task-1", mail.createTask("th1").value())
        mail.takeOut("th1", "p1").value()
        assertEquals("pdf", mail.attachment("full", "a1").value().decodeToString())

        assertEquals(
            listOf(
                SentMail("GET", "$BASE/api/mail/messages/full/content", "allowRemoteImages=true", ""),
                SentMail("POST", "$BASE/api/mail/messages/full/attachments/a1/save", "", "{}"),
                SentMail("POST", "$BASE/api/mail/threads/th1/tasks", "", "{}"),
                SentMail("DELETE", "$BASE/api/mail/threads/th1/project", "projectId=p1", ""),
                SentMail("GET", "$BASE/api/mail/messages/full/content", "", ""),
                SentMail("GET", "$BASE/api/blobs/b1", "", ""),
            ),
            sent,
        )
    }

    @Test fun `without a connection the lists are read from what was kept and writes fail and are not kept`() =
        runTest {
            val api = api(offline = true)
            val mail = HttpProjectMailRepository(api)
            val listed = mail.threads("p1", null).value()
            val read = mail.thread("th1").value()
            down = true
            checkNotNull(api.offline).observed(UNANSWERED)
            val before = sent.size

            assertEquals(listed, mail.threads("p1", null).value())
            assertEquals(read, mail.thread("th1").value())
            val writes = listOf(
                mail.saveAttachment("full", "a1"),
                mail.createTask("th1"),
                mail.takeOut("th1", "p1"),
            )
            writes.forEach { assertEquals(FailureKind.UNAVAILABLE, assertIs<RepositoryResult.Failure>(it).kind) }
            assertIs<RepositoryResult.Failure>(mail.attachment("full", "a1"))
            down = false
            assertEquals(before, sent.size)
        }

    @Test fun `a conversation taken out is not kept any more`() = runTest {
        val api = api(offline = true)
        val mail = HttpProjectMailRepository(api)
        mail.threads("p1", null).value()
        mail.thread("th1").value()

        mail.takeOut("th1", "p1").value()
        down = true
        checkNotNull(api.offline).observed(UNANSWERED)

        assertIs<RepositoryResult.Failure>(mail.thread("th1"))
        assertIs<RepositoryResult.Failure>(mail.threads("p1", null))
    }
}
