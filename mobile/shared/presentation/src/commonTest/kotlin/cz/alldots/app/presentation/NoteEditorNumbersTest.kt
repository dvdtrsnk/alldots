package cz.alldots.app.presentation

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Lines that begin with a number in the open editor: in a text its owner keeps and in a page. */
@OptIn(ExperimentalCoroutinesApi::class)
class NoteEditorNumbersTest : NoteEditorTest() {
    private fun NoteEditorViewModel.types() = state.value.blocks.map { it.type }

    private fun List<NoteEditorEffect>.sent() = filterIsInstance<NoteEditorEffect.TextChanged>().map { it.markdown }

    /** Opens [text], types [typed] in its line [index] and answers what the owner is sent. */
    private fun TestScope.sentAfter(text: String, index: Int, typed: String): String {
        val vm = loaded(NoteEditorSource.Text(text))
        val received = effects(vm)
        settle()
        assertTrue(received.isEmpty(), text)
        vm.onAction(NoteEditorAction.SetRuns(vm.block(index).id, listOf(NoteEditorRun(typed)), appliesPrefix = true))
        val caret = vm.state.value.caret
        settle()
        assertEquals(NoteEditorBlockType.TEXT, vm.block(index).type, text)
        assertNull(caret, text)
        val sent = received.sent().single()
        val again = loaded(NoteEditorSource.Text(sent))
        assertEquals(vm.texts(), again.texts(), sent)
        assertEquals(vm.types(), again.types(), sent)
        vm.close()
        again.close()
        return sent
    }

    @Test fun `a date typed in a text its owner keeps is shown whole and sent as it was typed`() = runTest(dispatcher) {
        val vm = loaded(NoteEditorSource.Text("24. 11. 2026 zavolat"))
        assertEquals(listOf("24. 11. 2026 zavolat"), vm.texts())
        vm.close()

        assertEquals("24. 11. 2026 zavolat Evě", sentAfter("24. 11. 2026 zavolat", 0, "24. 11. 2026 zavolat Evě"))
        assertEquals(
            "1. milk\n\n1. 12. 2026 zavolat Evě",
            sentAfter("1. milk\n1. 12. 2026 zavolat", 1, "1. 12. 2026 zavolat Evě"),
        )
        assertEquals("1. milk\n\n1. 12. 2026!", sentAfter("1. milk\n\n1. 12. 2026", 1, "1. 12. 2026!"))
        assertEquals("5\\. patro!", sentAfter("5. patro", 0, "5. patro!"))
    }

    @Test fun `an undo over a change made elsewhere keeps the days as they were typed`() = runTest(dispatcher) {
        val cases = listOf("24. 11. 2026 zavolat" to "", "1. 12. 2026" to "1. milk\n\n")
        for ((date, above) in cases) {
            val vm = loaded(NoteEditorSource.Text("$above$date"))
            val received = effects(vm)
            typed(vm, vm.texts().lastIndex, "$date Evě")
            vm.onAction(NoteEditorAction.ShowText("$above$date Evě\n\nElsewhere"))
            runCurrent()

            vm.onAction(NoteEditorAction.Undo)
            settle()

            assertEquals(listOf(date, "Elsewhere"), vm.texts().takeLast(2))
            assertEquals(NoteEditorBlockType.TEXT, vm.types().last())
            assertEquals(listOf("$above$date Evě", "$above$date\n\nElsewhere"), received.sent())
            vm.close()
        }
    }

    @Test fun `a date in a page is written with its dot escaped`() = runTest(dispatcher) {
        pages.put("p1", "24. 11. 2026 zavolat")
        val vm = loaded()
        assertEquals(listOf("24. 11. 2026 zavolat"), vm.texts())
        typed(vm, 0, "24. 11. 2026 zavolat Evě")
        assertEquals("24\\. 11. 2026 zavolat Evě", pages.markdown["p1"])
        vm.close()
    }
}
