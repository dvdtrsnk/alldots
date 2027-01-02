package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.PageBlockType
import cz.alldots.app.domain.note.NoteDocument
import cz.alldots.app.presentation.NoteEditorAction
import cz.alldots.app.presentation.NoteEditorBlock
import cz.alldots.app.presentation.NoteEditorBlockType
import cz.alldots.app.presentation.NoteEditorPhase
import cz.alldots.app.presentation.NoteEditorRun
import cz.alldots.app.presentation.NoteEditorSource
import cz.alldots.app.presentation.NoteEditorViewModel
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.install
import io.ktor.server.cio.CIO
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.request.receiveText
import io.ktor.server.response.header
import io.ktor.server.response.respondText
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
import io.ktor.server.websocket.DefaultWebSocketServerSession
import io.ktor.server.websocket.WebSockets
import io.ktor.server.websocket.webSocket
import io.ktor.websocket.Frame
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.file.Files
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private const val FIRST = "cccccccc-3333-4333-8333-cccccccccccc"
private const val SECOND = "dddddddd-4444-4444-8444-dddddddddddd"
private const val PAGE = "10000000-0000-4000-8000-000000000004"
private const val PROJECT = "10000000-0000-4000-8000-000000000005"
private const val KEY_MILLIS = 30L
private const val WAIT_MILLIS = 20_000L
private const val NONE_LOST = "no answer was lost"

/** How many rows type at a time: with many more the server turns connections away. */
private const val ROWS_AT_A_TIME = 12
private const val WAITING_CONNECTIONS = 200
private val SPACE_PATH = Regex("^/api/spaces/([0-9a-f-]{36})(/api/.*)$")

/** The server's frame that the page changed in [space]. */
private fun pageFrame(space: String?): String {
    val of = space?.let { "\"spaceId\":\"$it\"," }.orEmpty()
    return "{$of\"type\":\"invalidate\",\"scope\":\"doc\",\"docId\":\"d1\",\"itemId\":\"$PAGE\"," +
        "\"databaseId\":\"db-notes\",\"lastEditedAt\":\"2026-12-30T10:00:00.000Z\"}"
}

/** A request as the server got it: the tenant asked, the method and the path without the tenant. */
private data class Asked(val tenant: String?, val method: String, val path: String)

/** A save as the server got it: the version it names and its text. */
private data class Save(val version: String?, val text: String)

/** What the server holds for one person: a page of a project that is in one tenant at a time. */
private class Account(private val move: Move, @Volatile var page: String) {
    @Volatile var tenant = move.from
    val sockets = Channel<DefaultWebSocketServerSession>(Channel.UNLIMITED)

    /** The first space is listed as long as it has its project; a page that starts to be shared goes into it. */
    val shared: List<String> get() = if (move == Move.ENDS && tenant == null) listOf() else listOf(FIRST)
    @Volatile var version = 1
    val asked = CopyOnWriteArrayList<Asked>()

    /** The next save waits for this before the server takes it. */
    @Volatile var heldSave: CompletableDeferred<Unit>? = null

    @Volatile var arrived = 0

    /** The next save is taken, and its connection ends without an answer. */
    @Volatile var losesNextSave = false

    /** The save whose answer was lost: a repetition of it by the HTTP client gets no answer either. */
    @Volatile var lost: Save? = null

    /** Whether the connection ends with that save. */
    @Volatile var endsWithASave = false

    /** Every request ends without an answer, as without a connection. */
    @Volatile var isDown = false
    val answered = CopyOnWriteArrayList<Save>()
    val connections: MutableSet<Int> = ConcurrentHashMap.newKeySet()

    fun holds(text: String) {
        page = text
        version += 1
    }
}

/**
 * Passes what the app and the server on [port] send each other, so that a connection can end without an answer. A
 * connection is known by the port the server sees it come from.
 */
private class Relay(private val port: Int) {
    private val loopback = InetAddress.getLoopbackAddress()
    private val listener = ServerSocket(0, WAITING_CONNECTIONS, loopback)
    private val connections = ConcurrentHashMap<Int, List<Socket>>()
    val url = "http://127.0.0.1:${listener.localPort}"

    init {
        thread(isDaemon = true) { untilClosed { while (true) connect(listener.accept()) } }
    }

    private fun connect(app: Socket) {
        val server = Socket(loopback, port)
        listOf(app, server).forEach { it.tcpNoDelay = true }
        connections[server.localPort] = listOf(app, server)
        pass(app, server)
        pass(server, app)
    }

    private fun pass(from: Socket, to: Socket) = thread(isDaemon = true) {
        untilClosed { from.getInputStream().copyTo(to.getOutputStream()) }
        cut(if (from.localPort == listener.localPort) to.localPort else from.localPort)
    }

    /** Ends the connection the server sees come from [port], the side of the app first. */
    fun cut(port: Int) {
        connections.remove(port)?.forEach { it.close() }
    }

    fun stop() {
        listener.close()
        connections.keys.forEach(::cut)
    }

    private fun untilClosed(work: () -> Unit) = try {
        work()
    } catch (_: IOException) {
        // One of the sides closed the connection, which is how each of them ends.
    }
}

/**
 * A server whose page is moved on command: a read at an address the page is not at is answered `410`, a save follows
 * the page and says so in the header. Every session token has a world of its own.
 */
private class PageServer {
    val accounts = ConcurrentHashMap<String, Account>()
    private val port = ServerSocket(0).use { it.localPort }
    private val relay = Relay(port)
    val url = relay.url
    private val server = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        install(WebSockets)
        routing {
            webSocket("/api/sync") {
                call.account()?.sockets?.send(this)
                for (ignored in incoming) Unit
            }
            route("{...}") { handle { call.answer() } }
        }
    }.start(wait = false)

    fun stop() {
        relay.stop()
        server.stop(gracePeriodMillis = 0, timeoutMillis = 500)
    }

    /** Ends every connection of [account]. */
    fun disconnect(account: Account) = account.connections.forEach(relay::cut)

    private fun ApplicationCall.account() =
        accounts[request.headers[HttpHeaders.Authorization]?.removePrefix("Bearer ")]

    private suspend fun ApplicationCall.answer() {
        val account = account() ?: return json("{}", HttpStatusCode.Unauthorized)
        val method = request.httpMethod
        val body = if (method == HttpMethod.Get) "" else receiveText()
        account.connections += request.local.remotePort
        if (account.isDown) return relay.cut(request.local.remotePort)
        val match = SPACE_PATH.matchEntire(request.path())
        val asked = match?.groupValues?.get(1)
        val path = match?.groupValues?.get(2) ?: request.path()
        account.asked += Asked(asked, method.value, path)
        when {
            path == "/api/spaces" -> json(spaces(account))
            path == "/api/schema" -> json(
                """{"tenant":{"timezone":"UTC","today":"2026-12-10"},"databases":[""" +
                    """{"databaseId":"db-${asked ?: "own"}","key":"pages","name":"pages","properties":[]}]}""",
            )
            method == HttpMethod.Put && path == "/api/items/$PAGE/page.md" -> save(account, asked, body)
            method == HttpMethod.Get && path.startsWith("/api/items/") -> read(account, asked, path)
            else -> json("""{"error":{"code":"not_found"}}""", HttpStatusCode.NotFound)
        }
    }

    /** The second space holds another project all the time, so only the sharing of the page's project ends. */
    private fun spaces(account: Account): String {
        fun space(id: String, project: String) =
            """{"id":"$id","role":"editor","timezone":"UTC","name":"S","locale":"en",""" +
                """"project":{"id":"$project","name":"S"}}"""
        val shared = account.shared.map { space(it, PROJECT) }
        return """{"spaces":[${(shared + space(SECOND, SECOND)).joinToString(",")}]}"""
    }

    private suspend fun ApplicationCall.read(account: Account, asked: String?, path: String) {
        val item = path.removePrefix("/api/items/").substringBefore('/')
        val tenant = account.tenant
        when {
            asked != tenant -> json(
                """{"error":{"code":"item_moved","details":{"itemId":"$item",""" +
                    """"spaceId":${tenant?.let { "\"$it\"" }}}}}""",
                HttpStatusCode.Gone,
            )
            path.endsWith("/page.md") -> {
                response.header(HttpHeaders.ETag, "\"${account.version}\"")
                respondText(account.page, ContentType.Text.Plain)
            }
            path.endsWith("/page") -> json("""{"title":"Notes","blocks":[]}""")
            else -> json(
                """{"id":"$item","databaseId":"db-${tenant ?: "own"}","version":"1","properties":{},""" +
                    """"relations":{},"links":{}}""",
            )
        }
    }

    private suspend fun ApplicationCall.save(account: Account, asked: String?, body: String) {
        account.arrived += 1
        account.heldSave?.also { account.heldSave = null }?.await()
        val save = Save(request.headers[HttpHeaders.IfMatch], body)
        // A request that was let in before the connection ended waits here too.
        val isCut = save == account.lost || account.isDown
        val isStale = save.version != "\"${account.version}\""
        if (!isCut && !isStale) account.holds(body)
        if (!isCut && !isStale && account.losesNextSave) {
            account.losesNextSave = false
            account.lost = save
            account.isDown = account.endsWithASave
        }
        if (isCut || save == account.lost) return relay.cut(request.local.remotePort)
        account.answered += save
        if (asked != account.tenant) response.header("X-Alldots-Space", account.tenant ?: "personal")
        response.header(HttpHeaders.ETag, "\"${account.version}\"")
        when {
            isStale -> json("""{"error":{"code":"version_conflict"}}""", HttpStatusCode.Conflict)
            else -> json("{}")
        }
    }

    private suspend fun ApplicationCall.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respondText(body, ContentType.Application.Json, status)
}

/** Where the page goes while it is typed in. */
private enum class Move(val from: String?, val to: String?) {
    STARTS(null, FIRST),
    ENDS(FIRST, null),
    BETWEEN(FIRST, SECOND),
}

private enum class Caret { LAST_END, MIDDLE, NEW_PARAGRAPH }

/** What is typed, in three parts: the first is saved before the move, the others go on over it. */
private enum class Typed(val parts: List<String>, val isCheckbox: Boolean = false) {
    ENDS_WITH_SPACE(listOf("000 ", "001 00", "2 ")),
    WITHOUT_SPACE(listOf(" 000 0", "01 00", "2 003")),
    NOT_ASCII(listOf("žluť ", "🌱 \uD83D\uDE80", " kůň")),
    CHECKBOX(listOf("milk", " and", " eggs"), isCheckbox = true),
}

/** When the last save before or over the move goes out. */
private enum class Saved { BEFORE, DURING, AFTER }

/** What happens to the second save: the server takes it in each case. */
private enum class Loss {
    NONE,

    /** Its answer is lost, and the connection is good after it. */
    ITS_ANSWER,

    /** Its answer is lost, and there is no connection from then on until everything was typed. */
    THE_CONNECTION,
}

private data class TypedRow(
    val move: Move,
    val caret: Caret,
    val typed: Typed,
    val saved: Saved,
    val loss: Loss = Loss.NONE,
    val stays: Boolean = false,
) {
    /** Where the page is once everything was typed. */
    val to = if (stays) move.from else move.to

    /** The paragraph typed in repeats its words, and the older copy ends earlier in it. */
    val repeats = typed == Typed.ENDS_WITH_SPACE || saved == Saved.DURING
    val paragraph = if (repeats) "Owner 000 001 000 001 000 001 " else "Owner of it "
    private val mark = if (typed.isCheckbox) "- [ ] " else ""

    private fun page(text: String) = when (caret) {
        Caret.LAST_END -> "Garden\n\nBuy compost\n\n$mark${text.trimEnd()}&#x20;\n"
        else -> "Garden\n\n$mark${text.trimEnd()}&#x20;\n\nBuy compost\n"
    }

    val before = page(paragraph)
    val older = if (repeats) page("Owner 000 001 ") else "Garden\n"
}

/** A block as a person sees it. */
private data class Seen(val text: String, val isCheckbox: Boolean, val done: Boolean)

/** Typing in a note over a move of its page, in real time against a real server on the loopback interface. */
@OptIn(ExperimentalCoroutinesApi::class)
class TypingThroughAMoveTest {
    private val directory = Files.createTempDirectory("typing-through-a-move").toFile()
    private val server = PageServer()

    @BeforeTest fun installMain() = Dispatchers.setMain(Dispatchers.Default.limitedParallelism(1))

    @AfterTest fun tearDown() {
        Dispatchers.resetMain()
        server.stop()
        directory.deleteRecursively()
    }

    private fun window(token: String, kept: File) = HomeSDK(
        sessionStorage = InMemorySessionStorage().apply { save(StoredSession(server.url, token)) },
        dataDirectory = kept.path,
    )

    private suspend fun HomeSDK.open(space: String?): NoteEditorViewModel = withContext(Dispatchers.Main) {
        (space?.let(::space)?.noteEditor ?: noteEditor).noteEditorViewModel(NoteEditorSource.Page(PAGE, false))
    }.also { editor ->
        until({ "opened in $space: ${editor.state.value}" }) {
            editor.state.value.phase == NoteEditorPhase.CONTENT && !editor.state.value.readOnly
        }
    }

    /** Whether [condition] holds before [millis] pass. */
    private suspend fun within(millis: Long, condition: () -> Boolean): Boolean = withTimeoutOrNull(millis) {
        while (!condition()) delay(10)
        true
    } == true

    private suspend fun until(what: () -> String, condition: () -> Boolean) {
        check(within(WAIT_MILLIS, condition)) { "never: ${what()}" }
    }

    /** One person's keys: each goes into the paragraph as the editor shows it, as the screens send them. */
    private class Keys(private val editor: NoteEditorViewModel, private val row: TypedRow) {
        private var block = ""
        private var caret = 0

        suspend fun act(action: NoteEditorAction) = withContext(Dispatchers.Main) { editor.onAction(action) }

        private fun blocks(): List<NoteEditorBlock> = editor.state.value.blocks

        suspend fun place() = withContext(Dispatchers.Main) {
            val paragraph = blocks().single { it.text().startsWith("Owner") }
            block = paragraph.id
            caret = if (row.caret == Caret.MIDDLE) "Owner ".length else paragraph.text().length
            if (row.caret == Caret.NEW_PARAGRAPH) {
                editor.onAction(NoteEditorAction.Enter(block, caret))
                block = blocks()[blocks().indexOfFirst { it.id == block } + 1].id
                caret = 0
            }
        }

        suspend fun type(text: String) {
            var from = 0
            while (from < text.length) {
                val length = if (text[from].isHighSurrogate()) 2 else 1
                press(text.substring(from, from + length))
                from += length
                delay(KEY_MILLIS)
            }
        }

        private suspend fun press(key: String) = withContext(Dispatchers.Main) {
            val text = blocks().first { it.id == block }.text()
            val next = text.replaceRange(caret, caret, key)
            editor.onAction(NoteEditorAction.SetRuns(block, listOf(NoteEditorRun(next))))
            caret += key.length
        }

        suspend fun toggleDone() = act(NoteEditorAction.ToggleDone(block))
    }

    private fun TypedRow.expected(): List<Seen> {
        val text = typed.parts.joinToString("")
        val garden = Seen("Garden", isCheckbox = false, done = false)
        val compost = Seen("Buy compost", isCheckbox = false, done = false)
        val done = typed.isCheckbox
        val paragraph = Seen(paragraph, typed.isCheckbox, done)
        return when (caret) {
            Caret.LAST_END -> listOf(garden, compost, paragraph.copy(text = paragraph.text + text))
            Caret.MIDDLE -> listOf(garden, paragraph.copy(text = paragraph.text.replaceRange(6, 6, text)), compost)
            Caret.NEW_PARAGRAPH ->
                listOf(garden, paragraph.copy(done = false), Seen(text, typed.isCheckbox, done), compost)
        }
    }

    private fun NoteEditorViewModel.seen() =
        state.value.blocks.map { Seen(it.text(), it.type == NoteEditorBlockType.TODO, it.done) }

    private fun Account.seen(): List<Seen> {
        var last = 0
        return NoteDocument.parse(page) { "server-${++last}" }.blocks
            .map { Seen(it.plainText, it.type == PageBlockType.TODO, it.done) }
    }

    /** The editor of a page that the device also holds an older copy of, where the page goes. */
    private suspend fun HomeSDK.openOverOlder(account: Account, row: TypedRow): NoteEditorViewModel {
        account.tenant = row.move.to
        open(row.move.to).closed()
        account.tenant = row.move.from
        account.holds(row.before)
        return open(row.move.from)
    }

    /** One row under way: its keys, what the server holds and the editor typed in. */
    private inner class Typing(val row: TypedRow, val account: Account, val editor: NoteEditorViewModel) {
        private val keys = Keys(editor, row)

        private suspend fun flush() {
            keys.act(NoteEditorAction.Flush)
            until({ "saved ${editor.state.value}" }) { !editor.state.value.saving }
        }

        private suspend fun saved() {
            flush()
            // The server tells of every save, and the page is read again.
            keys.act(NoteEditorAction.Refresh)
        }

        /** Types the three parts over the move, and answers what is wrong with the save whose answer was to be lost. */
        suspend fun all(): String? {
            val (first, second, third) = row.typed.parts
            keys.place()
            keys.type(first)
            saved()
            second(second)
            if (row.typed.isCheckbox) keys.toggleDone()
            flush()
            val wrong = lostAnswer()
            keys.act(NoteEditorAction.Refresh)
            keys.type(third)
            saved()
            // A page that moves right before its save waits, and its text goes out, without an answer, with the next one.
            return if (wrong == NONE_LOST) lostAnswer() else wrong
        }

        /** The second save goes out after this, or was held back in it. */
        private suspend fun second(text: String) = when (row.saved) {
            Saved.BEFORE -> {
                account.losesNextSave = row.loss != Loss.NONE
                account.tenant = row.to
                keys.type(text)
            }
            Saved.DURING -> {
                keys.type(text.dropLast(2))
                val held = CompletableDeferred<Unit>()
                account.losesNextSave = row.loss != Loss.NONE
                account.heldSave = held
                val sent = account.arrived
                keys.act(NoteEditorAction.Flush)
                until({ "sent" }) { account.arrived > sent }
                keys.type(text.takeLast(2))
                account.tenant = row.to
                held.complete(Unit)
            }
            Saved.AFTER -> {
                account.losesNextSave = row.loss != Loss.NONE
                keys.type(text)
                account.tenant = row.to
            }
        }

        /** The app is done with the save by now, so what it sends from here on is no repetition of it. */
        private fun lostAnswer(): String? {
            val lost = account.lost
            account.lost = null
            return when {
                row.loss == Loss.NONE -> null
                lost == null -> NONE_LOST
                lost in account.answered -> "the lost save was answered"
                else -> null
            }
        }
    }

    /** Types over the move of [row] and answers what is wrong afterwards, or `null`. */
    private suspend fun typedThrough(row: TypedRow): String? {
        val token = row.toString()
        val account = Account(row.move, row.older).also { server.accounts[token] = it }
        account.endsWithASave = row.loss == Loss.THE_CONNECTION
        val sdk = window(token, File(directory, token.hashCode().toUInt().toString()))
        val typing = Typing(row, account, sdk.openOverOlder(account, row))
        val editor = typing.editor
        val unlost = typing.all()
        val expected = row.expected()
        if (row.loss == Loss.THE_CONNECTION) {
            account.isDown = false
            // The connection is back once the socket is, which writes what waits.
            withContext(Dispatchers.Main) { sdk.sync.start() }
            within(WAIT_MILLIS / 2) { account.seen() == expected && editor.seen() == expected }
            sdk.sync.stopAndJoin()
        }

        val settled = within(1_500) { account.seen() == expected }
        val shown = editor.seen()
        editor.closed()
        val opened = sdk.open(row.to)
        val reopened = opened.seen()
        opened.closed()
        server.disconnect(account)
        return listOfNotNull(
            unlost,
            "server ${account.seen()}".takeUnless { settled && account.seen() == expected },
            "editor $shown".takeUnless { shown == expected },
            "new editor $reopened".takeUnless { reopened == expected },
        ).takeIf { it.isNotEmpty() }?.joinToString("; ")
    }

    private val rows = Move.entries.flatMap { move ->
        Caret.entries.flatMap { caret ->
            Typed.entries.flatMap { typed -> Saved.entries.map { saved -> TypedRow(move, caret, typed, saved) } }
        }
    }

    private fun assertExact(rows: List<TypedRow>, count: Int) = runBlocking {
        assertEquals(count, rows.size)
        val typists = Semaphore(ROWS_AT_A_TIME)
        val wrong = coroutineScope {
            rows.map { row ->
                async(Dispatchers.Default) {
                    val failure = typists.withPermit {
                        runCatching { typedThrough(row) }
                            .onFailure { ensureActive() }
                            .fold({ it }, { "$it" })
                    }
                    failure?.let { "$row: $it; asked ${server.accounts[row.toString()]?.asked?.takeLast(12)}" }
                }
            }.awaitAll().filterNotNull()
        }
        assertTrue(wrong.isEmpty(), "${wrong.size} of ${rows.size} rows:\n${wrong.joinToString("\n")}")
    }

    @Test fun `every character typed over a move is on the page once and in its place`() = assertExact(rows, 108)

    @Test fun `every character is there once when an answer and then the connection is lost over a move`() =
        assertExact(rows.map { it.copy(loss = Loss.THE_CONNECTION) }, 108)

    @Test fun `every character is there once when an answer and then the connection is lost without a move`() =
        assertExact(
            rows.filter { it.move == Move.ENDS }.map { it.copy(loss = Loss.THE_CONNECTION, stays = true) },
            36,
        )

    @Test fun `every character typed during a save whose answer is lost is there once`() =
        assertExact(rows.filter { it.saved == Saved.DURING }.map { it.copy(loss = Loss.ITS_ANSWER) }, 36)

    @Test fun `an editor opened before the move reads at the new address and tells the move once`() = runBlocking {
        for (move in Move.entries) followsTheMove(move)
    }

    /**
     * Runs [cause] and waits until the reads it makes an editor do have reached the server where the page is now:
     * whatever one of them asks the old address or tells of the move comes before that. The text is read [withText]
     * only, as the device answers it itself while nothing says that it changed.
     */
    private suspend fun Account.readAgain(move: Move, withText: Boolean, cause: suspend () -> Unit) {
        val item = "/api/items/$PAGE"
        // Only an editor of a space checks for a shared record, which reads the item.
        val paths = listOfNotNull("$item/page", item.takeIf { move.from != null }, "$item/page.md".takeIf { withText })
        fun arrived() = paths.map { path -> asked.count { it == Asked(move.to, "GET", path) } }
        val before = arrived()
        cause()
        until({ "$move read again: ${asked.takeLast(12)}" }) { arrived().zip(before).all { (now, then) -> now > then } }
    }

    /**
     * Waits until the device is done with reading ahead of the first space. It reads the spaces one after another in
     * the order of their ids, and only the read ahead asks the second one for the item of its project.
     */
    private suspend fun Account.readAheadOfFirst() =
        until({ "read ahead: $asked" }) { Asked(SECOND, "GET", "/api/items/$SECOND") in asked }

    private suspend fun followsTheMove(move: Move) = coroutineScope {
        val account = Account(move, "Garden\n").also { server.accounts["follows $move"] = it }
        val sdk = window("follows $move", File(directory, "follows-$move"))
        val told = CopyOnWriteArrayList<MovedItemEvent>()
        val following = launch(Dispatchers.Unconfined, CoroutineStart.UNDISPATCHED) {
            sdk.sync.movedItems.collect { if (it.itemId == PAGE) told += it }
        }
        val editor = sdk.open(move.from)
        val event = MovedItemEvent(PAGE, move.from, move.to, everything = false)

        account.tenant = move.to
        account.readAgain(move, withText = true) { editor.act(NoteEditorAction.Refresh) }
        fun gone(path: String = PAGE) =
            account.asked.count { it.tenant == move.from && it.method == "GET" && path in it.path }
        until({ "told of $move" }) { told.isNotEmpty() }
        // What the device reads ahead of the listed spaces asks the old address for the schema too.
        if (move.from != null) account.readAheadOfFirst()
        val reads = gone()
        val schemas = gone("/api/schema")
        repeat(3) { number ->
            // The save itself makes the editor read again, so that is waited for from before it.
            account.readAgain(move, withText = false) {
                val block = editor.state.value.blocks.first()
                editor.act(NoteEditorAction.SetRuns(block.id, listOf(NoteEditorRun("${block.text()} $number"))))
                editor.act(NoteEditorAction.Flush)
                until({ "saved $number" }) { !editor.state.value.saving && "$number" in account.page }
                editor.act(NoteEditorAction.Refresh)
            }
        }
        assertEquals(reads, gone(), "$move: ${account.asked}")
        // Other parts of the app go on reading the person's own schema. The read ahead asks a space for it too, and is
        // over by then.
        if (move.from != null) assertEquals(schemas, gone("/api/schema"), "$move: ${account.asked}")
        // The end of a sharing may be learned from the list of the spaces too, which tells it of the whole space.
        val first = told.toList()
        assertEquals(setOf(event), first.map { it.copy(everything = false) }.toSet(), "$move")
        assertEquals(first.distinct(), first, "$move")

        // Only now: a connect asks about what the device keeps of a space, which tells of a move by itself.
        withContext(Dispatchers.Main) { sdk.sync.start() }
        val socket = withTimeout(WAIT_MILLIS) { account.sockets.receive() }
        account.holds(account.page + "\nTheirs\n")
        socket.send(Frame.Text(pageFrame(move.to)))
        editor.act(NoteEditorAction.Refresh)
        until({ "$move shows the change of another device: ${editor.seen()}" }) {
            editor.seen().last().text == "Theirs"
        }
        assertEquals(null, editor.state.value.problem)
        val before = told.toList()

        // Its reads would be taken for those of the editor opened later.
        editor.closed()
        val later = sdk.open(move.from)
        repeat(3) { number ->
            account.readAgain(move, withText = true) {
                account.holds(account.page + "\nLater $number\n")
                socket.send(Frame.Text(pageFrame(move.to)))
            }
            until({ "$move shows $number: ${later.seen()}" }) { later.seen().last().text == "Later $number" }
        }
        assertEquals(listOf("Garden 0 1 2", "Theirs", "Later 0", "Later 1", "Later 2"), later.seen().map { it.text })
        assertEquals(before + event, told.toList(), "$move: an editor opened later")
        assertEquals(reads, gone(), "$move: an editor opened later")
        following.cancel()
        later.closed()
        sdk.sync.stopAndJoin()
    }

    private suspend fun NoteEditorViewModel.act(action: NoteEditorAction) =
        withContext(Dispatchers.Main) { onAction(action) }
}

private fun NoteEditorBlock.text() = runs.joinToString("") { it.text }

/** Closes the editor off the threads the main dispatcher runs on, as the wait for its last work blocks its thread. */
private suspend fun NoteEditorViewModel.closed() = withContext(Dispatchers.IO) { closeAndJoin() }
