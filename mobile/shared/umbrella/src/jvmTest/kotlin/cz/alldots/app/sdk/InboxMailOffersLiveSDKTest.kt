package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.presentation.ChoicesPhase
import cz.alldots.app.presentation.InboxAction
import cz.alldots.app.presentation.InboxPhase
import cz.alldots.app.presentation.InboxPickerPhase
import cz.alldots.app.presentation.MailThreadAction
import cz.alldots.app.presentation.MailThreadPhase
import cz.alldots.app.presentation.MailThreadSpaceAction
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.server.cio.CIO
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.path
import io.ktor.server.response.respond
import io.ktor.server.response.respondText
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

private const val SHOWN_WAIT_MILLIS = 10_000L
private const val OWNED_SPACE = "aaaaaaaa-2222-4222-8222-aaaaaaaaaaaa"
private const val EDITED_SPACE = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb"
private const val SHARED_LIST = """{"spaces":[
    {"id":"$OWNED_SPACE","role":"owner","timezone":"UTC","name":"Garden","locale":"en",
     "project":{"id":"garden","name":"Garden"}},
    {"id":"$EDITED_SPACE","role":"editor","timezone":"UTC","name":"Hall","locale":"en",
     "project":{"id":"hall","name":"Hall"}}]}"""

private const val PROJECT_SCHEMA = """{"tenant":{"timezone":"UTC","today":"2026-12-10"},
    "databases":[{"databaseId":"projects-db","key":"projects","name":"Projects","properties":[]}]}"""
private const val PROJECT_DATABASES = """{"databases":[{"id":"projects-db","key":"projects"}]}"""

private const val CARDS = """{"total":1,"cards":[{"cardId":"card-1","source":"proposal","cardKind":"task",
    "baseKind":"task","status":"proposed","version":"1","space":{"omitted":[]},
    "envelope":{"entityKind":"database","target":"tasks-db","properties":{"name":"Call"},"relations":{}},
    "editorSchema":{"baseKind":"task","groups":[{"key":"main","fields":[
      {"key":"name","control":"text","label":"Name"},
      {"key":"project","control":"select","label":"Project","optionsSource":"project"}]}]}}]}"""

private const val OPTIONS = """{"options":[{"id":"garden","label":"Garden","spaceId":"$OWNED_SPACE"},
    {"id":"hall","label":"Hall","spaceId":"$EDITED_SPACE"},{"id":"own","label":"Home"}]}"""

private const val THREAD_DETAIL = """{"threadId":"t1","subject":"Offer","lastSender":{"name":"P","address":"p@x.cz"}}"""

private fun projectOf(id: String, name: String) = """{"items":[{"id":"$id","databaseId":"projects-db",
    "properties":{"name":"$name"},"relations":{"parent":[]}}],"nextCursor":null}"""

private fun tenantAnswer(path: String, project: String): String? = when (path) {
    "/api/schema" -> PROJECT_SCHEMA
    "/api/databases" -> PROJECT_DATABASES
    "/api/databases/projects-db/query" -> projectOf(project, project.replaceFirstChar(Char::uppercase))
    else -> null
}

/** The personal tenant and two shared projects on the loopback interface; every path asked is recorded in [asked]. */
private class SharedProjectsServer {
    val asked = CopyOnWriteArrayList<String>()
    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"
    private val server: EmbeddedServer<*, *> = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        routing {
            route("{path...}") {
                handle {
                    val path = call.request.path()
                    asked += path
                    val answer = when {
                        path == "/api/spaces" -> SHARED_LIST
                        path == "/api/shared-projects/places" -> """{"places":[]}"""
                        path == "/api/inbox/cards" -> CARDS
                        path == "/api/proposals/card-1/options" -> OPTIONS
                        path == "/api/mail/threads/t1" -> THREAD_DETAIL
                        path.startsWith("/api/spaces/$OWNED_SPACE") ->
                            tenantAnswer(path.removePrefix("/api/spaces/$OWNED_SPACE"), "garden")
                        path.startsWith("/api/spaces/$EDITED_SPACE") ->
                            tenantAnswer(path.removePrefix("/api/spaces/$EDITED_SPACE"), "hall")
                        else -> tenantAnswer(path, "own")
                    }
                    if (answer == null) {
                        call.respond(HttpStatusCode.NotFound)
                    } else {
                        call.respondText(answer, ContentType.Application.Json)
                    }
                }
            }
        }
    }.start(wait = false)

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)
}

/** What the Inbox and a mail thread offer in an app with the screens of the shared projects and in one without. */
@OptIn(ExperimentalCoroutinesApi::class)
class InboxMailOffersLiveSDKTest {
    private val server = SharedProjectsServer()
    private val storage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok")) }

    // One thread, with the real clock: reads sent in one batch are collected for a real moment.
    @BeforeTest fun installMain() = Dispatchers.setMain(Dispatchers.Default.limitedParallelism(1))

    @AfterTest fun tearDown() {
        Dispatchers.resetMain()
        server.stop()
    }

    private fun sdk(offersSpaces: Boolean) = HomeSDK(sessionStorage = storage, offersSpaces = offersSpaces)

    /** The projects the picker of the card offers, with the space of a shared one. */
    private suspend fun offeredToACard(offersSpaces: Boolean): List<Pair<String?, String?>> {
        val inbox = sdk(offersSpaces).inbox.inboxViewModel()
        withTimeout(SHOWN_WAIT_MILLIS) { inbox.state.first { it.phase == InboxPhase.CONTENT } }
        inbox.onAction(InboxAction.OpenPicker("card-1", "project"))
        val shown = withTimeout(SHOWN_WAIT_MILLIS) {
            inbox.state.first { state ->
                val picker = state.picker
                picker?.phase == InboxPickerPhase.READY &&
                    (!offersSpaces || picker.options.any { it.spaceId != null })
            }
        }
        inbox.close()
        return shown.picker!!.options.map { it.id to it.spaceId }
    }

    @Test fun `a card is offered the shared project the person owns`() = runBlocking<Unit> {
        assertEquals(listOf("garden" to OWNED_SPACE, "own" to null), offeredToACard(offersSpaces = true))
    }

    @Test fun `a thread is offered every shared project the person may edit`() = runBlocking<Unit> {
        val thread = sdk(offersSpaces = true).mail.threadViewModel("t1", showsHtml = false, followsChanges = false)
        withTimeout(SHOWN_WAIT_MILLIS) {
            thread.state.first { it.phase == MailThreadPhase.CONTENT && it.space.canLink }
        }

        thread.onAction(MailThreadAction.Space(MailThreadSpaceAction.OpenPicker))

        val shown = withTimeout(SHOWN_WAIT_MILLIS) {
            thread.state.first { it.space.picker?.projectsPhase == ChoicesPhase.READY }
        }
        assertEquals(
            setOf("garden" to OWNED_SPACE, "hall" to EDITED_SPACE),
            shown.space.picker!!.projects.map { it.id to it.spaceId }.toSet(),
        )
        thread.close()
    }

    @Test fun `an app without the screens of the shared projects offers the personal ones and reads no space`() =
        runBlocking<Unit> {
            assertEquals(listOf("own" to null), offeredToACard(offersSpaces = false))

            val thread = sdk(offersSpaces = false).mail.threadViewModel("t1", showsHtml = false, followsChanges = false)
            val shown = withTimeout(SHOWN_WAIT_MILLIS) {
                thread.state.first { it.phase == MailThreadPhase.CONTENT }
            }

            assertFalse(shown.space.canLink)
            thread.close()
            assertTrue(
                server.asked.none { it.startsWith("/api/spaces") || it.startsWith("/api/shared-projects") },
                "${server.asked}",
            )
        }
}
