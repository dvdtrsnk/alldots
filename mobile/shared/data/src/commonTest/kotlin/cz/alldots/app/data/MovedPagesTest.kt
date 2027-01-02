package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.PageDocument
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val TYPED = "Base\nMine\n"

@Suppress("LargeClass") // The rows of the moved pages share its typist and helpers.
@OptIn(ExperimentalCoroutinesApi::class)
class MovedPagesTest : MovedItemsFixture() {
    /** When the project moves, seen from the person typing. */
    private enum class Typed { BEFORE, DURING, AFTER }

    private suspend fun TestScope.moveWhileTyping(typed: Typed, ending: Boolean): MovedDevice {
        val device = MovedDevice(this)
        if (ending) server.share()
        val space = FIRST_SPACE.takeIf { ending }
        val opened = device.open(MOVED_NOTE, space)
        fun move() = if (ending) server.end() else server.share()
        when (typed) {
            Typed.BEFORE -> {
                device.disconnect()
                device.type(MOVED_NOTE, TYPED, opened, space)
                move()
                device.reconnect()
                device.layer.pages.writeWaiting()
            }
            Typed.DURING -> {
                val held = CompletableDeferred<Unit>()
                server.held = held
                val write = async { device.type(MOVED_NOTE, TYPED, opened, space) }
                runCurrent()
                move()
                held.complete(Unit)
                assertIs<PageWrite.Saved>(assertIs<RepositoryResult.Content<PageWrite>>(write.await()).value)
            }
            Typed.AFTER -> {
                move()
                device.type(MOVED_NOTE, TYPED, opened, space)
            }
        }
        runCurrent()
        return device
    }

    @Test fun `a text typed before during or after a move is one page and sent once`() = runTest {
        for (typed in Typed.entries) {
            for (ending in listOf(false, true)) {
                val test = MovedPagesTest()
                with(test) {
                    val device = moveWhileTyping(typed, ending)
                    val there = FIRST_SPACE.takeUnless { ending }

                    assertEquals(TYPED, server.row(MOVED_NOTE).page, "$typed $ending")
                    assertEquals(2, server.row(MOVED_NOTE).pageVersion, "$typed $ending")
                    assertTrue(device.waitingPages().isEmpty(), "$typed $ending")
                    assertEquals(TYPED, device.open(MOVED_NOTE, there).markdown, "$typed $ending")
                }
            }
        }
    }

    @Test fun `texts of one page typed in both tenants are merged into the page of the project`() = runTest {
        val device = MovedDevice(this)
        val old = device.open(MOVED_NOTE)
        device.disconnect()
        device.type(MOVED_NOTE, "Base\nFirst\n", old)
        server.share()
        server.row(MOVED_NOTE).page = "Theirs\nBase\n"
        server.row(MOVED_NOTE).pageVersion = 2
        device.layer.store.pages.keep(account, KeptPage(MOVED_NOTE, "Base\n", "\"1\"", "Base\nSecond\n", FIRST_SPACE))

        device.reconnect()
        device.layer.pages.writeWaiting()
        runCurrent()

        val page = server.row(MOVED_NOTE).page.orEmpty()
        for (line in listOf("Theirs", "First", "Second")) {
            assertEquals(1, page.lines().count { it == line }, "$line in $page")
        }
        assertTrue(device.waitingPages().isEmpty())
    }

    @Test fun `a process that ends while two texts are merged still holds each line once`() = runTest {
        var step = 1
        var ended = true
        while (ended) {
            val test = MovedPagesTest()
            ended = with(test) { crashWhileMerging(step) }
            step += 1
        }
        assertTrue(step > 2, "the merge changes several files: $step")
    }

    /** As [crashAfter], with a page that holds a text of its own where the moved one goes. */
    private suspend fun TestScope.crashWhileMerging(step: Int): Boolean {
        val device = MovedDevice(this)
        val old = device.open(MOVED_NOTE)
        device.disconnect()
        device.type(MOVED_NOTE, "Base\nFirst\n", old)
        device.layer.store.pages.keep(account, KeptPage(MOVED_NOTE, "Base\n", "\"1\"", "Base\nSecond\n", FIRST_SPACE))
        var changes = 0
        device.layer.store.beforeFileChange = { if (++changes >= step) error("the process ends") }

        val moved = runCatching { device.layer.itemMoved(account, MOVED_NOTE, null, FIRST_SPACE) }

        val reopened = MovedDevice(this)
        server.share()
        reopened.reconnect()
        reopened.layer.pages.writeWaiting()
        runCurrent()
        val page = server.row(MOVED_NOTE).page.orEmpty()
        for (line in listOf("First", "Second")) {
            assertEquals(1, page.lines().count { it == line }, "step $step: $line in $page")
        }
        assertTrue(reopened.waitingPages().isEmpty(), "step $step")
        return moved.isFailure
    }

    @Test fun `a process that ends after any file change still holds the text once`() = runTest {
        var step = 1
        var ended = true
        while (ended) {
            val test = MovedPagesTest()
            ended = with(test) { crashAfter(step) }
            step += 1
        }
        assertTrue(step > 3, "the move changes several files: $step")
    }

    /** Moves a page with a waiting text and ends the process at the [step]-th file change; whether it got that far. */
    private suspend fun TestScope.crashAfter(step: Int): Boolean {
        val device = MovedDevice(this)
        val opened = device.open(MOVED_NOTE)
        device.disconnect()
        device.type(MOVED_NOTE, TYPED, opened)
        var changes = 0
        device.layer.store.beforeFileChange = { if (++changes >= step) error("the process ends") }

        val moved = runCatching { device.layer.itemMoved(account, MOVED_NOTE, null, FIRST_SPACE) }

        val reopened = MovedDevice(this)
        val held = reopened.waitingPages().filter { it.second == TYPED }
        assertTrue(held.isNotEmpty(), "lost at step $step")
        server.share()
        reopened.reconnect()
        reopened.layer.pages.writeWaiting()
        runCurrent()
        val written = server.row(MOVED_NOTE).page?.lines()?.filter { it.isNotBlank() }
        assertEquals(listOf("Base", "Mine"), written, "step $step")
        assertTrue(reopened.waitingPages().isEmpty(), "step $step")
        return moved.isFailure
    }

    @Test fun `a text a move brings into a page while it is saved stays and is sent`() = runTest {
        val device = MovedDevice(this)
        val opened = device.open(MOVED_NOTE)
        device.disconnect()
        device.type(MOVED_NOTE, "Base\nOld\n", opened)
        server.reachable = true
        server.share()
        device.layer.observed(success())
        val shared = device.open(MOVED_NOTE, FIRST_SPACE)
        val held = CompletableDeferred<Unit>()
        server.held = held
        val write = async { device.type(MOVED_NOTE, "Base\nNew\n", shared, FIRST_SPACE) }
        runCurrent()

        device.layer.itemMoved(account, MOVED_NOTE, null, FIRST_SPACE)
        held.complete(Unit)
        write.await()
        device.layer.pages.writeWaiting()
        runCurrent()

        assertEquals(setOf("Base", "Old", "New"), server.lines(MOVED_NOTE))
        assertTrue(device.waitingPages().isEmpty())
    }

    @Test fun `a text a move brings into a page while it is read stays`() = runTest {
        server.share()
        val device = MovedDevice(this)
        val opened = device.open(MOVED_NOTE, FIRST_SPACE)
        device.disconnect()
        device.type(MOVED_NOTE, TYPED, opened, FIRST_SPACE)
        server.reachable = true
        server.end()
        device.layer.observed(success())
        val held = CompletableDeferred<Unit>()
        server.heldRead = held
        val read = async { device.read(MOVED_NOTE) }
        runCurrent()

        device.layer.itemMoved(account, MOVED_NOTE, FIRST_SPACE, null)
        held.complete(Unit)

        assertEquals(TYPED, assertIs<RepositoryResult.Content<PageDocument>>(read.await()).value.markdown)
        assertEquals(listOf(TYPED), device.waitingPages().map { it.second })
    }

    @Test fun `a text a move brings into a page while its save is refused as stale stays and is sent`() = runTest {
        val device = MovedDevice(this)
        val opened = device.open(MOVED_NOTE)
        device.disconnect()
        device.type(MOVED_NOTE, "Base\nOld\n", opened)
        server.reachable = true
        server.share()
        device.layer.observed(success())
        val shared = device.open(MOVED_NOTE, FIRST_SPACE)
        val held = CompletableDeferred<Unit>()
        server.held = held
        val write = async { device.type(MOVED_NOTE, "Base\nNew\n", shared, FIRST_SPACE) }
        runCurrent()

        device.layer.itemMoved(account, MOVED_NOTE, null, FIRST_SPACE)
        server.holds("Theirs\nBase\n")
        held.complete(Unit)
        write.await()
        device.layer.pages.writeWaiting()
        runCurrent()

        assertEquals(setOf("Theirs", "Base", "Old", "New"), server.lines(MOVED_NOTE))
        assertTrue(device.waitingPages().isEmpty())
    }

    @Test fun `a page that moves while a stale save is merged keeps the lines of both`() = runTest {
        val device = MovedDevice(this)
        val opened = device.open(MOVED_NOTE)
        server.row(MOVED_NOTE).page = "Base\nTheirs\n"
        server.row(MOVED_NOTE).pageVersion = 2
        val held = CompletableDeferred<Unit>()
        server.heldRead = held
        val write = async { device.type(MOVED_NOTE, TYPED, opened) }
        runCurrent()

        server.share()
        device.layer.itemMoved(account, MOVED_NOTE, null, FIRST_SPACE)
        held.complete(Unit)
        write.await()
        device.layer.pages.writeWaiting()
        runCurrent()

        assertEquals(setOf("Base", "Theirs", "Mine"), server.lines(MOVED_NOTE))
        assertTrue(device.waitingPages().isEmpty())
    }

    private fun MovedServer.lines(itemId: String) =
        row(itemId).page.orEmpty().lines().filter { it.isNotBlank() }.toSet()

    @Test fun `a viewer's refusal of a followed text lists it`() = runTest {
        val device = MovedDevice(this)
        val opened = device.open(MOVED_NOTE)
        server.share()
        server.role = "viewer"

        device.type(MOVED_NOTE, TYPED, opened)
        runCurrent()

        val refused = device.status().refused.single()
        assertEquals("Mine", refused.text)
        assertTrue(refused.canRetry)
        assertEquals("Base\n", server.row(MOVED_NOTE).page)
        assertTrue(device.waitingPages().isEmpty())
    }

    @Test fun `a refresh that finds the space returned while a page is sent ends and so does the send`() = runTest {
        server.share()
        val device = MovedDevice(this)
        device.connect()
        val opened = device.open(MOVED_NOTE, FIRST_SPACE)
        val held = CompletableDeferred<Unit>()
        server.held = held
        val write = async { device.type(MOVED_NOTE, TYPED, opened, FIRST_SPACE) }
        runCurrent()
        server.end()

        val refresh = async { device.connect() }
        runCurrent()
        assertTrue(refresh.isCompleted, "the refresh waits for the page")
        held.complete(Unit)

        assertIs<RepositoryResult.Content<PageWrite>>(write.await())
        assertEquals(TYPED, server.row(MOVED_NOTE).page)
        assertTrue(device.waitingPages().isEmpty())
    }

    @Test fun `a page whose item is gone lists only the lines the person wrote`() = runTest {
        for (shared in listOf(true, false)) {
            val test = MovedPagesTest()
            with(test) {
                if (shared) server.share()
                val space = FIRST_SPACE.takeIf { shared }
                val device = MovedDevice(this@runTest)
                val opened = device.open(MOVED_NOTE, space)
                device.disconnect()
                device.type(MOVED_NOTE, TYPED, opened, space)
                server.rows.remove(MOVED_NOTE)

                device.reconnect()
                device.layer.pages.writeWaiting()
                runCurrent()

                val refused = device.status().refused.single()
                assertEquals("Mine", refused.text, "$shared")
                assertEquals(false, refused.canRetry)
                assertTrue(device.waitingPages().isEmpty())
            }
        }
    }

    @Test fun `a page whose item the person deleted here is not listed`() = runTest {
        val device = MovedDevice(this)
        val opened = device.open(MOVED_NOTE)
        device.disconnect()
        device.type(MOVED_NOTE, TYPED, opened)
        device.at(null).send(io.ktor.http.HttpMethod.Delete, "/api/items/$MOVED_NOTE")

        device.reconnect()
        device.layer.pages.writeWaiting()
        runCurrent()

        assertTrue(device.status().refused.isEmpty())
        assertTrue(device.waitingPages().isEmpty())
    }

    @Test fun `a page of which only a relation was removed here lists its text when the item is gone`() = runTest {
        val device = MovedDevice(this)
        val opened = device.open(MOVED_NOTE)
        device.disconnect()
        device.type(MOVED_NOTE, TYPED, opened)
        device.at(null).send(io.ktor.http.HttpMethod.Delete, "/api/items/$MOVED_NOTE/relations/project")
        server.rows.remove(MOVED_NOTE)

        device.reconnect()
        device.layer.pages.writeWaiting()
        runCurrent()

        assertEquals(1, device.status().refused.count { it.text != null })
    }

    @Test fun `a waiting text of an item moved out of a kept project is listed with its new lines`() = runTest {
        server.share()
        val device = MovedDevice(this)
        device.connect()
        val opened = device.open(MOVED_NOTE, FIRST_SPACE)
        device.disconnect()
        device.type(MOVED_NOTE, TYPED, opened, FIRST_SPACE)
        server.movedOut += MOVED_NOTE

        device.reconnect()
        device.layer.pages.writeWaiting()
        runCurrent()

        assertEquals(listOf("Mine"), device.status().refused.mapNotNull { it.text?.trim() })
    }

    /** What the device kept of the page under the address the item moves to, from an earlier read. */
    private enum class Older(val text: String?) {
        ABSENT(null),
        BLANK(""),
        PART("Garden\n"),
        OTHER_END("Garden\n\nBuy compost\n\nOwner 000 of last week\n"),
    }

    /** How the device learns that the item moved. */
    private enum class Learns { BY_ITS_WRITE, BY_A_READ, BY_THE_LIST, BY_A_STALE_WRITE }

    /** An editor of the note bound to [space]: it writes over what it holds and goes on from what each write left. */
    private inner class Typist(private val device: MovedDevice, private val space: String?) {
        lateinit var document: PageDocument
            private set

        suspend fun open() = apply { document = device.open(MOVED_NOTE, space) }

        suspend fun types(text: String) {
            val next = document.markdown.trimEnd('\n') + text + "\n"
            val written = assertIs<RepositoryResult.Content<PageWrite>>(device.type(MOVED_NOTE, next, document, space))
            document = when (val write = written.value) {
                is PageWrite.Saved -> PageDocument(next, write.etag)
                PageWrite.Kept -> PageDocument(next, document.etag)
                is PageWrite.Merged -> PageDocument(write.markdown, write.etag)
                is PageWrite.Refused, PageWrite.Conflict -> error("$write")
            }
        }
    }

    private fun blocks(vararg lines: String) = lines.joinToString("\n\n", postfix = "\n")

    private fun MovedServer.holds(text: String) = with(row(MOVED_NOTE)) {
        page = text
        pageVersion += 1
    }

    /** The project is in the space ([shared]) or back with its person. */
    private fun MovedServer.isShared(shared: Boolean) = if (shared) share() else end()

    /** The page is read in the tenant the item moves to later and kept as [older]; the item is in the other then. */
    private suspend fun MovedDevice.keepsOlder(older: String?, ending: Boolean) {
        server.isShared(!ending)
        if (older != null) {
            server.holds(older)
            open(MOVED_NOTE, FIRST_SPACE.takeUnless { ending })
        }
        server.isShared(ending)
    }

    private suspend fun TestScope.typesThroughAMove(older: Older, learns: Learns, ending: Boolean) {
        val row = "$older $learns ending=$ending"
        val from = FIRST_SPACE.takeIf { ending }
        val device = MovedDevice(this)
        device.keepsOlder(older.text, ending)
        server.holds(blocks("Garden", "Buy compost", "Owner 000"))
        device.connect()
        val editor = Typist(device, from).open()
        editor.types(" 001")
        editor.types(" 002")

        server.isShared(!ending)
        device.moves.clear()
        val theirs = learns == Learns.BY_A_STALE_WRITE
        if (theirs) server.holds(blocks("Theirs", "Garden", "Buy compost", "Owner 000 001 002"))
        when (learns) {
            Learns.BY_A_READ -> device.read(MOVED_NOTE, from)
            Learns.BY_THE_LIST ->
                if (ending) device.connect() else device.own.moved(MOVED_NOTE, null, MovedTo(FIRST_SPACE))
            Learns.BY_ITS_WRITE, Learns.BY_A_STALE_WRITE -> Unit
        }
        editor.types(" 003")
        editor.types(" 004")
        device.layer.pages.writeWaiting()
        runCurrent()

        val before = if (theirs) arrayOf("Theirs", "Garden") else arrayOf("Garden")
        val expected = blocks(*before, "Buy compost", "Owner 000 001 002 003 004")
        assertEquals(expected.trim(), server.row(MOVED_NOTE).page?.trim(), row)
        assertTrue(device.waitingPages().isEmpty(), row)
        assertEquals(1, device.moves.size, "$row: ${device.moves}")
        assertEquals(expected.trim(), editor.document.markdown.trim(), row)
        assertEquals(expected.trim(), device.open(MOVED_NOTE, FIRST_SPACE.takeUnless { ending }).markdown.trim(), row)
    }

    @Test fun `typing goes on over a move whatever older copy the device kept where the item goes`() = runTest {
        val failed = mutableListOf<String>()
        for (older in Older.entries) {
            for (learns in Learns.entries) {
                for (ending in listOf(true, false)) {
                    val test = MovedPagesTest()
                    try {
                        with(test) { typesThroughAMove(older, learns, ending) }
                    } catch (wrong: AssertionError) {
                        failed += "$older $learns $ending: ${wrong.message}"
                    }
                }
            }
        }
        assertTrue(failed.isEmpty(), "${failed.size} rows: ${failed.joinToString("\n")}")
    }

    /** What an iPhone held as a sharing ended, with a letter typed next: the last paragraph of three each time. */
    private enum class Recorded(val older: String, val accepted: String, val right: String) {
        SHORT("abc abd abe&#x20;", "abc abd abe abc&#x20;", "abc abd abe abc a"),
        REPEATING(
            "abc abd abe abc abd abe abc abd abe abc abd abe abc a",
            "abc abd abe abc abd abe abc abd abe abc abd abe abc abd abe abc&#x20;",
            "abc abd abe abc abd abe abc abd abe abc abd abe abc abd abe abc a",
        ),
    }

    private fun threeParagraphs(end: String) = blocks("First paragraph", "Second paragraph", "Third paragraph$end")

    private suspend fun TestScope.typesTheRecorded(recorded: Recorded, learns: Learns): String? {
        val device = MovedDevice(this)
        device.keepsOlder(threeParagraphs(recorded.older), ending = true)
        val accepted = threeParagraphs(recorded.accepted)
        server.holds(accepted)
        device.connect()
        val opened = device.open(MOVED_NOTE, FIRST_SPACE)
        server.isShared(false)
        when (learns) {
            Learns.BY_ITS_WRITE -> Unit
            Learns.BY_A_READ -> device.read(MOVED_NOTE, FIRST_SPACE)
            Learns.BY_THE_LIST -> device.connect()
            // The same text at a later version.
            Learns.BY_A_STALE_WRITE -> server.holds(accepted)
        }
        device.type(MOVED_NOTE, threeParagraphs(recorded.right), opened, FIRST_SPACE)
        device.layer.pages.writeWaiting()
        runCurrent()
        assertTrue(device.waitingPages().isEmpty(), "$recorded $learns")
        return server.row(MOVED_NOTE).page
    }

    @Test fun `a letter typed as a sharing ended on an iPhone stands behind the last word`() = runTest {
        val wrong = Recorded.entries.flatMap { recorded ->
            Learns.entries.mapNotNull { learns ->
                val page = with(MovedPagesTest()) { typesTheRecorded(recorded, learns) }
                "$recorded $learns: $page".takeUnless { page?.trim() == threeParagraphs(recorded.right).trim() }
            }
        }
        assertTrue(wrong.isEmpty(), wrong.joinToString("\n"))
    }

    /** A page with an unsent text at each address: the one of the tenant the item leaves is read later. */
    private suspend fun TestScope.bothHoldATextUnsent(ending: Boolean, olderLast: Boolean): MovedDevice {
        val (from, to) = if (ending) FIRST_SPACE to null else null to FIRST_SPACE
        val device = MovedDevice(this)
        device.keepsOlder(blocks("Garden", "Buy compost"), ending)
        val older = Typist(device, to).apply {
            server.reachable = false
            device.layer.observed(UNANSWERED)
            open()
        }
        if (!olderLast) older.types("\n\nTyped at the new address")
        server.reachable = true
        device.layer.observed(success())
        server.holds(blocks("Garden", "Buy compost", "Water the beans"))
        val newer = Typist(device, from).open()
        device.disconnect()
        newer.types("\n\nTyped at the old address")
        if (olderLast) older.types("\n\nTyped at the new address")
        assertEquals(2, device.waitingPages().size)
        server.isShared(!ending)
        server.reachable = true
        device.layer.observed(success())
        return device
    }

    @Test fun `texts that wait at both addresses are in the page once whichever is sent first`() = runTest {
        for (ending in listOf(true, false)) {
            for (olderLast in listOf(true, false)) {
                for (firstSent in listOf(FIRST_SPACE, null)) {
                    with(MovedPagesTest()) {
                        val row = "ending=$ending olderLast=$olderLast first=$firstSent"
                        val device = bothHoldATextUnsent(ending, olderLast)

                        device.read(MOVED_NOTE, firstSent)
                        repeat(2) { device.layer.pages.writeWaiting() }
                        runCurrent()

                        val page = server.row(MOVED_NOTE).page.orEmpty()
                        val lines = page.lines().filter { it.isNotBlank() }
                        assertEquals(listOf("Garden", "Buy compost"), lines.take(2), "$row: $page")
                        val typed = setOf("Water the beans", "Typed at the old address", "Typed at the new address")
                        assertEquals(typed, lines.drop(2).toSet(), "$row: $page")
                        assertEquals(5, lines.size, "$row: $page")
                        assertTrue(device.waitingPages().isEmpty(), row)
                    }
                }
            }
        }
    }

    /** A page read and written in the space over an older personal copy, before the sharing ends. */
    private suspend fun TestScope.writtenOverAnOlderCopy(): Pair<MovedDevice, Typist> {
        val device = MovedDevice(this)
        device.keepsOlder("Garden\n", ending = true)
        server.holds(blocks("Garden", "Buy compost", "Owner"))
        device.connect()
        val editor = Typist(device, FIRST_SPACE).open()
        editor.types(" 001")
        return device to editor
    }

    @Test fun `a late answer that the item moved leaves the newer copy that is there already`() = runTest {
        val (device, editor) = writtenOverAnOlderCopy()
        server.end()
        val held = CompletableDeferred<Unit>()
        server.heldRead = held
        device.layer.frameArrived()
        val read = async { device.read(MOVED_NOTE, FIRST_SPACE) }
        runCurrent()

        device.connect()
        held.complete(Unit)

        val expected = blocks("Garden", "Buy compost", "Owner 001")
        assertEquals(expected, assertIs<RepositoryResult.Content<PageDocument>>(read.await()).value.markdown)
        editor.types(" 002")
        assertEquals(blocks("Garden", "Buy compost", "Owner 001 002"), server.row(MOVED_NOTE).page)
    }

    @Test fun `an answer of the old address that comes after the move is not shown and not kept`() = runTest {
        val (device, _) = writtenOverAnOlderCopy()
        val held = CompletableDeferred<Unit>()
        server.heldRead = held
        device.layer.frameArrived()
        val read = async { device.read(MOVED_NOTE, FIRST_SPACE) }
        runCurrent()
        server.end()
        server.holds(blocks("Garden", "Buy compost", "Owner 001", "Theirs"))

        device.connect()
        held.complete(Unit)

        val expected = blocks("Garden", "Buy compost", "Owner 001", "Theirs")
        assertEquals(expected, assertIs<RepositoryResult.Content<PageDocument>>(read.await()).value.markdown)
        assertNull(device.layer.store.pages.page(account, MOVED_NOTE, FIRST_SPACE))
        val reopened = Typist(device, null).open()
        reopened.types(" 002")
        assertEquals(blocks("Garden", "Buy compost", "Owner 001", "Theirs 002"), server.row(MOVED_NOTE).page)
        assertTrue(device.waitingPages().isEmpty())
    }

    @Test fun `a text that waits as the process ends is sent into the right place after the move`() = runTest {
        val (device, editor) = writtenOverAnOlderCopy()
        device.disconnect()
        editor.types(" 002")
        server.end()

        val reopened = MovedDevice(this)
        server.reachable = true
        reopened.connect()
        reopened.reconnect()
        reopened.layer.pages.writeWaiting()
        runCurrent()

        assertEquals(blocks("Garden", "Buy compost", "Owner 001 002"), server.row(MOVED_NOTE).page)
        assertTrue(reopened.waitingPages().isEmpty())
    }

    @Test fun `of two copies kept by an older app the one the item left counts as newer`() = runTest {
        for (ending in listOf(true, false)) {
            with(MovedPagesTest()) {
                val (from, to) = if (ending) FIRST_SPACE to null else null to FIRST_SPACE
                val device = MovedDevice(this@runTest)
                device.keepsOlder("Garden\n", ending)
                server.holds(blocks("Garden", "Buy compost", "Owner"))
                val editor = Typist(device, from).open()
                device.disconnect()
                editor.types(" 001")
                val folder = "${device.layer.store.root}/$account/pages"
                val pages = listOf(from, to).map { "$folder/${keptFileName(it, MOVED_NOTE)}" }
                for (path in pages) {
                    val file = checkNotNull(readCacheFile(path)) { path }
                    assertTrue(writeCacheFile(path, file.replace(Regex(""","order":\d+"""), "")))
                }
                server.isShared(!ending)

                val updated = MovedDevice(this@runTest)
                updated.reconnect()
                updated.layer.pages.writeWaiting()
                runCurrent()

                assertEquals(blocks("Garden", "Buy compost", "Owner 001"), server.row(MOVED_NOTE).page, "$ending")
                assertTrue(updated.waitingPages().isEmpty(), "$ending")
            }
        }
    }

    @Test fun `a page file the app wrote before copies had an order is read with its unsent text`() = runTest {
        val file = """{"version":1,"account":"$account","itemId":"$MOVED_NOTE","base":"Base\n","etag":"\"1\"",""" +
            """"local":"Base\nMine\n","space":null}"""
        val device = MovedDevice(this)
        writeCacheFile("${device.layer.store.root}/$account/pages/${keptFileName(null, MOVED_NOTE)}", file)

        assertEquals(listOf(TYPED), device.waitingPages().map { it.second })
        device.layer.pages.writeWaiting()
        runCurrent()

        assertEquals(TYPED, server.row(MOVED_NOTE).page)
        assertTrue(device.waitingPages().isEmpty())
    }

    @Test fun `the summary kept at the old address is given without a connection and without a request`() = runTest {
        val device = MovedDevice(this)
        val moved = MovedItemReads(device.own)
        suspend fun info() =
            HttpNotePageRepository(device.own, HttpJournalRepository(device.own), moved).info(MOVED_NOTE)
        assertIs<RepositoryResult.Content<*>>(info())
        server.share()
        device.own.moved(MOVED_NOTE, null, MovedTo(FIRST_SPACE))
        runCurrent()
        device.disconnect()
        device.sent.clear()

        assertIs<RepositoryResult.Content<*>>(info())

        assertEquals(setOf("/api/spaces/$FIRST_SPACE/api/items/$MOVED_NOTE/page"), device.sent.toSet())
        device.layer.store.clearAnswers()
        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), info())
    }

    /** The server's id of the first item a device creates, known here before the device learns it. */
    private val firstMade = "40000000-0000-4000-8000-000000000001"

    /**
     * A task made without a connection in the project, with "Made" in its page, and a copy of that page under the
     * server's id in the tenant [space], where the item is as the connection comes back. The creation is answered then
     * and the change after it is held back until the gate opens.
     */
    private suspend fun TestScope.madeOffline(
        device: MovedDevice,
        space: String?,
        local: String?,
    ): Pair<String, CompletableDeferred<Unit>> {
        device.schema()
        device.disconnect()
        device.layer.observed(UNANSWERED)
        val made = device.create("Shopping")
        device.rename(MOVED_TASK, "Renamed")
        device.type(made, "Made", PageDocument("", ""))
        runCurrent()
        device.layer.store.pages.keep(account, KeptPage(firstMade, "", "\"0\"", local, space))
        if (space != null) server.share(space)
        val gate = CompletableDeferred<Unit>()
        server.afterWrite = { server.held = gate }
        server.reachable = true
        device.layer.observed(success())
        device.layer.writes.replaySoon()
        runCurrent()
        assertEquals(mapOf(made to firstMade), device.queued().ids)
        assertEquals(1, device.queued().writes.size)
        return made to gate
    }

    @Test fun `a page made offline in a project shared before the connection is back is there once`() = runTest {
        for (editing in listOf(false, true)) {
            for (restarted in listOf(false, true)) {
                with(MovedPagesTest()) {
                    val row = "editing=$editing restarted=$restarted"
                    var device = MovedDevice(this@runTest)
                    val (made, gate) = madeOffline(device, FIRST_SPACE, "Mine")
                    // The moves the process learned are gone after a restart.
                    if (restarted) device = MovedDevice(this@runTest)

                    if (editing) {
                        val opened = device.open(firstMade, FIRST_SPACE)
                        device.type(firstMade, "${opened.markdown.trimEnd()} and typed", opened, FIRST_SPACE)
                    }
                    gate.complete(Unit)
                    device.reconnect()

                    val mine = if (editing) "Mine and typed" else "Mine"
                    val lines = server.row(firstMade).page.orEmpty().lines().filter { it.isNotBlank() }
                    assertEquals(listOf("Made", mine), lines, row)
                    assertTrue(device.waitingPages().isEmpty(), row)
                    val text = blocks("Made", mine).trim()
                    for (id in listOf(made, firstMade)) {
                        assertEquals(text, device.open(id, FIRST_SPACE).markdown.trim(), "$row $id")
                        assertEquals(text, device.open(id, null).markdown.trim(), "$row $id asked in the old tenant")
                        for (space in listOf(null, FIRST_SPACE)) {
                            val isPlace = id == firstMade && space == FIRST_SPACE
                            val kept = device.layer.store.pages.page(account, id, space)
                            assertEquals(isPlace, kept != null, "$row $id $space")
                        }
                    }
                }
            }
        }
    }

    @Test fun `a process that ends while a page is carried to the server's id still holds each line once`() = runTest {
        for (space in listOf(null, FIRST_SPACE)) {
            var step = 1
            var ended = true
            while (ended) {
                ended = with(MovedPagesTest()) { crashWhileCarrying(step, space) }
                step += 1
            }
            assertTrue(step > 3, "the carrying changes several files: $step")
        }
    }

    /** Ends the process at the [step]-th file change of the carrying; whether it got that far. */
    private suspend fun TestScope.crashWhileCarrying(step: Int, space: String?): Boolean {
        val device = MovedDevice(this)
        val (made) = madeOffline(device, space, "Mine")
        var changes = 0
        var carrying = true
        device.layer.store.beforeFileChange = {
            // What still runs of the process that ended, or of the one replaced, changes no file.
            if (!carrying) throw CancellationException("the process has ended")
            if (++changes >= step) error("the process ends")
        }

        val carried = runCatching { device.layer.pages.localText(made, null) }
        carrying = false

        val reopened = MovedDevice(this)
        reopened.reconnect()
        val lines = server.row(firstMade).page.orEmpty().lines().filter { it.isNotBlank() }
        assertEquals(listOf("Made", "Mine"), lines, "step $step $space")
        assertTrue(reopened.waitingPages().isEmpty(), "step $step $space")
        return carried.isFailure
    }

    /** What the device holds of the page where the item goes as a save at the old address has no answer. */
    private enum class There { NOTHING, OLDER, NEWER }

    /**
     * " milk" is typed and stored at the old address and its answer lost, the item moves, and the person goes on
     * typing in the editor opened there.
     */
    private suspend fun TestScope.movesWithoutAnswer(there: There, ending: Boolean) {
        val row = "$there ending=$ending"
        val (from, to) = if (ending) FIRST_SPACE to null else null to FIRST_SPACE
        val device = MovedDevice(this)
        device.keepsOlder("Garden\n".takeIf { there == There.OLDER }, ending)
        server.holds(blocks("Garden", "Owner"))
        val editor = Typist(device, from).open()
        server.loseNextAnswer = true
        editor.types(" milk")
        assertEquals(blocks("Garden", "Owner milk"), server.row(MOVED_NOTE).page, row)
        server.isShared(!ending)
        if (there == There.NEWER) device.open(MOVED_NOTE, to)

        editor.types(" and eggs")
        device.layer.pages.writeWaiting()
        runCurrent()

        val expected = blocks("Garden", "Owner milk and eggs").trim()
        assertEquals(expected, server.row(MOVED_NOTE).page?.trim(), row)
        assertEquals(expected, editor.document.markdown.trim(), row)
        assertEquals(expected, device.open(MOVED_NOTE, to).markdown.trim(), row)
        assertTrue(device.waitingPages().isEmpty(), row)
        assertNull(device.layer.store.pages.page(account, MOVED_NOTE, from), row)
        assertNull(device.layer.store.pages.page(account, MOVED_NOTE, to)?.unanswered, row)
    }

    @Test fun `a stored text whose answer was lost is there once after the page moved`() = runTest {
        val wrong = There.entries.flatMap { there -> listOf(true, false).map { there to it } }
            .mapNotNull { (there, ending) ->
                try {
                    with(MovedPagesTest()) { movesWithoutAnswer(there, ending) }
                    null
                } catch (failed: AssertionError) {
                    failed.message
                }
            }
        assertTrue(wrong.isEmpty(), wrong.joinToString("\n"))
    }

    @Test fun `a stored text of the server's id and the text of the made one are both there once`() = runTest {
        val device = MovedDevice(this)
        val (made, gate) = madeOffline(device, null, "Mine")
        server.row(firstMade).page = "Mine"
        server.row(firstMade).pageVersion = 1
        val sent = KeptPage(firstMade, "", "\"0\"", "Mine and typed", unanswered = "Mine")
        device.layer.store.pages.keep(account, sent)

        assertEquals(blocks("Made", "Mine and typed").trim(), device.layer.pages.localText(made, null)?.trim())
        assertEquals("Mine", device.layer.store.pages.page(account, firstMade, null)?.unanswered)
        gate.complete(Unit)
        device.reconnect()

        val lines = server.row(firstMade).page.orEmpty().lines().filter { it.isNotBlank() }
        assertEquals(listOf("Made", "Mine and typed"), lines)
        assertTrue(device.waitingPages().isEmpty())
    }

    @Test fun `a text remembered beside an older version does not bring back what is deleted later`() = runTest {
        val device = MovedDevice(this)
        server.holds(blocks("Garden", "Owner"))
        val editor = Typist(device, null).open()
        server.loseNextAnswer = true
        editor.types(" milk")
        device.disconnect()
        editor.types(" and eggs")
        server.reachable = true
        server.share()
        server.holds(blocks("Garden", "Theirs", "Owner milk"))
        device.layer.observed(success())
        device.open(MOVED_NOTE, FIRST_SPACE)
        device.disconnect()

        device.layer.itemMoved(account, MOVED_NOTE, null, FIRST_SPACE)

        val met = checkNotNull(device.layer.store.pages.page(account, MOVED_NOTE, FIRST_SPACE))
        assertEquals(blocks("Garden", "Theirs", "Owner milk and eggs").trim(), met.local?.trim())
        assertNull(met.unanswered)
        server.holds(blocks("Garden", "Owner milk"))
        device.reconnect()
        device.layer.pages.writeWaiting()
        assertEquals(blocks("Garden", "Owner milk and eggs").trim(), server.row(MOVED_NOTE).page?.trim())
    }

    @Test fun `of two copies of one version the unanswered text of the older one stays`() {
        val older = KeptPage(MOVED_NOTE, "Owner", "\"1\"", "Owner", order = 1, unanswered = "Owner milk")
        val newer = KeptPage(MOVED_NOTE, "Owner", "\"1\"", null, FIRST_SPACE, order = 2)

        val joined = older.joined(newer)

        // The server may hold "Owner milk", so the text that takes it back has to go out.
        assertEquals("Owner", joined.local)
        assertEquals("Owner milk", joined.unanswered)
        assertEquals("Owner mine", older.joined(newer.copy(local = "Owner mine", unanswered = "Owner mine")).unanswered)
        assertNull(older.joined(newer.copy(etag = "\"2\"")).unanswered)
        assertNull(older.joined(newer.copy(etag = "\"2\"")).local)
    }

    @Test fun `a text that a newer copy of the same version has in its base is not taken for a saved one`() {
        val older = KeptPage(MOVED_NOTE, "Owner", "\"1\"", "Owner milk", order = 1, unanswered = "Owner milk")
        // An editor that outlived the app's process names its own unsent text as what it read.
        val newer = KeptPage(MOVED_NOTE, "Owner milk", "\"1\"", "Owner milk and eggs", FIRST_SPACE, order = 2)

        val joined = older.joined(newer).text

        // Merged later over its own base, a single one would count as deleted by somebody else.
        assertEquals(2, joined.split("milk").size - 1, joined)
        assertTrue("and eggs" in joined, joined)
    }

    @Test fun `a page that moves or is lost between the read and its save is not kept at its old place`() = runTest {
        for (isLost in listOf(false, true)) {
            with(MovedPagesTest()) {
                val store = MovedDevice(this@runTest).layer.store
                val page = KeptPage(MOVED_NOTE, "Owner", "\"1\"", "Owner milk and", FIRST_SPACE, 1, "Owner milk")
                store.pages.keep(account, page)
                if (isLost) {
                    store.forgetSpace(account, FIRST_SPACE, FailureKind.NOT_FOUND, "2026-11-23T10:00:00Z")
                } else {
                    store.move(account, MOVED_NOTE, FIRST_SPACE, null)
                }

                assertNull(store.pages.sending(account, page, SentText(page, page.text)), "$isLost")

                assertNull(store.pages.page(account, MOVED_NOTE, FIRST_SPACE), "$isLost")
                val there = store.pages.page(account, MOVED_NOTE, null)
                assertEquals(page.copy(space = null).takeUnless { isLost }, there, "$isLost")
            }
        }
    }

    @Test fun `a page that moves while it is read before its save is written where it is`() = runTest {
        val device = MovedDevice(this)
        server.holds(blocks("Garden", "Owner"))
        val editor = Typist(device, null).open()
        server.loseNextAnswer = true
        editor.types(" milk")
        val held = CompletableDeferred<Unit>()
        server.heldRead = held
        val write = async { editor.types(" and eggs") }
        runCurrent()

        server.share()
        device.own.moved(MOVED_NOTE, null, MovedTo(FIRST_SPACE))
        held.complete(Unit)
        write.await()
        device.layer.pages.writeWaiting()
        runCurrent()

        assertEquals(blocks("Garden", "Owner milk and eggs").trim(), server.row(MOVED_NOTE).page?.trim())
        assertNull(device.layer.store.pages.page(account, MOVED_NOTE, null))
        assertTrue(device.waitingPages().isEmpty())
    }

    @Test fun `a save that ends between the news of a move and the move of its page is told as kept`() = runTest {
        val device = MovedDevice(this)
        server.holds(blocks("Garden", "Owner"))
        val editor = Typist(device, null).open()
        server.loseNextAnswer = true
        server.afterWrite = { device.layer.store.moves.moved(MOVED_NOTE, null, FIRST_SPACE) }
        editor.types(" milk")
        server.share()

        editor.types(" and eggs")
        device.layer.pages.writeWaiting()
        runCurrent()

        assertEquals(blocks("Garden", "Owner milk and eggs").trim(), server.row(MOVED_NOTE).page?.trim())
        assertEquals(blocks("Garden", "Owner milk and eggs").trim(), editor.document.markdown.trim())
    }

    @Test fun `a text that a move brought stays as another one is remembered as sent`() = runTest {
        val store = MovedDevice(this).layer.store
        val page = KeptPage(MOVED_NOTE, "Owner", "\"1\"", "Owner milk", FIRST_SPACE, 1)
        val brought = page.copy(local = "Owner milk\n\nBrought")
        store.pages.keep(account, brought)

        val sending = store.pages.sending(account, page, SentText(page, page.text))

        assertEquals("Owner milk", sending?.unanswered)
        assertEquals(brought.copy(unanswered = "Owner milk"), store.pages.page(account, MOVED_NOTE, FIRST_SPACE))
    }
}
