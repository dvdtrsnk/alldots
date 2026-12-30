package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempChangeKind
import cz.alldots.app.domain.SempRevertConflict
import cz.alldots.app.domain.SempRevertResult
import cz.alldots.app.domain.SempReview
import cz.alldots.app.domain.SempReviewMark
import cz.alldots.app.domain.SempReviewProperty
import cz.alldots.app.domain.SempReviewSegment
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class SempReviewViewModelTest : MainDispatcherTest() {

    private fun review(change: SempChangeKind = SempChangeKind.UPDATED) = SempReview(
        itemId = "i1",
        databaseId = "d1",
        databaseKey = "tasks",
        tenant = Tenant.Personal,
        title = "Plan",
        change = change,
        revertible = true,
        revertedAt = null,
        properties = listOf(SempReviewProperty("status", "Status", "Todo", "Done")),
        segments = listOf(
            SempReviewSegment(SempReviewMark.SAME, "1. one"),
            SempReviewSegment(SempReviewMark.REMOVED, "old line"),
            SempReviewSegment(SempReviewMark.ADDED, "- new\n- newer"),
            SempReviewSegment(SempReviewMark.CHANGED, "# Title"),
        ),
    )

    private fun viewModel(chats: FakeSempRepository) = sempFactory(chats).reviewViewModel("a1", "i1")

    private fun TestScope.effectsOf(vm: SempReviewViewModel): List<SempReviewEffect> {
        val list = mutableListOf<SempReviewEffect>()
        backgroundScope.launch { vm.effects.toList(list) }
        return list
    }

    @Test fun `the page is drawn as blocks each with what the reply did to it`() = runTest(dispatcher) {
        val vm = viewModel(FakeSempRepository().apply { reviewAnswer = RepositoryResult.Content(review()) })
        assertEquals(SempReviewPhase.LOADING, vm.state.value.phase)
        runCurrent()

        val state = vm.state.value
        assertEquals(SempReviewPhase.READY, state.phase)
        assertEquals(SempTargetKind.TASK, state.kind)
        assertEquals("Done", state.fields.single().after)
        assertEquals(
            listOf(
                SempReviewBlockMark.SAME, SempReviewBlockMark.REMOVED, SempReviewBlockMark.ADDED,
                SempReviewBlockMark.ADDED, SempReviewBlockMark.CHANGED,
            ),
            state.blocks.map { it.mark },
        )
        assertEquals(state.blocks.size, state.blocks.map { it.block.id }.toSet().size)
        assertTrue(state.canRevert)
        vm.close()
    }

    @Test fun `a failed read offers a retry`() = runTest(dispatcher) {
        val chats = FakeSempRepository()
        val vm = viewModel(chats)
        runCurrent()
        assertEquals(SempReviewPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.NOT_FOUND, vm.state.value.failure)

        chats.reviewAnswer = RepositoryResult.Content(review())
        vm.onAction(SempReviewAction.Retry)
        runCurrent()
        assertEquals(SempReviewPhase.READY, vm.state.value.phase)
        vm.close()
    }

    @Test fun `done leaves to the item and a deleted item is not opened`() = runTest(dispatcher) {
        listOf(SempChangeKind.UPDATED to true, SempChangeKind.DELETED to false).forEach { (kind, exists) ->
            val vm = viewModel(FakeSempRepository().apply { reviewAnswer = RepositoryResult.Content(review(kind)) })
            val effects = effectsOf(vm)
            runCurrent()
            vm.onAction(SempReviewAction.Done)
            runCurrent()

            assertEquals(listOf<SempReviewEffect>(SempReviewEffect.Close("i1", "tasks", null, exists)), effects)
            vm.close()
        }
    }

    @Test fun `a revert without conflicts leaves and the created item is gone`() = runTest(dispatcher) {
        val chats = FakeSempRepository().apply {
            reviewAnswer = RepositoryResult.Content(review(SempChangeKind.CREATED))
        }
        val vm = viewModel(chats)
        val effects = effectsOf(vm)
        runCurrent()
        vm.onAction(SempReviewAction.Revert)
        runCurrent()

        assertEquals(listOf("a1"), chats.reverts)
        assertEquals(listOf<SempReviewEffect>(SempReviewEffect.Close("i1", "tasks", null, false)), effects)
        vm.close()
    }

    @Test fun `a revert made in the chat closes the review of that reply only`() = runTest(dispatcher) {
        val chats = FakeSempRepository().apply { reviewAnswer = RepositoryResult.Content(review()) }
        val factory = sempFactory(chats)
        val same = factory.reviewViewModel("a1", "i1")
        val other = factory.reviewViewModel("a2", "i1")
        val closed = effectsOf(same)
        val untouched = effectsOf(other)
        runCurrent()

        factory.reviewViewModel("a1", "i1").also { runCurrent() }.onAction(SempReviewAction.Revert)
        runCurrent()

        assertEquals(1, closed.size)
        assertTrue(untouched.isEmpty())
        same.close()
        other.close()
    }

    @Test fun `a revert with conflicts stays and counts them`() = runTest(dispatcher) {
        val chats = FakeSempRepository().apply {
            reviewAnswer = RepositoryResult.Content(review())
            revertAnswer = RepositoryResult.Content(
                SempRevertResult("now", emptyList(), listOf(SempRevertConflict("i1", changedSince = true))),
            )
        }
        val vm = viewModel(chats)
        val effects = effectsOf(vm)
        runCurrent()
        vm.onAction(SempReviewAction.Revert)
        runCurrent()

        assertTrue(effects.isEmpty())
        assertTrue(vm.state.value.reverted)
        assertEquals(1, vm.state.value.conflicts)
        assertFalse(vm.state.value.canRevert)
        vm.close()
    }

    @Test fun `a failed revert is told and can be tried again`() = runTest(dispatcher) {
        val chats = FakeSempRepository().apply {
            reviewAnswer = RepositoryResult.Content(review())
            revertAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        }
        val vm = viewModel(chats)
        runCurrent()
        vm.onAction(SempReviewAction.Revert)
        runCurrent()

        assertTrue(vm.state.value.revertFailed)
        assertTrue(vm.state.value.canRevert)
        vm.close()
    }
}
