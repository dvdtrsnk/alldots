package cz.alldots.app.presentation

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

/** A note typed in at the moment a change of another device reaches it. */
@OptIn(ExperimentalCoroutinesApi::class)
class NoteEditorTogetherTest : NoteEditorTest() {
    private val changes = MutableSharedFlow<String>(extraBufferCapacity = 4)

    private fun TestScope.following() = NoteEditorViewModel(
        NoteEditorSource.Page("p1", titleEditable = true),
        pages,
        journal,
        NoteEditorSettings(saveDelayMillis = 700, now = { "NOW" }),
        changes,
    ).also { runCurrent() }

    private fun runs(text: String) = listOf(NoteEditorRun(text)).filter { text.isNotEmpty() }

    @Test fun `typing in the block Enter made lands in it after a line was added beside it elsewhere`() =
        runTest(dispatcher) {
            val vm = following()
            vm.onAction(NoteEditorAction.Enter(vm.block(3).id, 3))
            val made = vm.block(4).id
            vm.onAction(NoteEditorAction.SetRuns(made, runs("K"), from = emptyList()))
            settle()
            pages.put("p1", pages.markdown.getValue("p1").replace("- two", "- two\n- theirs"))
            changes.emit("p1")
            runCurrent()
            vm.onAction(NoteEditorAction.SetRuns(made, runs("KRTL"), from = runs("K")))
            settle()
            assertEquals(listOf("Plan", "First idea", "one", "two", "theirs", "KRTL"), vm.texts())
            vm.close()
        }

    @Test fun `typing held back keeps what reached its line from elsewhere meanwhile`() = runTest(dispatcher) {
        val vm = following()
        pages.put("p1", NOTE_PAGE.replace("- two", "- two B"))
        changes.emit("p1")
        runCurrent()
        vm.onAction(NoteEditorAction.SetRuns(vm.block(3).id, runs("two K"), from = runs("two")))
        assertEquals("two K B", vm.texts().last())
        vm.close()
    }

    @Test fun `a change told of while an edit waited is read after its write`() = runTest(dispatcher) {
        val vm = following()
        val hold = CompletableDeferred<Unit>()
        pages.replaceGate = hold
        typed(vm, 1, "Mine")
        pages.put("p1", pages.markdown.getValue("p1") + "\n- theirs")
        changes.emit("p1")
        runCurrent()
        hold.complete(Unit)
        settle()
        assertEquals(listOf("Plan", "Mine", "one", "two", "theirs"), vm.texts())
        vm.close()
    }

    @Test fun `the block typed in stays when a write was not taken and the page is read again`() = runTest(dispatcher) {
        val vm = following()
        val ids = vm.state.value.blocks.map { it.id }
        pages.put("p1", "$NOTE_PAGE\n- theirs")
        typed(vm, 3, "two and more")
        assertEquals(NoteEditorProblem.RELOADED, vm.state.value.problem)
        assertEquals(ids, vm.state.value.blocks.map { it.id }.take(4))
        vm.close()
    }

    @Test fun `what was typed after a write that was not taken stays and is written`() = runTest(dispatcher) {
        val vm = following()
        val hold = CompletableDeferred<Unit>()
        pages.replaceHold = hold
        typed(vm, 1, "Mine")
        val typedIn = vm.block(3).id
        vm.onAction(NoteEditorAction.SetRuns(typedIn, runs("two and typed since")))
        pages.put("p1", "$NOTE_PAGE\n- theirs")
        pages.replaceHold = null
        hold.complete(Unit)
        settle()
        assertEquals(listOf("two and typed since", "theirs"), vm.texts().takeLast(2))
        assertEquals(typedIn, vm.block(3).id)
        assertEquals("$NOTE_PAGE\n- theirs".replace("- two", "- two and typed since"), pages.markdown["p1"])
        vm.close()
    }
}
