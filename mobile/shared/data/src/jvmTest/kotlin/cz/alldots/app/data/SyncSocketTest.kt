package cz.alldots.app.data

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.AppModule
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SyncTopic
import cz.alldots.app.domain.note.PageChanges
import io.ktor.client.engine.okhttp.OkHttp
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.server.routing.get
import io.ktor.server.websocket.DefaultWebSocketServerSession
import io.ktor.websocket.CloseReason
import io.ktor.websocket.Frame
import io.ktor.websocket.close
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

// Longer than a test waits for anything, so a read that is not given up on its own bound fails the test.
private const val STALL_MILLIS = 60_000L

private fun itemFrame(databaseId: String) =
    """{"type":"invalidate","scope":"item","databaseId":"$databaseId","itemId":"i1","op":"update",""" +
        """"updatedAt":"2026-11-20T10:00:00.000Z"}"""

private fun docFrame(itemId: String) =
    """{"type":"invalidate","scope":"doc","docId":"d-$itemId","itemId":"$itemId","databaseId":"db-notes",""" +
        """"lastEditedAt":"2026-11-23T10:00:00.000Z"}"""

private const val SCHEMA_WITH_TASKS = """{"databases":[{"databaseId":"db-events","key":"events"},""" +
    """{"databaseId":"db-tasks","key":"tasks"}]}"""
private val NO_ANSWER = ApiResponse.Failure(FailureKind.UNAVAILABLE, null)

private fun appModulesOf(books: Boolean) = listOf(
    AppModule(AppModuleKey.BOOKS, books),
    AppModule(AppModuleKey.MOVIES, enabled = true),
    AppModule(AppModuleKey.RECIPES, enabled = false),
)

private fun notificationFrame(kind: String) =
    """{"type":"notification","notification":{"id":"n1","userId":"u1","kind":"$kind"}}"""

internal class SyncSocketTest : SyncSocketHarness() {
    @Test fun `connects with the stored session and raises the topics its frames concern`() = runBlocking<Unit> {
        server.start()
        signIn()
        socket.start()
        socket.start()
        val session = connection()
        assertEquals("Bearer tok", withTimeout(WAIT_MILLIS) { server.authorizations.receive() })
        everyTopicRaised()

        repeat(3) { session.send(Frame.Text(itemFrame("db-events"))) }
        raised(SyncTopic.CALENDAR)
        session.send(Frame.Text("not a frame"))
        session.send(Frame.Text(itemFrame("db-notes")))
        session.send(Frame.Text(notificationFrame("approval_pending")))
        session.send(Frame.Text(itemFrame("db-mailboxes")))
        raised(SyncTopic.MAIL_ACCOUNTS)
        session.send(Frame.Text(notificationFrame("calendar_invitation")))
        raised(SyncTopic.INVITATIONS)

        assertEquals(0, pendingRaises(SyncTopic.CALENDAR))
        assertEquals(0, pendingRaises(SyncTopic.MAIL_ACCOUNTS))
        assertNull(withTimeoutOrNull(QUIET_MILLIS) { server.connections.receive() })
    }

    @Test fun `a connect and every frame make what the offline layer keeps read again`() = runBlocking<Unit> {
        val layer = OfflineLayer(OfflineStore(newTestDirectory()), scope)
        val api = AuthenticatedApi(ApiClient(), storage, offline = layer) { rejected += 1 }
        val offlineSocket = SyncSocket(api, changes, scope, { 50L }, 200L, layer)
        server.start()
        signIn()
        api.send(HttpMethod.Get, "/api/schema")
        api.send(HttpMethod.Get, "/api/schema")
        assertEquals(1, server.schemaReads.get())

        offlineSocket.start()
        val session = connection()
        everyTopicRaised()
        // The socket read the schema after it connected, which made the kept one stale: it was answered at once and
        // read again behind, and the new answer is kept.
        schemaReadsReach(2)
        api.send(HttpMethod.Get, "/api/schema")
        assertEquals(2, server.schemaReads.get())

        session.send(Frame.Text(itemFrame("db-events")))
        raised(SyncTopic.CALENDAR)
        api.send(HttpMethod.Get, "/api/schema")
        schemaReadsReach(3)
        offlineSocket.stop()
    }

    private suspend fun schemaReadsReach(count: Int) {
        withTimeout(WAIT_MILLIS) { while (server.schemaReads.get() < count) delay(10) }
        assertEquals(count, server.schemaReads.get())
    }

    private suspend fun AuthenticatedApi.schemaBody(): String =
        assertIs<ApiResponse.Success>(send(HttpMethod.Get, "/api/schema")).body

    @Test fun `a frame that an app module was switched removes the kept answers and raises every topic`() =
        runBlocking<Unit> {
            val layer = OfflineLayer(OfflineStore(newTestDirectory()), scope)
            val api = AuthenticatedApi(ApiClient(), storage, offline = layer) { rejected += 1 }
            val offlineSocket = SyncSocket(api, changes, scope, { 50L }, 200L, layer)
            server.start()
            signIn()
            offlineSocket.start()
            val session = connection()
            everyTopicRaised()
            assertEquals(SYNC_SCHEMA, api.schemaBody())
            schemaReadsReach(1)
            server.schema = SCHEMA_WITH_TASKS

            session.send(Frame.Text(APP_MODULES_FRAME))
            everyTopicRaised()

            assertEquals(SCHEMA_WITH_TASKS, api.schemaBody())
            schemaReadsReach(2)
            assertEquals(SCHEMA_WITH_TASKS, api.schemaBody())
            assertEquals(2, server.schemaReads.get())
            SyncTopic.entries.forEach { topic -> assertEquals(0, pendingRaises(topic), topic.name) }
            offlineSocket.stop()
        }

    @Test fun `a frame that an app module was switched makes the collection reads read the schema again`() =
        runBlocking<Unit> {
            val layer = OfflineLayer(OfflineStore(newTestDirectory()), scope)
            val api = AuthenticatedApi(ApiClient(), storage, offline = layer) { rejected += 1 }
            val reads = HttpCollectionReads(api)
            val offlineSocket = SyncSocket(api, changes, scope, { 50L }, 200L, layer)
            server.schema = SCHEMA_WITHOUT_BOOKS
            server.start()
            signIn()
            offlineSocket.start()
            val session = connection()
            everyTopicRaised()
            assertNull(assertIs<RepositoryResult.Content<CollectionSchema>>(reads.schema()).value.database("books"))
            server.schema = SCHEMA_WITH_BOOKS

            session.send(Frame.Text(APP_MODULES_FRAME))
            everyTopicRaised()

            val schema = assertIs<RepositoryResult.Content<CollectionSchema>>(reads.schema()).value
            assertEquals("Knihy", schema.database("books")?.name)
            offlineSocket.stop()
        }

    @Test fun `a frame of another kind leaves the schema the collection reads hold`() = runBlocking<Unit> {
        val layer = OfflineLayer(OfflineStore(newTestDirectory()), scope)
        val api = AuthenticatedApi(ApiClient(), storage, offline = layer) { rejected += 1 }
        val reads = HttpCollectionReads(api)
        val offlineSocket = SyncSocket(api, changes, scope, { 50L }, 200L, layer)
        server.schema = SCHEMA_WITHOUT_BOOKS
        server.start()
        signIn()
        offlineSocket.start()
        val session = connection()
        everyTopicRaised()
        reads.schema()
        server.schema = SCHEMA_WITH_BOOKS

        session.send(Frame.Text(itemFrame("db-events")))
        raised(SyncTopic.ITEMS)

        val schema = assertIs<RepositoryResult.Content<CollectionSchema>>(reads.schema()).value
        assertNull(schema.database("books"))
        offlineSocket.stop()
    }

    @Test fun `a frame that an app module was switched tells and raises nothing until the answers are removed`() =
        runBlocking<Unit> {
            val store = OfflineStore(newTestDirectory())
            val layer = OfflineLayer(store, scope)
            val api = AuthenticatedApi(ApiClient(), storage, offline = layer) { rejected += 1 }
            val offlineSocket = SyncSocket(api, changes, scope, { 50L }, 200L, layer)
            val told = Channel<Unit>(Channel.UNLIMITED)
            scope.launch(Dispatchers.Unconfined, start = CoroutineStart.UNDISPATCHED) {
                layer.changes.collect { told.send(Unit) }
            }
            server.start()
            signIn()
            offlineSocket.start()
            val session = connection()
            everyTopicRaised()
            assertEquals(SYNC_SCHEMA, api.schemaBody())
            // A request that got no answer makes the device offline: a frame then ends that and tells the windows.
            val stored = checkNotNull(storage.load())
            layer.read(stored, ApiRequest(HttpMethod.Get, "/api/overview")) { NO_ANSWER }
            val schemaKey = ApiRequest(HttpMethod.Get, "/api/schema").key()
            assertEquals(SYNC_SCHEMA, store.answers.answer(accountKey(stored), schemaKey)?.body)

            // The store is busy, as when another window of the process is writing to it: the clear has to wait.
            val busy = CountDownLatch(1)
            val free = CountDownLatch(1)
            scope.launch(Dispatchers.Default) {
                store.using(accountKey(stored), keeping = false) {
                    busy.countDown()
                    free.await()
                }
            }
            try {
                assertTrue(busy.await(WAIT_MILLIS, TimeUnit.MILLISECONDS))
                session.send(Frame.Text(APP_MODULES_FRAME))
                assertNull(withTimeoutOrNull(QUIET_MILLIS) { told.receive() }, "the windows were told")
                assertNull(withTimeoutOrNull(QUIET_MILLIS) { raised(SyncTopic.ITEMS) }, "a topic was raised")
                // Read without the lock, which the busy store holds: the count moves only inside the clear.
                assertEquals(0, store.answersCleared, "the answers were cleared while the store was busy")
            } finally {
                free.countDown()
            }

            withTimeout(WAIT_MILLIS) { told.receive() }
            everyTopicRaised()
            assertNull(store.answers.answer(accountKey(stored), schemaKey))
            // The switch the frame told of, and the one that applies the list read after it.
            assertEquals(2, api.appModuleSwitches())
            offlineSocket.stop()
        }

    @Test fun `a frame of another kind leaves the kept answers to be read again behind`() = runBlocking<Unit> {
        val layer = OfflineLayer(OfflineStore(newTestDirectory()), scope)
        val api = AuthenticatedApi(ApiClient(), storage, offline = layer) { rejected += 1 }
        val offlineSocket = SyncSocket(api, changes, scope, { 50L }, 200L, layer)
        server.start()
        signIn()
        offlineSocket.start()
        val session = connection()
        everyTopicRaised()
        assertEquals(SYNC_SCHEMA, api.schemaBody())
        server.schema = SCHEMA_WITH_TASKS

        session.send(Frame.Text(itemFrame("db-events")))
        raised(SyncTopic.CALENDAR)

        assertEquals(SYNC_SCHEMA, api.schemaBody())
        schemaReadsReach(2)
        offlineSocket.stop()
    }

    @Test fun `a connect after a switch that no frame told shows the app module as switched and drops what was kept`() =
        runBlocking<Unit> {
            val window = offlineWindow()
            val modules = HttpAppModulesRepository(window.api)
            server.start()
            signIn()
            window.socket.start()
            connection()
            everyTopicRaised()
            assertIs<ApiResponse.Success>(window.readBooks())
            assertEquals(RepositoryResult.Content(appModulesOf(books = true)), modules.load())

            // Books was switched off on another device while this window's socket was away; no frame tells it.
            whileTheSocketIsDown { server.switchBooks(false) }

            assertEquals(RepositoryResult.Content(appModulesOf(books = false)), modules.load())
            assertNull(window.keptBooksPage())
            assertEquals(404, assertIs<ApiResponse.Failure>(window.readBooks()).status)
            assertEquals(1, window.api.appModuleSwitches())
            window.socket.stop()
        }

    @OptIn(ExperimentalAtomicApi::class)
    @Test fun `the frame that echoes a switch this window made leaves the next launch to drop nothing`() =
        runBlocking<Unit> {
            val directory = newTestDirectory()
            val window = offlineWindow(directory = directory)
            server.start()
            signIn()
            window.socket.start()
            val session = connection()
            everyTopicRaised()
            val account = accountKey(checkNotNull(storage.load()))

            // The window's own switch is answered with the list, and the server sends the frame of it to every socket
            // of the tenant, this one included, so the window applies a switch again with no list in it.
            assertIs<ApiResponse.Success>(window.api.send(HttpMethod.Patch, "/api/app-modules", body = "{}"))
            session.send(Frame.Text(APP_MODULES_FRAME))
            everyTopicRaised()
            assertIs<ApiResponse.Success>(window.readBooks())
            assertNotNull(window.keptBooksPage())
            // The device keeps the list read after the frame, and not one that says every app module is on.
            val sameList = mapOf(AppModuleKey.BOOKS to true, AppModuleKey.MOVIES to true, AppModuleKey.RECIPES to false)
            assertEquals(sameList, window.store.appModules.list(account))
            window.socket.stop()

            // The app ends right after the frame, and starts again with the list the server holds unchanged.
            val relaunched = offlineWindow(directory = directory)
            relaunched.socket.start()
            withTimeout(WAIT_MILLIS) { while (relaunched.store.loadedAppModules.load() == null) delay(10L) }

            assertEquals(0, relaunched.api.appModuleSwitches())
            assertNotNull(relaunched.keptBooksPage())
            relaunched.socket.stop()
        }

    @Test fun `a connect that finds the app modules as they were leaves what is kept`() = runBlocking<Unit> {
        val window = offlineWindow()
        server.start()
        signIn()
        // Kept before the socket ever connected, as by an earlier run that kept no list: the first connect only loads it.
        assertIs<ApiResponse.Success>(window.readBooks())
        window.socket.start()
        connection()
        everyTopicRaised()
        assertEquals(0, window.api.appModuleSwitches())
        assertNotNull(window.keptBooksPage())

        whileTheSocketIsDown {}

        assertEquals(0, window.api.appModuleSwitches())
        assertNotNull(window.keptBooksPage())
        window.socket.stop()
    }

    @Test fun `a connect that cannot read the app modules keeps the loaded ones and the kept answers`() =
        runBlocking<Unit> {
            val window = offlineWindow()
            server.start()
            signIn()
            window.socket.start()
            connection()
            everyTopicRaised()
            assertIs<ApiResponse.Success>(window.readBooks())
            val failures = listOf(
                HttpStatusCode.InternalServerError to """{"error":"internal"}""",
                HttpStatusCode.NotFound to """{"error":"not_found"}""",
                HttpStatusCode.OK to "not json",
            )

            failures.forEachIndexed { index, reply ->
                whileTheSocketIsDown {
                    server.switchBooks(false)
                    server.appModulesReply = reply
                }
                assertEquals(0, window.api.appModuleSwitches(), "failure $index")
                assertNotNull(window.keptBooksPage(), "failure $index")
            }
            // The list that could not be read is read now, and is compared with the one loaded at the first connect.
            whileTheSocketIsDown { server.appModulesReply = null }

            assertEquals(1, window.api.appModuleSwitches())
            assertNull(window.keptBooksPage())
            assertEquals(0, rejected)
            window.socket.stop()
        }

    @Test fun `a window whose first read of the app modules failed only loads the list at its next connect`() =
        runBlocking<Unit> {
            val window = offlineWindow()
            server.appModulesReply = HttpStatusCode.InternalServerError to """{"error":"internal"}"""
            server.start()
            signIn()
            window.socket.start()
            connection()
            everyTopicRaised()
            assertIs<ApiResponse.Success>(window.readBooks())

            // Nothing says what the kept answers reflect, so the list read at the next connect is the baseline, as it
            // is at a first connect of a device that kept no list: the switch made while the socket was away is not
            // noticed.
            whileTheSocketIsDown {
                server.switchBooks(false)
                server.appModulesReply = null
            }
            assertEquals(0, window.api.appModuleSwitches())
            assertNotNull(window.keptBooksPage())

            // From then on it is: the next switch is compared with that baseline.
            whileTheSocketIsDown { server.switchBooks(true) }
            assertEquals(1, window.api.appModuleSwitches())
            assertNull(window.keptBooksPage())
            window.socket.stop()
        }

    /**
     * A window that starts after an earlier run of the app kept an answer of Books and a list with Books on, and whose
     * connect finds the read of the list failing: no list of the process is loaded and nothing is applied. Answers the
     * window and the server's end of its socket.
     */
    @OptIn(ExperimentalAtomicApi::class)
    private suspend fun windowWhoseFirstListFails(): Pair<OfflineWindow, DefaultWebSocketServerSession> {
        val directory = newTestDirectory()
        val earlier = offlineWindow(directory = directory)
        server.start()
        signIn()
        earlier.socket.start()
        connection()
        everyTopicRaised()
        assertIs<ApiResponse.Success>(earlier.readBooks())
        earlier.socket.stop()
        assertEquals(CloseReason.Codes.NORMAL.code, withTimeout(WAIT_MILLIS) { server.closes.receive() }?.code)
        server.appModulesReply = HttpStatusCode.InternalServerError to """{"error":"internal"}"""
        val window = offlineWindow(directory = directory)
        window.socket.start()
        val session = connection()
        everyTopicRaised()
        assertNull(window.store.loadedAppModules.load())
        assertEquals(0, window.api.appModuleSwitches())
        return window to session
    }

    @OptIn(ExperimentalAtomicApi::class)
    private suspend fun OfflineWindow.waitForTheList() =
        withTimeout(WAIT_MILLIS) { while (store.loadedAppModules.load() == null) delay(10L) }

    @OptIn(ExperimentalAtomicApi::class)
    @Test fun `a first read of the app modules that failed is read again while the socket stays up`() =
        runBlocking<Unit> {
            val (window, _) = windowWhoseFirstListFails()
            // The server goes on failing: the socket reads again, and nothing is loaded or dropped meanwhile.
            val reads = server.appModulesReads.get()
            withTimeout(WAIT_MILLIS) { while (server.appModulesReads.get() < reads + 3) delay(10L) }
            assertNull(window.store.loadedAppModules.load())
            assertNotNull(window.keptBooksPage())

            // Books was switched off while the app was closed; the read that succeeds is compared with the list kept.
            server.switchBooks(false)
            server.appModulesReply = null
            window.waitForTheList()
            everyTopicRaised()

            assertTrue(window.api.loadedAppModules.isLoaded())
            assertEquals(1, window.api.appModuleSwitches())
            assertNull(window.keptBooksPage())
            // No reconnect loaded it, and nothing is read once it is.
            assertNull(withTimeoutOrNull(QUIET_MILLIS) { server.connections.receive() })
            val loadedAt = server.appModulesReads.get()
            assertNull(withTimeoutOrNull(QUIET_MILLIS) { server.connections.receive() })
            assertEquals(loadedAt, server.appModulesReads.get())
            window.socket.stop()
        }

    @OptIn(ExperimentalAtomicApi::class)
    @Test fun `a first read of the app modules that failed and is then read unchanged opens the kept answers`() =
        runBlocking<Unit> {
            val (window, _) = windowWhoseFirstListFails()

            server.appModulesReply = null
            window.waitForTheList()
            // The windows read again, as they do after a frame: what was held back is answered now.
            everyTopicRaised()

            assertTrue(window.api.loadedAppModules.isLoaded())
            assertEquals(0, window.api.appModuleSwitches())
            assertNotNull(window.keptBooksPage())
            window.socket.stop()
        }

    @OptIn(ExperimentalAtomicApi::class)
    @Test fun `a read of the app modules that is read again ends with the socket`() = runBlocking<Unit> {
        val (window, session) = windowWhoseFirstListFails()
        val reads = server.appModulesReads.get()
        withTimeout(WAIT_MILLIS) { while (server.appModulesReads.get() < reads + 2) delay(10L) }

        // The server ends the socket: the socket connects again, which it does only when what it read again ended too.
        session.close(CloseReason(CloseReason.Codes.SERVICE_RESTART, "restart"))
        connection()
        everyTopicRaised()
        assertEquals(CloseReason.Codes.SERVICE_RESTART.code, withTimeout(WAIT_MILLIS) { server.closes.receive() }?.code)

        window.socket.stop()
        assertEquals(CloseReason.Codes.NORMAL.code, withTimeout(WAIT_MILLIS) { server.closes.receive() }?.code)
        delay(100L)
        val stopped = server.appModulesReads.get()
        assertNull(withTimeoutOrNull(QUIET_MILLIS) { server.connections.receive() })

        assertEquals(stopped, server.appModulesReads.get())
        assertNull(window.store.loadedAppModules.load())
    }

    @Test fun `a connect whose read of the app modules stalls is not held longer than the bound of the read`() =
        runBlocking<Unit> {
            val window = offlineWindow(readTimeoutMillis = 300L)
            server.appModulesStallMillis = STALL_MILLIS
            server.start()
            signIn()
            assertIs<ApiResponse.Success>(window.readBooks())
            window.socket.start()
            connection()

            // The topics are raised after the offline layer is told of the connect, which waits for the read.
            everyTopicRaised()

            assertEquals(0, window.api.appModuleSwitches())
            assertNotNull(window.keptBooksPage())
            window.socket.stop()
        }

    @Test fun `a window that comes back to the foreground reads the app modules again`() = runBlocking<Unit> {
        val window = offlineWindow()
        server.start()
        signIn()
        window.socket.start()
        connection()
        everyTopicRaised()
        assertIs<ApiResponse.Success>(window.readBooks())

        window.socket.stop()
        assertEquals(CloseReason.Codes.NORMAL.code, withTimeout(WAIT_MILLIS) { server.closes.receive() }?.code)
        server.switchBooks(false)
        window.socket.start()
        connection()
        everyTopicRaised()

        assertEquals(1, window.api.appModuleSwitches())
        assertNull(window.keptBooksPage())
        window.socket.stop()
    }

    @Test fun `a connect tells the windows only after the switch it found was applied`() = runBlocking<Unit> {
        val window = offlineWindow()
        val told = Channel<Unit>(Channel.UNLIMITED)
        scope.launch(Dispatchers.Unconfined, start = CoroutineStart.UNDISPATCHED) {
            window.layer.changes.collect { told.send(Unit) }
        }
        server.start()
        signIn()
        window.socket.start()
        val first = connection()
        everyTopicRaised()
        assertIs<ApiResponse.Success>(window.readBooks())
        val stored = checkNotNull(storage.load())
        // A request that got no answer makes the device offline: the next connect ends that and tells the windows.
        window.layer.read(stored, ApiRequest(HttpMethod.Get, "/api/overview")) { NO_ANSWER }
        server.switchBooks(false)
        while (told.tryReceive().isSuccess) Unit

        // The store is busy, as when another window of the process is writing to it: the switch has to wait.
        val busy = CountDownLatch(1)
        val free = CountDownLatch(1)
        scope.launch(Dispatchers.Default) {
            window.store.using(accountKey(stored), keeping = false) {
                busy.countDown()
                free.await()
            }
        }
        try {
            assertTrue(busy.await(WAIT_MILLIS, TimeUnit.MILLISECONDS))
            first.close(CloseReason(CloseReason.Codes.SERVICE_RESTART, "restart"))
            connection()
            assertNull(withTimeoutOrNull(QUIET_MILLIS) { told.receive() }, "the windows were told")
            assertNull(withTimeoutOrNull(QUIET_MILLIS) { raised(SyncTopic.ITEMS) }, "a topic was raised")
        } finally {
            free.countDown()
        }

        withTimeout(WAIT_MILLIS) { told.receive() }
        everyTopicRaised()
        assertNull(window.keptBooksPage())
        assertEquals(1, window.api.appModuleSwitches())
        window.socket.stop()
    }

    @Test fun `a frame that a page changed raises its item and the items topic`() = runBlocking<Unit> {
        val pages = PageChanges()
        val named = Channel<String>(Channel.UNLIMITED)
        scope.launch(Dispatchers.Unconfined, start = CoroutineStart.UNDISPATCHED) {
            pages.events.collect { named.send(it) }
        }
        val api = AuthenticatedApi(ApiClient(), storage) { rejected += 1 }
        val pageSocket = SyncSocket(api, changes, scope, { 50L }, 200L, pages = pages)
        server.start()
        signIn()
        pageSocket.start()
        val session = connection()
        everyTopicRaised()

        session.send(Frame.Text(docFrame("p1")))
        assertEquals("p1", withTimeout(WAIT_MILLIS) { named.receive() })
        raised(SyncTopic.ITEMS)
        session.send(Frame.Text(itemFrame("db-events")))
        raised(SyncTopic.CALENDAR)
        raised(SyncTopic.ITEMS)
        SyncTopic.entries.forEach { topic -> assertEquals(0, pendingRaises(topic), topic.name) }
        assertTrue(named.isEmpty)
        pageSocket.stop()
    }

    @Test fun `reconnects after the network returns and reads everything again`() = runBlocking<Unit> {
        server.start()
        signIn()
        socket.start()
        connection()
        everyTopicRaised()

        server.stop()
        assertNull(withTimeoutOrNull(QUIET_MILLIS) { server.connections.receive() })
        server.start()
        val again = connection()
        everyTopicRaised()
        again.send(Frame.Text(itemFrame("db-events")))
        raised(SyncTopic.CALENDAR)
        assertEquals(0, rejected)
    }

    @Test fun `a revoked session signs the window out and is not reconnected`() = runBlocking<Unit> {
        server.start()
        signIn()
        socket.start()
        connection().close(CloseReason(AuthenticatedApi.SESSION_REVOKED_CLOSE_CODE, "session revoked"))
        assertNull(withTimeoutOrNull(QUIET_MILLIS) { server.connections.receive() })
        assertEquals(1, rejected)
    }

    @Test fun `a handshake refused with 401 for the session signs the window out and is not retried`() =
        runBlocking<Unit> {
            server.handshakeStatus = HttpStatusCode.Unauthorized
            server.sessionStatus = HttpStatusCode.Unauthorized
            server.start()
            signIn()
            socket.start()
            withTimeout(WAIT_MILLIS) { server.refusedHandshakes.receive() }
            assertNull(withTimeoutOrNull(QUIET_MILLIS) { server.refusedHandshakes.receive() })
            assertEquals(1, rejected)
        }

    @Test fun `a refused handshake of a session the server still knows is retried`() = runBlocking<Unit> {
        server.handshakeStatus = HttpStatusCode.ServiceUnavailable
        server.start()
        signIn()
        socket.start()
        repeat(2) { withTimeout(WAIT_MILLIS) { server.refusedHandshakes.receive() } }
        assertEquals(0, rejected)
    }

    @Test fun `a socket that ended leaves nothing running in its client`() = runBlocking<Unit> {
        server.start()
        val engine = OkHttp.create()
        val client = ApiClient(engine)
        val clientJob = engine.coroutineContext[Job]!!
        val before = clientJob.activeDescendants()
        repeat(3) {
            val ended = scope.async { client.openSocket("http://127.0.0.1:${server.port}", "/api/sync", "tok") {} }
            connection()
            withTimeout(WAIT_MILLIS) { ended.await() }
        }
        assertEquals(before, withTimeout(WAIT_MILLIS) { settled { clientJob.activeDescendants() } })
        engine.close()
    }

    @Test fun `a socket the server closes for another reason is reconnected`() = runBlocking<Unit> {
        server.start()
        signIn()
        socket.start()
        connection().close(CloseReason(CloseReason.Codes.SERVICE_RESTART, "restart"))
        connection()
        assertEquals(0, rejected)
    }

    @Test fun `stop closes the socket normally and nothing reconnects until the next start`() = runBlocking<Unit> {
        server.start()
        signIn()
        socket.start()
        connection()
        socket.stop()
        assertEquals(CloseReason.Codes.NORMAL.code, withTimeout(WAIT_MILLIS) { server.closes.receive() }?.code)
        assertNull(withTimeoutOrNull(QUIET_MILLIS) { server.connections.receive() })
        socket.start()
        connection()
    }

    @Test fun `nobody signed in connects nothing until a start after signing in`() = runBlocking<Unit> {
        server.start()
        socket.start()
        assertNull(withTimeoutOrNull(QUIET_MILLIS) { server.connections.receive() })
        signIn()
        socket.start()
        connection()
        assertEquals(0, rejected)
    }
}

private fun Job.activeDescendants(): Int = children.filter { it.isActive }.sumOf { 1 + it.activeDescendants() }

/** [read] once it gives the same answer twice in a row, 50 ms apart. */
private suspend fun settled(read: () -> Int): Int {
    var last = read()
    while (true) {
        delay(50)
        val next = read()
        if (next == last) return next
        last = next
    }
}
