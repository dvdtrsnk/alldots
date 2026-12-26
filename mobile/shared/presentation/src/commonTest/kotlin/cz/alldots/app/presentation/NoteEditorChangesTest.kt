package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.PageWrite
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * An open note read again after the server tells of a change: of its page, or of any item; a note kept as text shows
 * what its owner holds now.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class NoteEditorChangesTest : NoteEditorTest() {
    private val pageChanges = MutableSharedFlow<String>(extraBufferCapacity = 4)
    private val itemChanges = MutableSharedFlow<Unit>(extraBufferCapacity = 4)
    private val switched = SwitchedOff()

    private fun TestScope.following(source: NoteEditorSource = NoteEditorSource.Page("p1", titleEditable = true)) =
        NoteEditorViewModel(
            source,
            pages,
            journal,
            NoteEditorSettings(saveDelayMillis = 700, now = { "NOW" }),
            pageChanges,
            itemChanges,
            switched.flow,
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

    @Test fun `a page that could not be reached is read again after a reconnect`() = runTest(dispatcher) {
        pages.failing = "read"
        val vm = following()
        assertEquals(NoteEditorPhase.ERROR, vm.state.value.phase)
        pages.failing = null
        itemChanges.emit(Unit)
        runCurrent()
        assertEquals(NoteEditorPhase.CONTENT, vm.state.value.phase)
        assertEquals("Plan", vm.texts().first())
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

    @Test fun `a text whose write failed stays when a change was announced during the write`() =
        runTest(dispatcher) {
            val vm = following()
            val written = CompletableDeferred<Unit>()
            pages.replaceHold = written
            pages.failing = "replace"
            typed(vm, 1, "Mine")
            pages.put("p1", "$NOTE_PAGE\n\nTheirs")
            pageChanges.emit("p1")
            written.complete(Unit)
            runCurrent()
            assertEquals("Mine", vm.texts()[1])
            assertEquals(NoteEditorProblem.FAILED, vm.state.value.problem)
            vm.close()
        }

    @Test fun `what was typed during a refused write is merged into the page read for a change announced then`() =
        runTest(dispatcher) {
            val vm = following()
            val written = CompletableDeferred<Unit>()
            val refusedText = NOTE_PAGE.replace("First idea", "Mine")
            pages.replaceHold = written
            pages.writeAnswer = { _, _ -> PageWrite.Refused(FailureKind.REJECTED) }
            typed(vm, 1, "Mine")
            vm.onAction(NoteEditorAction.SetRuns(vm.block(1).id, listOf(NoteEditorRun("Mine and more"))))
            pages.kept["p1"] = "$refusedText\n\nTheirs"
            pages.put("p1", "$NOTE_PAGE\n\nTheirs")
            pageChanges.emit("p1")
            written.complete(Unit)
            runCurrent()
            assertEquals(listOf("Mine and more", "Theirs"), listOf(vm.texts()[1], vm.texts().last()))

            pages.writeAnswer = null
            settle()
            assertEquals("$refusedText\n\nTheirs".replace("Mine", "Mine and more"), pages.markdown["p1"])
            vm.close()
        }

    @Test fun `a page the server no longer has ends the screen when it is read again after a module went off`() =
        runTest(dispatcher) {
            val vm = following()
            val received = effects(vm)
            assertEquals(NoteEditorPhase.CONTENT, vm.state.value.phase)
            switched.switchOff(AppModuleKey.BOOKS)
            pages.gone += "p1"
            itemChanges.emit(Unit)
            runCurrent()
            assertEquals(NoteEditorState(), vm.state.value)
            assertEquals(listOf<NoteEditorEffect>(NoteEditorEffect.Close), received)
            assertTrue(vm.isClosed)
        }

    @Test fun `a page that is gone with no app module switched off was deleted and stays on screen`() =
        runTest(dispatcher) {
            val vm = following()
            val received = effects(vm)
            val before = vm.texts()
            pages.gone += "p1"
            itemChanges.emit(Unit)
            pageChanges.emit("p1")
            vm.onAction(NoteEditorAction.Refresh)
            runCurrent()
            assertEquals(NoteEditorPhase.CONTENT, vm.state.value.phase)
            assertEquals(before, vm.texts())
            assertTrue(received.isEmpty())
            assertTrue(!vm.isClosed)
            vm.close()
        }

    @Test fun `a page that is gone was deleted when only an app module that owns no database went off`() =
        runTest(dispatcher) {
            val vm = following()
            val received = effects(vm)
            val before = vm.texts()
            switched.switchOff(AppModuleKey.FINANCE)
            pages.gone += "p1"
            itemChanges.emit(Unit)
            runCurrent()
            assertEquals(NoteEditorPhase.CONTENT, vm.state.value.phase)
            assertEquals(before, vm.texts())
            assertTrue(received.isEmpty())
            assertTrue(!vm.isClosed)
            vm.close()
        }

    @Test fun `a page that is gone ignores an app module that was off when it opened until it goes on and off again`() =
        runTest(dispatcher) {
            switched.switchOff(AppModuleKey.MOVIES)
            val vm = following()
            val received = effects(vm)
            pages.gone += "p1"
            itemChanges.emit(Unit)
            runCurrent()
            assertEquals(NoteEditorPhase.CONTENT, vm.state.value.phase)
            assertTrue(received.isEmpty())
            switched.switchOn(AppModuleKey.MOVIES)
            runCurrent()
            itemChanges.emit(Unit)
            runCurrent()
            assertTrue(received.isEmpty())
            assertTrue(!vm.isClosed)
            switched.switchOff(AppModuleKey.MOVIES)
            runCurrent()
            itemChanges.emit(Unit)
            runCurrent()
            assertEquals(listOf<NoteEditorEffect>(NoteEditorEffect.Close), received)
        }

    @Test fun `a page that is first read after a module went off and is gone ends the screen without an error`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            pages.readGate = gate
            pages.infoGate = gate
            pages.gone += "p1"
            val vm = following()
            val received = effects(vm)
            val shown = mutableListOf<NoteEditorState>()
            backgroundScope.launch { vm.state.collect { shown += it } }
            runCurrent()
            switched.switchOff(AppModuleKey.BOOKS)
            runCurrent()
            assertTrue(received.isEmpty(), "nothing is sent before the read answers")
            gate.complete(Unit)
            runCurrent()
            assertEquals(NoteEditorState(), vm.state.value)
            assertEquals(listOf<NoteEditorEffect>(NoteEditorEffect.Close), received)
            assertTrue(vm.isClosed)
            assertTrue(shown.none { it.phase == NoteEditorPhase.ERROR || it.failure != null })
        }

    @Test fun `a page that is gone when it is tried again after a module went off ends the screen`() =
        runTest(dispatcher) {
            pages.failing = "read"
            val vm = following()
            val received = effects(vm)
            assertEquals(NoteEditorPhase.ERROR, vm.state.value.phase)
            switched.switchOff(AppModuleKey.BOOKS)
            runCurrent()
            assertTrue(received.isEmpty())
            pages.failing = null
            pages.gone += "p1"
            vm.onAction(NoteEditorAction.Retry)
            runCurrent()
            assertEquals(NoteEditorState(), vm.state.value)
            assertEquals(listOf<NoteEditorEffect>(NoteEditorEffect.Close), received)
        }

    @Test fun `a page that is gone when it is first read with no module switched off shows the failure`() =
        runTest(dispatcher) {
            pages.gone += "p1"
            val vm = following()
            val received = effects(vm)
            assertEquals(NoteEditorPhase.ERROR, vm.state.value.phase)
            assertEquals(FailureKind.NOT_FOUND, vm.state.value.failure)
            assertTrue(received.isEmpty())
            vm.close()
        }

    @Test fun `a change of the page shown that finds it gone ends the screen once`() = runTest(dispatcher) {
        val vm = following()
        val received = effects(vm)
        switched.switchOff(AppModuleKey.BOOKS)
        pages.gone += "p1"
        pageChanges.emit("p1")
        itemChanges.emit(Unit)
        runCurrent()
        itemChanges.emit(Unit)
        vm.onAction(NoteEditorAction.Refresh)
        runCurrent()
        assertEquals(listOf<NoteEditorEffect>(NoteEditorEffect.Close), received)
        assertEquals(NoteEditorState(), vm.state.value)
    }

    @Test fun `a page that fails to be read for another reason stays on screen`() = runTest(dispatcher) {
        val vm = following()
        val received = effects(vm)
        val before = vm.texts()
        pages.failing = "info"
        itemChanges.emit(Unit)
        runCurrent()
        assertEquals(NoteEditorPhase.CONTENT, vm.state.value.phase)
        assertEquals(before, vm.texts())
        assertTrue(received.isEmpty())
        assertTrue(!vm.isClosed)
        vm.close()
    }

    @Test fun `a page gone for the server that was typed in meanwhile does not end the screen`() = runTest(dispatcher) {
        val vm = following()
        val received = effects(vm)
        val gate = CompletableDeferred<Unit>()
        pages.infoGate = gate
        switched.switchOff(AppModuleKey.BOOKS)
        pages.gone += "p1"
        itemChanges.emit(Unit)
        runCurrent()
        typed(vm, 1, "Mine")
        gate.complete(Unit)
        runCurrent()
        assertTrue(received.isEmpty())
        assertEquals("Mine", vm.texts()[1])
        assertTrue(!vm.isClosed)
        vm.close()
    }

    @Test fun `a Journal period that cannot be found is not a page gone and stays on screen`() = runTest(dispatcher) {
        val vm = following(NoteEditorSource.Journal(JournalPeriodKind.DAY, "2026-11-19"))
        val received = effects(vm)
        journal.onPeriod = { failure(FailureKind.NOT_FOUND) }
        itemChanges.emit(Unit)
        runCurrent()
        assertEquals(NoteEditorPhase.CONTENT, vm.state.value.phase)
        assertTrue(received.isEmpty())
        assertTrue(!vm.isClosed)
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

    @Test fun `text its owner now holds is shown in place`() = runTest(dispatcher) {
        val vm = loaded(NoteEditorSource.Text("Note 77\n\nSecond"))
        val kept = vm.block(1).id
        val received = effects(vm)
        vm.onAction(NoteEditorAction.ShowText("Note 78\n\nSecond"))
        settle()
        assertEquals(listOf("Note 78", "Second"), vm.texts())
        assertEquals(kept, vm.block(1).id)
        // What the owner handed over is not handed back to it.
        assertTrue(received.isEmpty())
        vm.close()
    }

    @Test fun `text handed to the owner and echoed back changes nothing`() = runTest(dispatcher) {
        val vm = loaded(NoteEditorSource.Text("Note"))
        val received = effects(vm)
        typed(vm, 0, "Mine")
        val handed = (received.single() as NoteEditorEffect.TextChanged).markdown
        val shown = vm.state.value.blocks
        vm.onAction(NoteEditorAction.ShowText(handed))
        runCurrent()
        assertEquals(shown, vm.state.value.blocks)
        vm.close()
    }

    @Test fun `text of the owner waits behind a change not handed to it yet`() = runTest(dispatcher) {
        val vm = loaded(NoteEditorSource.Text("Note"))
        val received = effects(vm)
        vm.onAction(NoteEditorAction.SetRuns(vm.block(0).id, listOf(NoteEditorRun("Typed"))))
        vm.onAction(NoteEditorAction.ShowText("Theirs"))
        settle()
        assertEquals(listOf("Typed"), vm.texts())
        assertEquals("Typed", (received.single() as NoteEditorEffect.TextChanged).markdown)
        vm.close()
    }

    @Test fun `a change of a text names the owner's text it was typed over when the owner has another one`() =
        runTest(dispatcher) {
            // The owner's text as it is stored, which the editor writes in another form.
            val opened = "Note\n\n\n\nSecond"
            val vm = loaded(NoteEditorSource.Text(opened))
            val received = effects(vm)
            fun change(text: String, vararg owners: String) {
                received.clear()
                vm.onAction(NoteEditorAction.SetRuns(vm.block(0).id, listOf(NoteEditorRun(text))))
                owners.forEach { vm.onAction(NoteEditorAction.ShowText(it)) }
                settle()
            }
            fun shown() = (received.single() as NoteEditorEffect.TextChanged).shown

            change("Mine")
            assertNull(shown())
            val handed = (received.single() as NoteEditorEffect.TextChanged).markdown
            vm.onAction(NoteEditorAction.ShowText(handed))
            change("Mine again", "Eva's", "Eva's too")
            assertEquals(handed, shown())
            change("Last")
            assertNull(shown())
            vm.close()

            val again = loaded(NoteEditorSource.Text(opened))
            val texts = effects(again)
            again.onAction(NoteEditorAction.SetRuns(again.block(0).id, listOf(NoteEditorRun("Mine"))))
            again.onAction(NoteEditorAction.ShowText("Eva's"))
            settle()
            assertEquals(opened, (texts.single() as NoteEditorEffect.TextChanged).shown)
            again.close()
        }

    @Test fun `text of the owner leaves a page alone`() = runTest(dispatcher) {
        val vm = following()
        val before = vm.texts()
        vm.onAction(NoteEditorAction.ShowText("Elsewhere"))
        runCurrent()
        assertEquals(before, vm.texts())
        vm.close()
    }
}
