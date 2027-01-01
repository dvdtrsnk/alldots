package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.presentation.LoginAction
import cz.alldots.app.presentation.ScreenViewModel
import cz.alldots.app.presentation.SearchAction
import cz.alldots.app.presentation.SearchViewModel
import cz.alldots.app.presentation.SempBubbleAction
import cz.alldots.app.presentation.SempTarget
import cz.alldots.app.presentation.SempTargetKind
import cz.alldots.app.presentation.SempThreadAction
import cz.alldots.app.presentation.SempThreadStart
import cz.alldots.app.presentation.SempThreadViewModel
import cz.alldots.app.presentation.SessionAction
import cz.alldots.app.presentation.SessionPhase
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals

private const val WAIT_MILLIS = 5_000L

/** What a window remembers of Ann once Bob is signed in on the same device, in the same window or in another one. */
@OptIn(ExperimentalCoroutinesApi::class)
class NextSignInLiveSDKTest {
    private val closers = CopyOnWriteArrayList<suspend () -> Unit>()

    @BeforeTest fun installMain() = Dispatchers.setMain(Dispatchers.Default.limitedParallelism(1))

    @AfterTest fun tearDown() {
        runBlocking { withContext(Dispatchers.IO) { closers.forEach { it() } } }
        Dispatchers.resetMain()
    }

    private val server = TwoPeopleServer().also { server -> closers += { server.stop() } }
    private val storage = InMemorySessionStorage()

    private suspend fun until(what: () -> String, condition: () -> Boolean) {
        val met = withTimeoutOrNull(WAIT_MILLIS) {
            while (!condition()) delay(5)
            true
        }
        check(met == true) { "never: ${what()}" }
    }

    private suspend fun <T> onMain(block: () -> T): T = withContext(Dispatchers.Main) { block() }

    private fun <VM : ScreenViewModel<*, *, *>> VM.closedLater(): VM = also { closers += { it.closeAndJoin() } }

    /** A window of the device: an SDK of its own over the one stored session. */
    private inner class Window {
        val sdk = HomeSDK(sessionStorage = storage, previewServerUrl = { server.url })
        val session = sdk.sessionViewModel().closedLater()

        suspend fun restore() = until({ "restored ${session.state.value}" }) {
            session.state.value.phase != SessionPhase.RESTORING
        }

        suspend fun signIn(person: String) {
            restore()
            val login = sdk.loginViewModel().closedLater()
            login.onAction(LoginAction.SignIn("$person@example.com", "secret"))
            until({ "$person signed in: ${login.state.value}, ${session.state.value}" }) {
                session.state.value.phase == SessionPhase.SIGNED_IN
            }
        }

        suspend fun signOut() {
            session.onAction(SessionAction.SignOut)
            signedOut()
        }

        suspend fun signedOut() = until({ "signed out" }) { session.state.value.phase == SessionPhase.SIGNED_OUT }

        suspend fun search(): SearchViewModel = onMain { sdk.searchViewModel().closedLater() }

        suspend fun chat(): SempThreadViewModel =
            onMain { sdk.semp.threadViewModel(SempThreadStart.NEW, null, null, null, null).closedLater() }

        suspend fun remember(query: String) {
            val search = search()
            onMain { search.onAction(SearchAction.Submit(query)) }
        }

        suspend fun stage(title: String, id: String) {
            val bubble = onMain { sdk.semp.bubbleViewModel().closedLater() }
            val target = SempTarget(SempTargetKind.TASK, title, null, id, "db-tasks", null, null)
            onMain { bubble.onAction(SempBubbleAction.Drop(target)) }
        }

        suspend fun recents(): List<String> = search().state.value.recents

        /** A chat opened now, once it shows that [titles] are staged. */
        suspend fun chatWith(titles: List<String>): SempThreadViewModel = chat().also { chat ->
            until({ "$titles staged: ${chat.state.value}" }) { chat.staged() == titles }
        }
    }

    private fun SempThreadViewModel.staged() = state.value.attachments.map { it.title }

    private suspend fun Window.worksAsAnn() {
        remember("faktura")
        stage("Ann's task", FIRST_TASK)
        assertEquals(listOf("faktura"), recents())
        chatWith(listOf("Ann's task"))
    }

    /** Bob has nothing of Ann in [window], and what he sends and keeps there is his own. */
    private suspend fun isBobs(window: Window, name: String) {
        val recents = window.recents()
        val chat = window.chat()
        window.stage("Bob's task", SECOND_TASK)
        until({ "$name: staged ${chat.state.value}" }) { "Bob's task" in chat.staged() }
        assertEquals(emptyList<String>() to listOf("Bob's task"), recents to chat.staged(), name)
        onMain { chat.onAction(SempThreadAction.Send("Hello")) }
        until({ "$name: sent ${server.went.takeLast(5)}" }) { server.messages.isNotEmpty() }

        val (sender, body) = server.messages.single()
        assertEquals("bob", sender, name)
        assertEquals(listOf(SECOND_TASK), ID.findAll(body).map { it.value }.toList(), name)
        window.remember("nájem")
        assertEquals(listOf("nájem"), window.recents(), name)
    }

    @Test fun `the next person in a window has no recent search and nothing staged of the one before`() = runBlocking {
        val window = Window()
        window.signIn("ann")
        window.worksAsAnn()
        val search = window.search()
        val chat = window.chatWith(listOf("Ann's task"))

        window.signOut()
        until({ "open search ${search.state.value}" }) { search.state.value.recents.isEmpty() }
        until({ "open chat ${chat.state.value}" }) { chat.state.value.attachments.isEmpty() }
        window.signIn("bob")

        isBobs(window, "signed out")
    }

    @Test fun `a session the server ended leaves nothing for the next person either`() = runBlocking {
        val window = Window()
        window.signIn("ann")
        window.worksAsAnn()

        server.refused = "ann"
        window.search().let { search -> onMain { search.onAction(SearchAction.QueryChanged("x")) } }
        window.signedOut()
        window.signIn("bob")

        isBobs(window, "refused")
    }

    @Test fun `a window that did not learn of the sign-out keeps nothing for the next person`() = runBlocking {
        val first = Window()
        first.signIn("ann")
        first.worksAsAnn()
        val second = Window()
        second.restore()

        second.signOut()
        second.signIn("bob")
        assertEquals(SessionPhase.SIGNED_IN, first.session.state.value.phase)

        isBobs(first, "another window")
    }

    @Test fun `what a window remembers stays while the session stays`() = runBlocking<Unit> {
        val window = Window()
        window.signIn("ann")
        window.worksAsAnn()
        // Another window opens on the session, and the server confirms it to both, with what changed of the person.
        server.role = "owner"
        Window().restore()
        window.session.onAction(SessionAction.Retry)
        until({ "confirmed ${window.session.state.value}" }) { window.session.state.value.role == "owner" }
        window.remember("nájem")

        assertEquals(listOf("nájem", "faktura"), window.recents())
        window.chatWith(listOf("Ann's task"))
    }

    private companion object {
        val ID = Regex("[0-9a-f]{8}-[0-9a-f-]{27}")
    }
}
