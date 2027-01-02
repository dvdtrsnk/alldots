package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** What the note editor does with a write that was merged or kept on the device, and with a page changed elsewhere. */
@OptIn(ExperimentalCoroutinesApi::class)
class NoteEditorOfflineTest : NoteEditorTest() {
    private val changes = MutableSharedFlow<String>(extraBufferCapacity = 8)

    private fun TestScope.following() = NoteEditorViewModel(
        NoteEditorSource.Page("p1", titleEditable = true),
        pages,
        journal,
        NoteEditorSettings(saveDelayMillis = 700, now = { "NOW" }),
        changes,
    ).also { runCurrent() }

    @Test fun `a merged write shows the merge in place and keeps the blocks it left unchanged`() = runTest(dispatcher) {
        val vm = loaded()
        val ids = vm.state.value.blocks.map { it.id }
        pages.writeAnswer = { _, markdown -> PageWrite.Merged("\"m1\"", "$markdown\n\nFrom the phone") }
        typed(vm, 1, "First idea, refined")
        assertEquals(listOf("Plan", "First idea, refined", "one", "two", "From the phone"), vm.texts())
        assertEquals(ids, vm.state.value.blocks.take(4).map { it.id })
        assertNull(vm.state.value.problem)
        assertFalse(vm.state.value.saving)
        assertEquals(1, pages.calls.count { it.startsWith("replace") })
    }

    @Test fun `the next write after a merge goes against the version and the text of the merge`() =
        runTest(dispatcher) {
            val vm = loaded()
            pages.writeAnswer = { _, markdown -> PageWrite.Merged("\"m1\"", "$markdown\n\nFrom the phone") }
            typed(vm, 1, "Second")
            pages.writeAnswer = { _, _ -> PageWrite.Saved("\"m2\"") }
            typed(vm, 1, "Third")
            assertEquals("replace p1 \"m1\"", pages.calls.last { it.startsWith("replace") })
            assertEquals("# Plan\n\nSecond\n\n- one\n- two\n\nFrom the phone", pages.bases.last())
        }

    @Test fun `every write names the text it was edited from`() = runTest(dispatcher) {
        val vm = loaded()
        typed(vm, 1, "Second")
        typed(vm, 1, "Third")
        assertEquals(listOf(NOTE_PAGE, "# Plan\n\nSecond\n\n- one\n- two"), pages.bases)
    }

    @Test fun `a change after a refused write is edited from the refused text and ends the banner`() =
        runTest(dispatcher) {
            val vm = loaded()
            pages.writeAnswer = { _, _ -> PageWrite.Refused(FailureKind.REJECTED) }
            typed(vm, 1, "Second")
            assertEquals(NoteEditorProblem.FAILED, vm.state.value.problem)
            assertEquals(FailureKind.REJECTED, vm.state.value.problemFailure)
            pages.writeAnswer = null
            typed(vm, 1, "Second and third")
            assertEquals(listOf(NOTE_PAGE, NOTE_PAGE.replace("First idea", "Second")), pages.bases)
            assertEquals(NOTE_PAGE.replace("First idea", "Second and third"), pages.markdown["p1"])
            assertNull(vm.state.value.problem)
            assertFalse(vm.state.value.saving)
        }

    @Test fun `taking a refused change back is written as the device still holds the refused text`() =
        runTest(dispatcher) {
            val vm = loaded()
            pages.writeAnswer = { _, _ -> PageWrite.Refused(FailureKind.REJECTED) }
            typed(vm, 1, "Second")
            pages.writeAnswer = null
            typed(vm, 1, "First idea")
            assertEquals(NOTE_PAGE.replace("First idea", "Second"), pages.bases.last())
            assertEquals(2, pages.calls.count { it.startsWith("replace") })
            assertNull(vm.state.value.problem)
        }

    @Test fun `a change typed while a merged write was under way is merged into it and written after the pause`() =
        runTest(dispatcher) {
            val vm = loaded()
            val gate = CompletableDeferred<Unit>()
            pages.replaceGate = gate
            pages.writeAnswer = { _, markdown -> PageWrite.Merged("\"m1\"", "$markdown\n\nFrom the phone") }
            typed(vm, 1, "Typed first")
            vm.onAction(NoteEditorAction.SetRuns(vm.block(3).id, listOf(NoteEditorRun("typed meanwhile"))))
            runCurrent()
            pages.replaceGate = null
            gate.complete(Unit)
            runCurrent()
            assertEquals(listOf("Plan", "Typed first", "one", "typed meanwhile", "From the phone"), vm.texts())
            assertTrue(vm.state.value.saving)
            pages.writeAnswer = null
            pages.put("p1", pages.markdown.getValue("p1"))
            settle()
            assertTrue(pages.calls.count { it.startsWith("replace") } >= 2)
        }

    @Test fun `a write kept on the device counts as saved and the next one goes against the version read`() =
        runTest(dispatcher) {
            val vm = loaded()
            pages.writeAnswer = { _, _ -> PageWrite.Kept }
            typed(vm, 1, "Offline")
            assertFalse(vm.state.value.saving)
            assertNull(vm.state.value.problem)
            assertEquals("NOW", vm.state.value.lastEditedAt)
            typed(vm, 1, "Offline again")
            val replaced = pages.calls.filter { it.startsWith("replace") }
            assertEquals(listOf("replace p1 \"v1\"", "replace p1 \"v1\""), replaced)
            assertEquals("# Plan\n\nOffline\n\n- one\n- two", pages.bases.last())
        }

    @Test fun `a page changed elsewhere is read again when its item is named`() = runTest(dispatcher) {
        val vm = following()
        pages.put("p1", "# Plan\n\nChanged on the Mac")
        changes.tryEmit("p1")
        runCurrent()
        assertEquals(listOf("Plan", "Changed on the Mac"), vm.texts())
    }

    @Test fun `a page read again keeps the ids of the blocks it holds unchanged`() = runTest(dispatcher) {
        val vm = following()
        val ids = vm.state.value.blocks.map { it.id }
        pages.put("p1", "$NOTE_PAGE\n\nAdded on the Mac")
        changes.tryEmit("p1")
        runCurrent()
        assertEquals(listOf("Plan", "First idea", "one", "two", "Added on the Mac"), vm.texts())
        assertEquals(ids, vm.state.value.blocks.take(ids.size).map { it.id })
    }

    @Test fun `a page read again as it is shown changes nothing`() = runTest(dispatcher) {
        val vm = following()
        val shown = vm.state.value
        changes.tryEmit("p1")
        runCurrent()
        assertEquals(shown, vm.state.value)
        assertEquals(2, pages.calls.count { it == "read p1" })
    }

    @Test fun `a change of another page is not read`() = runTest(dispatcher) {
        val vm = following()
        val before = pages.calls.size
        changes.tryEmit("p2")
        runCurrent()
        assertEquals(before, pages.calls.size)
        assertEquals(listOf("Plan", "First idea", "one", "two"), vm.texts())
    }

    @Test fun `a page waiting to write its change is not read again when it is named`() = runTest(dispatcher) {
        val vm = following()
        vm.onAction(NoteEditorAction.SetRuns(vm.block(1).id, listOf(NoteEditorRun("Waiting"))))
        runCurrent()
        pages.put("p1", "# Plan\n\nChanged on the Mac")
        val reads = pages.calls.count { it.startsWith("read") }
        changes.tryEmit("p1")
        runCurrent()
        assertEquals(reads, pages.calls.count { it.startsWith("read") })
        assertEquals("Waiting", vm.texts()[1])
    }

    @Test fun `a closed editor reads nothing when its page is named`() = runTest(dispatcher) {
        val vm = following()
        vm.close()
        val before = pages.calls.size
        changes.tryEmit("p1")
        runCurrent()
        assertEquals(before, pages.calls.size)
    }

    /** A page read after a write that neither the server nor the device took. */
    private class Reread(val name: String, val put: String?, val shown: List<String>, val writesItself: Boolean)

    @Test fun `a text that is only in the editor is merged into the page that is read again`() = runTest(dispatcher) {
        val rows = listOf(
            Reread("the same page", null, listOf("Plan", "Only here", "one", "two"), writesItself = false),
            Reread("another version", NOTE_PAGE, listOf("Plan", "Only here", "one", "two"), writesItself = true),
            Reread(
                "another block changed",
                NOTE_PAGE.replace("- two", "- two, from the phone"),
                listOf("Plan", "Only here", "one", "two, from the phone"),
                writesItself = true,
            ),
        )
        for (row in rows) {
            pages.put("p1", NOTE_PAGE)
            val vm = loaded()
            failedToType(vm, 1, "Only here")
            row.put?.let { pages.put("p1", it) }
            refresh(vm)
            assertEquals(row.shown, vm.texts(), row.name)
            pages.failing = null
            settle()
            val page = (row.put ?: NOTE_PAGE).replace("First idea", "Only here")
            assertEquals(if (row.writesItself) page else NOTE_PAGE, pages.markdown["p1"], row.name)
            vm.onAction(NoteEditorAction.Flush)
            runCurrent()
            assertEquals(page, pages.markdown["p1"], row.name)
            assertEquals(row.shown, vm.texts(), row.name)
            vm.close()
        }
    }

    @Test fun `a text typed on after a refused one and only in the editor is merged once`() = runTest(dispatcher) {
        val vm = loaded()
        pages.writeAnswer = { _, _ -> PageWrite.Refused(FailureKind.REJECTED) }
        typed(vm, 1, "First idea, refused")
        pages.writeAnswer = null
        failedToType(vm, 1, "First idea, refused and more")
        pages.put("p1", "# Plan\n\nFirst idea, refused\n\n- one\n- two, from the phone")
        refresh(vm)
        pages.failing = null
        settle()
        val both = "# Plan\n\nFirst idea, refused and more\n\n- one\n- two, from the phone"
        assertEquals(both, pages.markdown["p1"])
        assertEquals(listOf("Plan", "First idea, refused and more", "one", "two, from the phone"), vm.texts())
    }

    @Test fun `a text that is only in the editor outlasts two rereads while writes still fail`() = runTest(dispatcher) {
        val vm = loaded()
        failedToType(vm, 1, "Only here")
        pages.put("p1", NOTE_PAGE.replace("- two", "- two, changed"))
        refresh(vm)
        failedToType(vm, 1, "Only here and more")
        pages.put("p1", NOTE_PAGE.replace("- two", "- two, changed again"))
        refresh(vm)
        pages.failing = null
        vm.onAction(NoteEditorAction.Flush)
        runCurrent()
        assertEquals("# Plan\n\nOnly here and more\n\n- one\n- two, changed again", pages.markdown["p1"])
        assertEquals(listOf("Plan", "Only here and more", "one", "two, changed again"), vm.texts())
    }

    @Test fun `a Journal page that could not be created is merged with the one another device created`() =
        runTest(dispatcher) {
            val rows = mapOf(
                "not created" to suspend { RepositoryResult.Failure(FailureKind.UNAVAILABLE) },
                "created and not read" to suspend { content("j1") },
            )
            for ((name, creation) in rows) {
                pages.markdown.remove("j1")
                journal.onPeriod = { content(periodPage(it, markdown = null, itemId = null)) }
                journal.onEnsure = { creation() }
                val vm = loaded(NoteEditorSource.Journal(JournalPeriodKind.DAY, "2026-11-19"))
                pages.failing = "read j1"
                typed(vm, 0, "Mine")
                assertEquals(FailureKind.UNAVAILABLE, vm.state.value.problemFailure, name)
                pages.failing = null
                pages.put("j1", "From the laptop")
                journal.onPeriod = { content(periodPage(it, markdown = "From the laptop", itemId = "j1")) }
                refresh(vm)
                settle()
                assertEquals(setOf("Mine", "From the laptop"), vm.texts().toSet(), name)
                assertEquals(2, vm.texts().size, name)
                assertEquals(vm.texts().joinToString("\n\n"), pages.markdown["j1"], name)
                vm.close()
            }
        }

    @Test fun `a text whose last write failed otherwise gives way to the page that is read again`() =
        runTest(dispatcher) {
            for (wasUnavailable in listOf(false, true)) {
                pages.put("p1", NOTE_PAGE)
                val vm = loaded()
                if (wasUnavailable) failedToType(vm, 1, "Mine")
                pages.failing = null
                vm.onAction(NoteEditorAction.SetRuns(vm.block(1).id, listOf(NoteEditorRun("Mine and more"))))
                pages.signedIn = "other"
                settle()
                assertEquals(FailureKind.UNAUTHORIZED, vm.state.value.problemFailure, "$wasUnavailable")
                pages.signedIn = "me"
                val read = NOTE_PAGE.replace("- two", "- two, from the phone")
                pages.put("p1", read)
                refresh(vm)
                settle()
                val shown = listOf("Plan", "First idea", "one", "two, from the phone")
                assertEquals(shown, vm.texts(), "$wasUnavailable")
                assertEquals(read, pages.markdown["p1"], "$wasUnavailable")
                vm.close()
            }
        }

    /** Types [text] while neither the server nor the device takes what is written. */
    private fun TestScope.failedToType(vm: NoteEditorViewModel, index: Int, text: String) {
        pages.failing = "replace"
        typed(vm, index, text)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.problemFailure)
        assertFalse(vm.state.value.saving)
    }

    private fun TestScope.refresh(vm: NoteEditorViewModel) {
        vm.onAction(NoteEditorAction.Refresh)
        runCurrent()
    }
}
