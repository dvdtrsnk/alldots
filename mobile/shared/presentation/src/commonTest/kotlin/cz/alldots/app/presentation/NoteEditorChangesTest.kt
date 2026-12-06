package cz.alldots.app.presentation

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

/** An open note read again after the server tells of a change: of its page, or of any item. */
@OptIn(ExperimentalCoroutinesApi::class)
class NoteEditorChangesTest : NoteEditorTest() {
    private val pageChanges = MutableSharedFlow<String>(extraBufferCapacity = 4)
    private val itemChanges = MutableSharedFlow<Unit>(extraBufferCapacity = 4)

    private fun TestScope.following(source: NoteEditorSource = NoteEditorSource.Page("p1", titleEditable = true)) =
        NoteEditorViewModel(
            source,
            pages,
            journal,
            NoteEditorSettings(saveDelayMillis = 700, now = { "NOW" }),
            pageChanges,
            itemChanges,
        ).also { runCurrent() }

    private fun reads() = pages.calls.count { it == "read p1" }

    @Test fun `a change of the page shown reads it again in place`() = runTest(dispatcher) {
        val vm = following()
        val kept = vm.block(0).id
        pages.put("p1", "$NOTE_PAGE\n\nAdded elsewhere")
        pageChanges.emit("p1")
        runCurrent()
        assertEquals("Added elsewhere", vm.texts().last())
        assertEquals(kept, vm.block(0).id)
        vm.close()
    }

    @Test fun `a change of another page reads nothing`() = runTest(dispatcher) {
        val vm = following()
        val before = reads()
        pageChanges.emit("p2")
        runCurrent()
        assertEquals(before, reads())
        vm.close()
    }

    @Test fun `any item change reads the page again as after a reconnect`() = runTest(dispatcher) {
        val vm = following()
        pages.put("p1", "Written while the socket was away")
        itemChanges.emit(Unit)
        runCurrent()
        assertEquals(listOf("Written while the socket was away"), vm.texts())
        vm.close()
    }

    @Test fun `the version this device wrote is not applied again`() = runTest(dispatcher) {
        val vm = following()
        typed(vm, 1, "Mine")
        assertEquals("NOW", vm.state.value.lastEditedAt)
        val before = reads()
        pageChanges.emit("p1")
        runCurrent()
        // The page was read, but its version is the one written here: the editor keeps what it shows.
        assertEquals(before + 1, reads())
        assertEquals("NOW", vm.state.value.lastEditedAt)
        assertEquals("Mine", vm.texts()[1])
        vm.close()
    }

    @Test fun `a page changed elsewhere after this device wrote it is applied`() = runTest(dispatcher) {
        val vm = following()
        typed(vm, 1, "Mine")
        pages.put("p1", pages.markdown.getValue("p1") + "\n\nTheirs")
        pageChanges.emit("p1")
        runCurrent()
        assertEquals("Theirs", vm.texts().last())
        assertEquals("2026-11-01T10:00:00Z", vm.state.value.lastEditedAt)
        vm.close()
    }

    @Test fun `a Journal period without a page shows the page another device created`() = runTest(dispatcher) {
        journal.onPeriod = { content(periodPage(it, markdown = null, itemId = null)) }
        val vm = following(NoteEditorSource.Journal(JournalPeriodKind.DAY, "2026-11-19"))
        assertEquals(listOf(""), vm.texts())
        pages.put("j1", "From the laptop")
        journal.onPeriod = { content(periodPage(it, markdown = "From the laptop", itemId = "j1")) }
        itemChanges.emit(Unit)
        runCurrent()
        assertEquals(listOf("From the laptop"), vm.texts())
        vm.close()
    }
}
