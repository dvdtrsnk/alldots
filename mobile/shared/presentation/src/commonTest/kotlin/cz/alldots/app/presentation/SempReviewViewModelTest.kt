package cz.alldots.app.presentation

import androidx.lifecycle.ViewModelStore
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempChangeKind
import cz.alldots.app.domain.SempChangeMarks
import cz.alldots.app.domain.SempRevertConflict
import cz.alldots.app.domain.SempRevertResult
import cz.alldots.app.domain.SempReview
import cz.alldots.app.domain.SempReviewMark
import cz.alldots.app.domain.SempReviewProperty
import cz.alldots.app.domain.SempReviewSegment
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class SempReviewViewModelTest : MainDispatcherTest() {

    private fun review(vararg segments: Pair<SempReviewMark, String>) = SempReview(
        itemId = "i1",
        databaseId = "d1",
        databaseKey = "tasks",
        tenant = Tenant.Personal,
        title = "Plan",
        change = SempChangeKind.UPDATED,
        revertible = true,
        revertedAt = null,
        properties = listOf(SempReviewProperty("status", "Status", "Todo", "Done")),
        segments = segments.map { SempReviewSegment(it.first, it.second) },
    )

    private fun block(id: String, text: String, type: NoteEditorBlockType = NoteEditorBlockType.TEXT) =
        NoteEditorBlock(id, type, 0, false, listOf(NoteEditorRun(text)), null, null)

    private class Bar(val marks: SempChangeMarks, val vm: SempReviewViewModel)

    private fun bar(chats: FakeSempRepository): Bar {
        val marks = SempChangeMarks()
        return Bar(marks, sempFactory(chats, changeMarks = marks).reviewViewModel())
    }

    private fun answering() = FakeSempRepository().apply {
        reviewAnswer = RepositoryResult.Content(review(SempReviewMark.ADDED to "new"))
    }

    @Test fun `the bar appears for the marked page and hands it the review`() = runTest(dispatcher) {
        val bar = bar(answering())
        runCurrent()
        assertEquals(SempReviewPhase.HIDDEN, bar.vm.state.value.phase)

        bar.marks.show("a1", "i1")
        runCurrent()

        assertEquals(SempReviewPhase.READY, bar.vm.state.value.phase)
        assertEquals("Done", bar.vm.state.value.fields.single().after)
        assertTrue(bar.vm.state.value.canRevert)
        assertNotNull(bar.marks.current.value?.review)
        bar.vm.close()
    }

    @Test fun `done and a revert without conflicts take the marks off`() = runTest(dispatcher) {
        listOf(SempReviewAction.Done, SempReviewAction.Revert).forEach { action ->
            val bar = bar(answering())
            bar.marks.show("a1", "i1")
            runCurrent()

            bar.vm.onAction(action)
            runCurrent()

            assertNull(bar.marks.current.value)
            assertEquals(SempReviewPhase.HIDDEN, bar.vm.state.value.phase)
            bar.vm.close()
        }
    }

    @Test fun `leaving the marked page takes the marks off and leaving another does not`() = runTest(dispatcher) {
        for ((left, stays) in listOf("i1" to false, "other" to true)) {
            val bar = bar(answering())
            bar.marks.show("a1", "i1")
            runCurrent()

            bar.vm.onAction(SempReviewAction.Left(left))
            runCurrent()

            assertEquals(stays, bar.marks.current.value != null, left)
            bar.vm.close()
        }
    }

    @Test fun `a revert with conflicts stays and counts them`() = runTest(dispatcher) {
        val chats = answering().apply {
            revertAnswer = RepositoryResult.Content(
                SempRevertResult("now", emptyList(), listOf(SempRevertConflict("i1", changedSince = true))),
            )
        }
        val bar = bar(chats)
        bar.marks.show("a1", "i1")
        runCurrent()
        bar.vm.onAction(SempReviewAction.Revert)
        runCurrent()

        assertEquals(1, bar.vm.state.value.conflicts)
        assertTrue(bar.vm.state.value.reverted)
        assertNotNull(bar.marks.current.value)
        bar.vm.close()
    }

    @Test fun `a failed read and a failed revert are told`() = runTest(dispatcher) {
        val chats = FakeSempRepository()
        val bar = bar(chats)
        bar.marks.show("a1", "i1")
        runCurrent()
        assertEquals(FailureKind.NOT_FOUND, bar.vm.state.value.failure)

        chats.reviewAnswer = RepositoryResult.Content(review())
        chats.revertAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        bar.vm.onAction(SempReviewAction.Retry)
        runCurrent()
        bar.vm.onAction(SempReviewAction.Revert)
        runCurrent()

        assertTrue(bar.vm.state.value.revertFailed)
        assertTrue(bar.vm.state.value.canRevert)
        bar.vm.close()
    }

    @Test fun `asking again for the marked changes keeps their review`() = runTest(dispatcher) {
        val chats = answering()
        val bar = bar(chats)
        bar.marks.show("a1", "i1")
        runCurrent()

        bar.marks.show("a1", "i1")
        runCurrent()

        assertNotNull(bar.marks.current.value?.review)
        assertEquals("i1", bar.vm.state.value.itemId)
        assertEquals(1, chats.reviewCalls)
        bar.vm.close()
    }

    @Test fun `a retry still on its way says nothing once the marks end`() = runTest(dispatcher) {
        val chats = FakeSempRepository()
        val bar = bar(chats)
        bar.marks.show("a1", "i1")
        runCurrent()
        val gate = CompletableDeferred<Unit>()
        chats.reviewAnswer = RepositoryResult.Content(review())
        chats.holdNextReview = gate
        bar.vm.onAction(SempReviewAction.Retry)
        runCurrent()

        bar.marks.end()
        runCurrent()
        gate.complete(Unit)
        runCurrent()

        assertEquals(SempReviewPhase.HIDDEN, bar.vm.state.value.phase)
        bar.vm.close()
    }

    @Test fun `the answer of a revert says nothing about changes marked since`() = runTest(dispatcher) {
        val answers = listOf<RepositoryResult<SempRevertResult>>(
            RepositoryResult.Content(SempRevertResult("now", listOf("i1"), emptyList())),
            RepositoryResult.Failure(FailureKind.UNAVAILABLE),
        )
        answers.forEach { answer ->
            val gate = CompletableDeferred<Unit>()
            val chats = answering().apply {
                revertAnswer = answer
                holdNextRevert = gate
            }
            val bar = bar(chats)
            bar.marks.show("a1", "i1")
            runCurrent()
            bar.vm.onAction(SempReviewAction.Revert)
            runCurrent()

            bar.marks.show("a2", "i2")
            runCurrent()
            gate.complete(Unit)
            runCurrent()

            assertEquals("a2", bar.marks.current.value?.messageId)
            assertEquals(false, bar.vm.state.value.revertFailed)
            bar.vm.close()
        }
    }

    @Test fun `a revert that left only another item alone takes the marks off`() = runTest(dispatcher) {
        val chats = answering().apply {
            revertAnswer = RepositoryResult.Content(
                SempRevertResult("now", listOf("i1"), listOf(SempRevertConflict("i2", changedSince = true))),
            )
        }
        val bar = bar(chats)
        bar.marks.show("a1", "i1")
        runCurrent()
        bar.vm.onAction(SempReviewAction.Revert)
        runCurrent()

        assertNull(bar.marks.current.value)
        bar.vm.close()
    }

    @Test fun `a revert that wrote nothing is a failed one`() = runTest(dispatcher) {
        val chats = answering().apply {
            revertAnswer = RepositoryResult.Content(
                SempRevertResult("now", emptyList(), listOf(SempRevertConflict("i1", changedSince = false))),
            )
        }
        val bar = bar(chats)
        bar.marks.show("a1", "i1")
        runCurrent()
        bar.vm.onAction(SempReviewAction.Revert)
        runCurrent()

        assertTrue(bar.vm.state.value.revertFailed)
        assertTrue(bar.vm.state.value.canRevert)
        bar.vm.close()
    }

    @Test fun `a revert that wrote nothing keeps the marks of an item it does not name`() = runTest(dispatcher) {
        val chats = answering().apply {
            revertAnswer = RepositoryResult.Content(
                SempRevertResult("now", emptyList(), listOf(SempRevertConflict("i2", changedSince = false))),
            )
        }
        val bar = bar(chats)
        bar.marks.show("a1", "i1")
        runCurrent()
        bar.vm.onAction(SempReviewAction.Revert)
        runCurrent()

        assertTrue(bar.vm.state.value.revertFailed)
        assertEquals("i1", bar.marks.current.value?.itemId)
        bar.vm.close()
    }

    /** A bar over `i1` whose review is held while it is read, and the chat that can take the reply `a1` back. */
    private class HeldRead(
        val chats: FakeSempRepository,
        val gate: CompletableDeferred<Unit>,
        val bar: SempReviewViewModel,
        val chat: SempThreadViewModel,
        val marks: SempChangeMarks,
    )

    private fun TestScope.heldRead(undone: List<String>, vararg conflicts: SempRevertConflict): HeldRead {
        val gate = CompletableDeferred<Unit>()
        val chats = FakeSempRepository(
            // The first read of the chat, and the reread after the undo.
            messageAnswers = MutableList(2) { sempConversationPage(sempUser("u1", "Do", "2026-12-21T10:00:00Z")) },
        ).apply {
            reviewAnswer = RepositoryResult.Content(review(SempReviewMark.ADDED to "new"))
            holdNextReview = gate
            revertAnswer = RepositoryResult.Content(SempRevertResult("now", undone, conflicts.toList()))
        }
        val marks = SempChangeMarks()
        val factory = sempFactory(chats, changeMarks = marks)
        val chat = factory.threadViewModel(SempThreadStart.EXISTING, "t1", null, null, null)
        val bar = factory.reviewViewModel()
        marks.show("a1", "i1")
        runCurrent()
        return HeldRead(chats, gate, bar, chat, marks)
    }

    private fun TestScope.takenBack(held: HeldRead) {
        held.chat.onAction(SempThreadAction.Revert("a1"))
        runCurrent()
        held.gate.complete(Unit)
        runCurrent()
    }

    private fun HeldRead.close() {
        bar.close()
        chat.close()
    }

    private val partlyUndone = arrayOf(
        SempRevertConflict("i1", changedSince = true),
        SempRevertConflict("i2", changedSince = false),
    )

    @Test fun `an undo from the chat stops the read before it and reads the review again`() = runTest(dispatcher) {
        val held = heldRead(listOf("i2"), *partlyUndone)

        takenBack(held)

        val state = held.bar.state.value
        assertEquals(SempReviewPhase.READY, state.phase)
        assertTrue(state.reverted)
        assertFalse(state.canRevert)
        assertEquals(2, state.conflicts)
        assertEquals(2, held.chats.reviewCalls)
        assertNotNull(held.marks.current.value?.review)
        held.close()
    }

    @Test fun `a failed read after an undo offers no undo and a retry keeps the count`() = runTest(dispatcher) {
        val held = heldRead(listOf("i2"), *partlyUndone)
        held.chats.reviewAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)

        takenBack(held)

        assertEquals(SempReviewPhase.ERROR, held.bar.state.value.phase)
        assertFalse(held.bar.state.value.canRevert)
        assertTrue(held.bar.state.value.reverted)
        held.chats.reviewAnswer = RepositoryResult.Content(review(SempReviewMark.ADDED to "new"))
        held.bar.onAction(SempReviewAction.Retry)
        runCurrent()

        val state = held.bar.state.value
        assertEquals(SempReviewPhase.READY, state.phase)
        assertTrue(state.reverted)
        assertFalse(state.canRevert)
        assertEquals(2, state.conflicts)
        held.close()
    }

    @Test fun `an undo that wrote nothing changes no read`() = runTest(dispatcher) {
        val held = heldRead(emptyList(), SempRevertConflict("i1", changedSince = false))

        takenBack(held)

        assertEquals(SempReviewPhase.READY, held.bar.state.value.phase)
        assertTrue(held.bar.state.value.canRevert)
        assertFalse(held.bar.state.value.reverted)
        assertEquals(1, held.chats.reviewCalls)
        held.close()
    }

    @Test fun `marks asked for again after those of the undone reply end are read as new`() = runTest(dispatcher) {
        val held = heldRead(listOf("i2"), *partlyUndone)
        takenBack(held)

        held.marks.end()
        runCurrent()
        held.marks.show("a2", "i1")
        runCurrent()

        assertFalse(held.bar.state.value.reverted)
        assertEquals(0, held.bar.state.value.conflicts)
        assertTrue(held.bar.state.value.canRevert)
        held.close()
    }

    @Test fun `a revert from the page reaches the chat of its thread and no other`() = runTest(dispatcher) {
        val change = sempChange().copy(reviewable = true, revertible = true)
        fun conversation(replyId: String) = sempConversationPage(
            sempReply(replyId, "u1", "2026-12-21T10:00:00Z", changes = listOf(change)),
            sempUser("u1", "Do", "2026-12-21T10:00:00Z"),
        )
        val chats = FakeSempRepository(
            // The first read of each chat, then the reread of the one whose reply is taken back.
            messageAnswers = mutableListOf(conversation("a1"), conversation("b1"), conversation("a1")),
        ).apply {
            reviewAnswer = RepositoryResult.Content(review(SempReviewMark.ADDED to "new"))
            revertAnswer = RepositoryResult.Content(SempRevertResult("now", listOf("i1"), emptyList()))
        }
        val marks = SempChangeMarks()
        val factory = sempFactory(chats, changeMarks = marks)
        val own = factory.threadViewModel(SempThreadStart.EXISTING, "t1", null, null, null)
        runCurrent()
        val other = factory.threadViewModel(SempThreadStart.EXISTING, "t2", null, null, null)
        runCurrent()
        val bar = factory.reviewViewModel()
        marks.show("a1", "i1")
        runCurrent()
        fun SempThreadViewModel.reply(id: String) = state.value.entries.first { it.id == id }
        val untouched = other.state.value

        bar.onAction(SempReviewAction.Revert)
        runCurrent()

        assertEquals(SempUndo(SempUndoPhase.UNDONE, 0), own.reply("a1").undo)
        assertTrue(own.reply("a1").changes.single().reverted)
        assertEquals(untouched, other.state.value)
        own.close()
        other.close()
        bar.close()
    }

    @Test fun `a read or a revert that throws is a failure without a reason`() = runTest(dispatcher) {
        val chats = answering().apply { reviewThrows = IllegalStateException("no review") }
        val bar = bar(chats)
        bar.marks.show("a1", "i1")
        runCurrent()
        assertEquals(SempReviewPhase.ERROR, bar.vm.state.value.phase)
        assertNull(bar.vm.state.value.failure)

        chats.reviewThrows = null
        chats.revertThrows = IllegalStateException("no revert")
        bar.vm.onAction(SempReviewAction.Retry)
        runCurrent()
        bar.vm.onAction(SempReviewAction.Revert)
        runCurrent()

        assertTrue(bar.vm.state.value.revertFailed)
        assertTrue(bar.vm.state.value.canRevert)
        assertFalse(bar.vm.state.value.reverting)
        bar.vm.close()
    }

    @Test fun `an ended bar takes no late answer and no action`() = runTest(dispatcher) {
        val ends = listOf<Pair<String, (SempReviewViewModel, ViewModelStore) -> Unit>>(
            "close" to { vm, _ -> vm.close() },
            "cleared store" to { _, store -> store.clear() },
        )
        for ((end, ending) in ends) {
            for (held in listOf("read", "undo")) {
                val gate = CompletableDeferred<Unit>()
                val chats = answering().apply {
                    answersLate = true
                    revertAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
                    if (held == "read") holdNextReview = gate else holdNextRevert = gate
                }
                val marks = SempChangeMarks()
                val store = ViewModelStore()
                val vm = store.provide { sempFactory(chats, changeMarks = marks).reviewViewModel() }
                marks.show("a1", "i1")
                runCurrent()
                if (held == "undo") vm.onAction(SempReviewAction.Revert)
                runCurrent()

                ending(vm, store)
                val ended = vm.state.value
                gate.complete(Unit)
                runCurrent()
                listOf(
                    SempReviewAction.Retry,
                    SempReviewAction.Revert,
                    SempReviewAction.Done,
                    SempReviewAction.Left("i1"),
                ).forEach(vm::onAction)
                runCurrent()

                assertEquals(ended, vm.state.value, "$end, held $held")
                assertEquals("i1", marks.current.value?.itemId, "$end, held $held")
                assertEquals(1, chats.reviewCalls, "$end, held $held")
                assertEquals(if (held == "undo") 1 else 0, chats.reverts.size, "$end, held $held")
            }
        }
    }

    @Test fun `the changes are found among the blocks of the page`() {
        val marks = reviewMarks(
            review(
                SempReviewMark.SAME to "kept",
                SempReviewMark.REMOVED to "old line",
                SempReviewMark.ADDED to "- new\n- newer",
                SempReviewMark.CHANGED to "# Title",
                SempReviewMark.REMOVED to "last line",
            ),
            listOf(
                block("a", "kept"),
                block("b", "new", NoteEditorBlockType.BULLET),
                block("c", "newer", NoteEditorBlockType.BULLET),
                block("d", "Title", NoteEditorBlockType.H1),
                block("e", "typed since"),
            ),
        )

        assertEquals(setOf("b", "c"), marks.added)
        assertEquals(setOf("d"), marks.changed)
        assertEquals(
            listOf("b" to "old line", "e" to "last line"),
            marks.removed.map {
                it.beforeBlockId to it.block.runs.single().text
            }
        )
    }
}
