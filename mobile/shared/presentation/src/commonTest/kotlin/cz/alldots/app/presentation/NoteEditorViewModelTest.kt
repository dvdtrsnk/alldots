package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.JournalPeriodType
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempChangeKind
import cz.alldots.app.domain.SempChangeMarks
import cz.alldots.app.domain.SempReview
import cz.alldots.app.domain.SempReviewMark
import cz.alldots.app.domain.SempReviewSegment
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.note.NOTE_MAX_INDENT
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

internal const val NOTE_PAGE = "# Plan\n\nFirst idea\n\n- one\n- two"

/** A note editor over [pages] and [journal], with the page [NOTE_PAGE] as `p1`, a pause of 700 ms and a fixed clock. */
@OptIn(ExperimentalCoroutinesApi::class)
abstract class NoteEditorTest : MainDispatcherTest() {
    protected val pages = FakeNotePages().apply { put("p1", NOTE_PAGE) }
    protected val journal = FakeJournalRepository()

    protected fun viewModel(source: NoteEditorSource = NoteEditorSource.Page("p1", titleEditable = true)) =
        NoteEditorViewModel(source, pages, journal, NoteEditorSettings(saveDelayMillis = 700, now = { "NOW" }))

    protected fun TestScope.loaded(source: NoteEditorSource = NoteEditorSource.Page("p1", titleEditable = true)) =
        viewModel(source).also { runCurrent() }

    protected fun TestScope.effects(vm: NoteEditorViewModel): MutableList<NoteEditorEffect> {
        val received = mutableListOf<NoteEditorEffect>()
        backgroundScope.launch { vm.effects.collect { received += it } }
        runCurrent()
        return received
    }

    protected fun NoteEditorViewModel.block(index: Int) = state.value.blocks[index]

    protected fun NoteEditorViewModel.texts() =
        state.value.blocks.map { block -> block.runs.joinToString("") { it.text } }

    protected fun TestScope.typed(vm: NoteEditorViewModel, index: Int, text: String) {
        vm.onAction(NoteEditorAction.SetRuns(vm.block(index).id, listOf(NoteEditorRun(text))))
        settle()
    }

    /** Lets the pause pass and every write finish. */
    protected fun TestScope.settle() {
        advanceTimeBy(701)
        runCurrent()
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class NoteEditorViewModelTest : NoteEditorTest() {

    @Test fun `a page shows its title and blocks with drawn markers and reading writes nothing`() =
        runTest(dispatcher) {
            val vm = viewModel()
            assertEquals(NoteEditorPhase.LOADING, vm.state.value.phase)
            runCurrent()
            val state = vm.state.value
            assertEquals(NoteEditorPhase.CONTENT, state.phase)
            assertEquals("Title of p1", state.title)
            assertEquals("2026-11-01T10:00:00Z", state.lastEditedAt)
            assertEquals(
                listOf(
                    NoteEditorBlockType.H1,
                    NoteEditorBlockType.TEXT,
                    NoteEditorBlockType.BULLET,
                    NoteEditorBlockType.BULLET,
                ),
                state.blocks.map { it.type },
            )
            assertEquals(
                listOf(null, null, NoteEditorMarker.Bullet(0), NoteEditorMarker.Bullet(0)),
                state.blocks.map { it.marker },
            )
            assertEquals(5, state.wordCount)
            assertEquals(NOTE_MAX_INDENT, state.maxIndent)
            advanceTimeBy(5_000)
            assertEquals(listOf("info p1", "read p1"), pages.calls)
            vm.close()
        }

    @Test fun `a failed read is an error and retry reads again`() = runTest(dispatcher) {
        pages.failing = "info"
        val vm = loaded()
        assertEquals(NoteEditorPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)
        pages.failing = null
        vm.onAction(NoteEditorAction.Retry)
        runCurrent()
        assertEquals(NoteEditorPhase.CONTENT, vm.state.value.phase)
        vm.close()
    }

    @Test fun `typing is written once after the pause against the version it read`() = runTest(dispatcher) {
        val vm = loaded()
        vm.onAction(NoteEditorAction.SetRuns(vm.block(1).id, listOf(NoteEditorRun("First"))))
        vm.onAction(NoteEditorAction.SetRuns(vm.block(1).id, listOf(NoteEditorRun("First draft"))))
        assertTrue(vm.state.value.saving)
        advanceTimeBy(500)
        runCurrent()
        assertFalse(pages.calls.any { it.startsWith("replace") })
        advanceTimeBy(201)
        runCurrent()
        assertEquals(1, pages.calls.count { it.startsWith("replace") })
        assertEquals(NOTE_PAGE.replace("First idea", "First draft"), pages.markdown["p1"])
        assertFalse(vm.state.value.saving)
        assertEquals("NOW", vm.state.value.lastEditedAt)
        typed(vm, 1, "Second draft")
        assertEquals(NOTE_PAGE.replace("First idea", "Second draft"), pages.markdown["p1"])
        vm.close()
    }

    @Test fun `typing while a write is under way keeps the version that write made`() = runTest(dispatcher) {
        val vm = loaded()
        val gate = CompletableDeferred<Unit>()
        pages.replaceGate = gate
        typed(vm, 1, "Sent")
        vm.onAction(NoteEditorAction.SetRuns(vm.block(1).id, listOf(NoteEditorRun("Sent and more"))))
        runCurrent()
        pages.replaceGate = null
        gate.complete(Unit)
        settle()
        assertNull(vm.state.value.problem)
        assertEquals(NOTE_PAGE.replace("First idea", "Sent and more"), pages.markdown["p1"])
        vm.close()
    }

    @Test fun `a page changed elsewhere is read again and nothing is written over it`() = runTest(dispatcher) {
        val vm = loaded()
        pages.put("p1", "Written on the phone")
        typed(vm, 1, "Mine")
        assertEquals("Written on the phone", pages.markdown["p1"])
        assertEquals(listOf("Written on the phone"), vm.texts())
        assertEquals(NoteEditorProblem.RELOADED, vm.state.value.problem)
        assertNull(vm.state.value.caret)
        vm.onAction(NoteEditorAction.DismissProblem)
        assertNull(vm.state.value.problem)
        vm.close()
    }

    @Test fun `a page shown again reads what changed in it without loading`() = runTest(dispatcher) {
        val vm = loaded()
        pages.put("p1", "Renamed elsewhere")
        vm.onAction(NoteEditorAction.Refresh)
        assertEquals(NoteEditorPhase.CONTENT, vm.state.value.phase)
        runCurrent()
        assertEquals(listOf("Renamed elsewhere"), vm.texts())
        assertNull(vm.state.value.problem)
        vm.close()
    }

    @Test fun `a page waiting to write its change is not read again`() = runTest(dispatcher) {
        val vm = loaded()
        vm.onAction(NoteEditorAction.SetRuns(vm.block(1).id, listOf(NoteEditorRun("Mine"))))
        pages.put("p1", "Elsewhere")
        vm.onAction(NoteEditorAction.Refresh)
        runCurrent()
        assertEquals("Mine", vm.texts()[1])
        vm.close()
    }

    @Test fun `a failed write is reported and the next change writes it again`() = runTest(dispatcher) {
        val vm = loaded()
        pages.failing = "replace"
        typed(vm, 1, "Lost?")
        assertEquals(NoteEditorProblem.FAILED, vm.state.value.problem)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.problemFailure)
        assertEquals(NOTE_PAGE, pages.markdown["p1"])
        pages.failing = null
        typed(vm, 1, "Kept")
        assertEquals(NOTE_PAGE.replace("First idea", "Kept"), pages.markdown["p1"])
        vm.close()
    }

    @Test fun `flush writes a waiting change at once`() = runTest(dispatcher) {
        val vm = loaded()
        vm.onAction(NoteEditorAction.SetRuns(vm.block(1).id, listOf(NoteEditorRun("Now"))))
        vm.onAction(NoteEditorAction.Flush)
        runCurrent()
        assertEquals(NOTE_PAGE.replace("First idea", "Now"), pages.markdown["p1"])
        vm.close()
    }

    @Test fun `a change still waiting for its pause is written when the editor closes`() = runTest(dispatcher) {
        val vm = loaded()
        vm.onAction(NoteEditorAction.Delete(listOf(vm.block(1).id)))
        advanceTimeBy(100)
        vm.close()
        runCurrent()
        assertEquals("# Plan\n\n- one\n- two", pages.markdown["p1"])
    }

    @Test fun `a write still on its way when the editor closes reaches the page`() = runTest(dispatcher) {
        val vm = loaded()
        val hold = CompletableDeferred<Unit>()
        pages.replaceHold = hold
        vm.onAction(NoteEditorAction.SetType(listOf(vm.block(2).id), NoteEditorBlockType.TODO))
        vm.onAction(NoteEditorAction.ToggleDone(vm.block(2).id))
        vm.onAction(NoteEditorAction.Flush)
        runCurrent()
        vm.close()
        hold.complete(Unit)
        runCurrent()
        assertEquals("# Plan\n\nFirst idea\n\n- [x] one\n- two", pages.markdown["p1"])
        assertEquals(1, pages.calls.count { it.startsWith("replace") })
    }

    @Test fun `a read again that answers after a newer write is not shown`() = runTest(dispatcher) {
        val vm = loaded()
        val gate = CompletableDeferred<Unit>()
        pages.readGate = gate
        vm.onAction(NoteEditorAction.Refresh)
        runCurrent()
        pages.readGate = null
        typed(vm, 1, "Mine")
        assertEquals(NOTE_PAGE.replace("First idea", "Mine"), pages.markdown["p1"])
        gate.complete(Unit)
        runCurrent()
        assertEquals("Mine", vm.texts()[1])
        typed(vm, 1, "Mine again")
        assertNull(vm.state.value.problem)
        assertEquals(NOTE_PAGE.replace("First idea", "Mine again"), pages.markdown["p1"])
        vm.close()
    }

    @Test fun `a block keeps what this app cannot show when another block is edited`() = runTest(dispatcher) {
        val teal = "Mind the <span data-color=\"teal\">teal</span> note"
        pages.put("p1", "$teal\n\nSecond")
        val vm = loaded()
        typed(vm, 1, "Second edited")
        assertEquals("$teal\n\nSecond edited", pages.markdown["p1"])
        vm.close()
    }

    @Test fun `a change that waited is written for the account it was typed for`() = runTest(dispatcher) {
        val vm = loaded()
        val first = CompletableDeferred<Unit>().also { pages.replaceHold = it }
        typed(vm, 1, "First")
        vm.onAction(NoteEditorAction.SetRuns(vm.block(1).id, listOf(NoteEditorRun("Second"))))
        vm.close()
        pages.signedIn = "other"
        first.complete(Unit)
        settle()
        assertEquals(listOf<String?>("me", "me"), pages.authors)
    }

    @Test fun `a Journal period gets no page once another account is signed in`() = runTest(dispatcher) {
        journal.onPeriod = { content(periodPage(it, markdown = null, itemId = null)) }
        val vm = loaded(NoteEditorSource.Journal(JournalPeriodKind.DAY, "2026-11-19"))
        vm.onAction(NoteEditorAction.SetRuns(vm.block(0).id, listOf(NoteEditorRun("Mine"))))
        pages.signedIn = "other"
        settle()
        assertEquals(emptyList(), journal.ensureCalls)
        assertEquals(emptyList(), pages.authors)
        assertEquals(FailureKind.UNAUTHORIZED, vm.state.value.problemFailure)
        assertFalse(vm.state.value.saving)
        vm.close()
    }

    @Test fun `an editor still open after a new sign-in writes nothing`() = runTest(dispatcher) {
        val vm = loaded()
        typed(vm, 1, "First")
        pages.signedIn = "me again"
        typed(vm, 1, "Second")
        assertEquals(listOf<String?>("me", "me"), pages.authors)
        assertEquals(NOTE_PAGE.replace("First idea", "First"), pages.markdown["p1"])
        assertEquals(FailureKind.UNAUTHORIZED, vm.state.value.problemFailure)
        vm.close()
    }

    @Test fun `a text that was not written stays its author's whoever types on`() = runTest(dispatcher) {
        val vm = loaded()
        pages.failing = "replace"
        typed(vm, 1, "First")
        pages.signedIn = "other"
        typed(vm, 1, "First and more")
        assertEquals(listOf<String?>("me", "me"), pages.authors)
        vm.close()
    }

    @Test fun `a title that waited is not given for another account`() = runTest(dispatcher) {
        val vm = loaded()
        val first = CompletableDeferred<Unit>().also { pages.renameGate = it }
        vm.onAction(NoteEditorAction.SetTitle("First"))
        vm.onAction(NoteEditorAction.SetTitle("Second"))
        runCurrent()
        vm.close()
        pages.signedIn = "other"
        first.complete(Unit)
        runCurrent()
        assertEquals(listOf("rename p1 First"), pages.calls.filter { it.startsWith("rename") })
    }

    @Test fun `a Journal period without a page is created only by its first change`() = runTest(dispatcher) {
        journal.onPeriod = { content(periodPage(it, markdown = null, itemId = null)) }
        journal.onEnsure = {
            pages.put("j1", "")
            content("j1")
        }
        val source = NoteEditorSource.Journal(JournalPeriodKind.DAY, "2026-11-19")
        val vm = loaded(source)
        assertEquals(listOf(NoteEditorBlockType.TEXT), vm.state.value.blocks.map { it.type })
        advanceTimeBy(5_000)
        assertTrue(journal.ensureCalls.isEmpty())
        typed(vm, 0, "Dear diary")
        assertEquals(JournalPeriodType.DAY, journal.ensureCalls.single().type)
        assertEquals("Dear diary", pages.markdown["j1"])
        vm.close()
    }

    @Test fun `what was typed is merged into a Journal page another device created meanwhile`() = runTest(dispatcher) {
        journal.onPeriod = { content(periodPage(it, markdown = null, itemId = null)) }
        journal.onEnsure = {
            pages.put("j1", "From the laptop")
            content("j1")
        }
        val vm = loaded(NoteEditorSource.Journal(JournalPeriodKind.DAY, "2026-11-19"))
        typed(vm, 0, "Mine")
        assertEquals(listOf("Mine", "From the laptop"), vm.texts())
        assertEquals("From the laptop", pages.markdown["j1"])
        assertNull(vm.state.value.problem)
        settle()
        assertEquals("Mine\n\nFrom the laptop", pages.markdown["j1"])
        assertNull(vm.state.value.problem)
        vm.close()
    }

    @Test fun `kept text is handed to its owner after the pause and not on opening`() = runTest(dispatcher) {
        val vm = loaded(NoteEditorSource.Text("Buy **milk**"))
        val received = effects(vm)
        advanceTimeBy(5_000)
        assertTrue(received.isEmpty())
        vm.onAction(NoteEditorAction.Enter(vm.block(0).id, 12))
        settle()
        val changed = received.single() as NoteEditorEffect.TextChanged
        assertTrue(changed.markdown.startsWith("Buy **milk**\n\n"))
        assertEquals(2, vm.state.value.blocks.size)
        assertTrue(pages.calls.isEmpty())
        vm.close()
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class NoteEditorReviewTest : NoteEditorTest() {
    private val marks = SempChangeMarks()

    private fun review(added: String) = SempReview(
        "p1",
        "d1",
        "pages",
        Tenant.Personal,
        "Plan",
        SempChangeKind.UPDATED,
        revertible = true,
        revertedAt = null,
        properties = emptyList(),
        segments = listOf(SempReviewSegment(SempReviewMark.ADDED, added)),
    )

    private fun TestScope.editor() = NoteEditorViewModel(
        NoteEditorSource.Page("p1", titleEditable = true),
        pages,
        journal,
        NoteEditorSettings(saveDelayMillis = 700, now = { "NOW" }),
        changeMarks = marks,
    ).also { runCurrent() }

    private fun TestScope.marked(added: String = "new line"): NoteEditorViewModel {
        val vm = editor()
        marks.show("a1", "p1")
        marks.loaded(marks.current.value!!, review(added))
        runCurrent()
        return vm
    }

    private fun NoteEditorViewModel.added() =
        state.value.blocks.filter { it.id in state.value.review!!.added }
            .map { block -> block.runs.joinToString("") { it.text } }

    @Test fun `marks that came before the reread find their blocks after it`() = runTest(dispatcher) {
        pages.put("p1", "kept")
        val vm = marked()
        assertEquals(emptyList(), vm.added())

        pages.put("p1", "kept\n\nnew line")
        vm.onAction(NoteEditorAction.Refresh)
        runCurrent()

        assertEquals(listOf("new line"), vm.added())
        vm.close()
    }

    @Test fun `a marked block keeps its mark while it is rewritten`() = runTest(dispatcher) {
        pages.put("p1", "kept\n\nnew line")
        val vm = marked()

        typed(vm, 1, "rewritten")

        assertEquals(listOf("rewritten"), vm.added())
        marks.end()
        runCurrent()
        assertNull(vm.state.value.review)
        vm.close()
    }

    @Test fun `a page changed while it was marked shows its new text once the marks end`() = runTest(dispatcher) {
        pages.put("p1", "kept\n\nnew line")
        val vm = marked()
        pages.put("p1", "kept")

        marks.end()
        runCurrent()

        assertEquals(listOf("kept"), vm.texts())
        vm.close()
    }

    @Test fun `closing the marked page ends the marks even before they were read`() = runTest(dispatcher) {
        pages.put("p1", "kept")
        val vm = NoteEditorViewModel(
            NoteEditorSource.Page("p1", titleEditable = true),
            pages,
            journal,
            NoteEditorSettings(),
            changeMarks = marks,
        )
        runCurrent()
        marks.show("a1", "p1")
        runCurrent()

        vm.close()
        runCurrent()

        assertNull(marks.current.value)
    }

    @Test fun `marks asked for after those the closed editor drew stay`() = runTest(dispatcher) {
        pages.put("p1", "kept")
        val vm = marked()

        marks.show("a2", "p1")
        runCurrent()
        vm.close()
        runCurrent()

        assertEquals("a2", marks.current.value?.messageId)
    }

    @Test fun `marks end with the last editor that shows them`() = runTest(dispatcher) {
        pages.put("p1", "kept")
        val first = marked()
        val second = editor()

        first.close()
        marks.closed("p1")
        runCurrent()
        assertEquals("a1", marks.current.value?.messageId)

        second.close()
        runCurrent()
        assertNull(marks.current.value)
    }

    @Test fun `a change written after its editor closed does not keep the marks`() = runTest(dispatcher) {
        pages.put("p1", "kept")
        val first = marked()
        val second = editor()
        val hold = CompletableDeferred<Unit>()
        pages.replaceHold = hold
        first.onAction(NoteEditorAction.SetRuns(first.block(0).id, listOf(NoteEditorRun("mine"))))

        first.close()
        runCurrent()
        hold.complete(Unit)
        runCurrent()
        assertEquals("mine", pages.markdown["p1"])
        second.close()
        runCurrent()

        assertNull(marks.current.value)
    }

    @Test fun `the path of a page that could not be read is unknown`() = runTest(dispatcher) {
        val factory = NoteEditorViewModelFactory(pages, journal)
        assertEquals(emptyList(), factory.pagePath("p1"))

        pages.failing = "info"

        assertNull(factory.pagePath("p1"))
    }
}

/** A day of the Journal that two devices write on at once: this one types while the other one's page is found. */
@OptIn(ExperimentalCoroutinesApi::class)
class NoteEditorJournalDayTest : NoteEditorTest() {
    private class Found(val name: String, val typed: List<String>, val page: String, val end: String)

    private val twoLines = listOf(
        Found("two lines each", listOf("A", "B"), "C\n\nD", "A\n\nB\n\nC\n\nD"),
        Found("the second typed line", listOf("A", "B"), "B", "A\n\nB"),
        Found("the typed line is the second", listOf("B"), "A\n\nB", "B\n\nA"),
    )

    @Test fun `a day ends with what was typed and with the page that was found`() = runTest(dispatcher) {
        val rows = listOf(
            Found("another text", listOf("Mine"), "From the laptop", "Mine\n\nFrom the laptop"),
            Found("a blank page", listOf("Mine"), "", "Mine"),
            Found("the same words", listOf("Mine"), "Mine", "Mine"),
            Found("the same words and a block more", listOf("Mine"), "Mine\n\nMore", "Mine\n\nMore"),
            Found("written on", listOf("Call Petr"), "Call Petr today", "Call Petr\n\nCall Petr today"),
            Found("headings", listOf("Mine"), "# Plan\n\n## Notes", "Mine\n\n# Plan\n\n## Notes"),
            Found(
                "the typed line twice",
                listOf("Milk"),
                "# Home\n\nMilk\n\n# Work\n\nMilk",
                "Milk\n\n# Home\n\n# Work\n\nMilk",
            ),
        ) + twoLines
        for (row in rows) {
            val vm = emptyDay()
            journal.onEnsure = { found(row.page) }
            type(vm, row.typed)
            settle()
            settle()
            assertEquals(row.end, pages.markdown["j1"], row.name)
            assertNull(vm.state.value.problem, row.name)
            assertFalse(vm.state.value.saving, row.name)
            vm.close()
        }
    }

    @Test fun `a text only in the editor is merged into its day's page that is read again`() = runTest(dispatcher) {
        val rows = twoLines + Found("a blank page", listOf("A", "B"), "", "A\n\nB")
        for (isCreated in listOf(false, true)) {
            for (row in rows) {
                val name = "${row.name}, created $isCreated"
                val vm = if (isCreated) blankDay() else emptyDay()
                journal.onEnsure = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
                pages.failing = "replace"
                type(vm, row.typed)
                settle()
                assertEquals(FailureKind.UNAVAILABLE, vm.state.value.problemFailure, name)
                pages.failing = null
                found(row.page)
                journal.onPeriod = { content(periodPage(it, markdown = row.page, itemId = "j1")) }
                vm.onAction(NoteEditorAction.Refresh)
                settle()
                settle()
                assertEquals(row.end, pages.markdown["j1"], name)
                vm.close()
            }
        }
    }

    @Test fun `a refused text of a blank day that was typed on is on the page once`() = runTest(dispatcher) {
        val vm = blankDay()
        pages.writeAnswer = { _, _ -> PageWrite.Refused(FailureKind.REJECTED) }
        type(vm, listOf("A", "B"))
        settle()
        pages.writeAnswer = null
        pages.failing = "replace"
        type(vm, listOf("A, more"))
        settle()
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.problemFailure)
        pages.failing = null
        found("A\n\nB\n\nFrom the laptop")
        vm.onAction(NoteEditorAction.Refresh)
        settle()
        assertEquals("A, more\n\nB\n\nFrom the laptop", pages.markdown["j1"])
        vm.close()
    }

    @Test fun `what is typed while the page is created and after the merge is shown stays`() = runTest(dispatcher) {
        val vm = emptyDay()
        val gate = CompletableDeferred<Unit>()
        journal.onEnsure = {
            gate.await()
            found("From the laptop")
        }
        type(vm, listOf("Mine"))
        settle()
        type(vm, listOf("Mine, more"))
        val typedBlock = vm.block(0).id
        gate.complete(Unit)
        runCurrent()
        assertEquals(typedBlock, vm.block(0).id)
        assertEquals(listOf("Mine, more", "From the laptop"), vm.texts())
        type(vm, listOf("Mine, more and more"))
        settle()
        assertEquals("Mine, more and more\n\nFrom the laptop", pages.markdown["j1"])
        assertEquals(listOf("Mine, more and more", "From the laptop"), vm.texts())
        vm.close()
    }

    @Test fun `an editor that closes leaves both texts on the page its write found`() = runTest(dispatcher) {
        for (isMergeShown in listOf(false, true)) {
            val vm = emptyDay()
            journal.onEnsure = { found("From the laptop") }
            type(vm, listOf("Mine"))
            if (isMergeShown) settle()
            assertEquals("From the laptop".takeIf { isMergeShown }, pages.markdown["j1"])
            vm.close()
            runCurrent()
            assertEquals("Mine\n\nFrom the laptop", pages.markdown["j1"], "merge shown $isMergeShown")
        }
    }

    @Test fun `a subpage asked for on a day that has a page is not made and it is told`() = runTest(dispatcher) {
        for (typed in listOf(emptyList(), listOf("Mine"))) {
            val vm = emptyDay()
            pages.calls.clear()
            journal.onEnsure = { found("From the laptop") }
            type(vm, typed)
            vm.onAction(NoteEditorAction.MakeSubpage(vm.block(0).id))
            runCurrent()
            assertEquals(NoteEditorProblem.RELOADED, vm.state.value.problem, "$typed")
            assertEquals(typed + "From the laptop", vm.texts(), "$typed")
            settle()
            assertEquals((typed + "From the laptop").joinToString("\n\n"), pages.markdown["j1"], "$typed")
            assertEquals(typed.size, pages.calls.count { it.startsWith("replace") }, "$typed")
            assertFalse(pages.calls.any { it.startsWith("subpage") }, "$typed")
            assertEquals(NoteEditorProblem.RELOADED, vm.state.value.problem, "$typed")
            vm.close()
        }
    }

    /** A day nobody wrote on, which has no page. */
    private fun TestScope.emptyDay(): NoteEditorViewModel {
        pages.markdown.remove("j1")
        journal.onPeriod = { content(periodPage(it, markdown = null, itemId = null)) }
        return loaded(NoteEditorSource.Journal(JournalPeriodKind.DAY, "2026-11-19"))
    }

    /** A day whose page is there and blank. */
    private fun TestScope.blankDay(): NoteEditorViewModel {
        pages.put("j1", "")
        journal.onPeriod = { content(periodPage(it, markdown = "", itemId = "j1")) }
        return loaded(NoteEditorSource.Journal(JournalPeriodKind.DAY, "2026-11-19"))
    }

    /** The other device's page of the day, which holds [page]. */
    private fun found(page: String): RepositoryResult<String> {
        pages.put("j1", page)
        return content("j1")
    }

    /** Types [lines] from the first block on, each but the first into a new one, before the pause ends. */
    private fun type(vm: NoteEditorViewModel, lines: List<String>) = lines.forEachIndexed { index, line ->
        if (index > 0) vm.onAction(NoteEditorAction.Enter(vm.block(index - 1).id, lines[index - 1].length))
        vm.onAction(NoteEditorAction.SetRuns(vm.block(index).id, listOf(NoteEditorRun(line))))
    }
}
