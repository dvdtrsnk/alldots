package cz.alldots.app.data

import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlin.test.Test
import kotlin.test.assertEquals

private fun changesSince(cursor: String, reset: Boolean, vararg changes: String) =
    """{"cursor":"$cursor","reset":$reset,"changes":[${changes.joinToString(",")}]}"""

private const val OTHER_ITEM = """{"scope":"item","databaseId":"db-notes","itemId":"n1"}"""
private const val BOOK_ITEM = """{"scope":"item","databaseId":"db-books","itemId":"b1"}"""

internal class SyncSocketCatchUpTest : SyncSocketHarness() {
    private suspend fun asked() = withTimeout(WAIT_MILLIS) { server.changesAsked.receive() }

    /** Waits for the server to answer the Books query until it was asked [count] times in all. */
    private suspend fun booksReadsReach(count: Int) {
        withTimeout(WAIT_MILLIS) { while (server.booksReads.get() < count) server.booksRead.receive() }
        assertEquals(count, server.booksReads.get())
    }

    /** A window connected once, with the Books page kept fresh after that connect. */
    private suspend fun connectedWithBooksKept(): OfflineWindow {
        server.syncChanges = { changesSince("100", reset = true) }
        server.start()
        signIn()
        val window = offlineWindow()
        window.socket.start()
        connection()
        assertEquals("", asked())
        everyTopicRaised()
        window.readBooks()
        window.readBooks()
        assertEquals(1, server.booksReads.get())
        return window
    }

    @Test fun `a reconnect whose catch-up names other items leaves the kept answers fresh`() = runBlocking<Unit> {
        val window = connectedWithBooksKept()
        whileTheSocketIsDown { server.syncChanges = { changesSince("200", reset = false, OTHER_ITEM) } }
        assertEquals("100", asked())
        window.readBooks()
        assertEquals(1, server.booksReads.get())
        window.socket.stop()
    }

    @Test fun `a reconnect whose catch-up names a kept item makes its answer stale`() = runBlocking<Unit> {
        val window = connectedWithBooksKept()
        whileTheSocketIsDown { server.syncChanges = { changesSince("200", reset = false, BOOK_ITEM) } }
        assertEquals("100", asked())
        window.readBooks()
        booksReadsReach(2)
        window.socket.stop()
    }

    @Test fun `a reconnect whose catch-up answers reset or fails makes every kept answer stale`() = runBlocking<Unit> {
        val window = connectedWithBooksKept()
        whileTheSocketIsDown { server.syncChanges = { changesSince("200", reset = true) } }
        assertEquals("100", asked())
        window.readBooks()
        booksReadsReach(2)

        whileTheSocketIsDown { server.syncChanges = null }
        assertEquals("200", asked())
        window.readBooks()
        booksReadsReach(3)

        // A failed catch-up keeps the cursor it had.
        whileTheSocketIsDown { server.syncChanges = { changesSince("300", reset = false) } }
        assertEquals("200", asked())
        window.socket.stop()
    }
}
