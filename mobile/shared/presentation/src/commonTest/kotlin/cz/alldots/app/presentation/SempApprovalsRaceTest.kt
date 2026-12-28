package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempApproval
import cz.alldots.app.domain.SempApprovalStatus
import cz.alldots.app.domain.SempApprovalsPage
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** What the queue shows when a read, a count, a decision and the next page overlap. */
@OptIn(ExperimentalCoroutinesApi::class)
class SempApprovalsRaceTest : MainDispatcherTest() {
    private val rejected = RepositoryResult.Content(sempApproval(status = SempApprovalStatus.REJECTED))

    private fun approvals(fake: FakeSempApprovalRepository) =
        sempFactory(approvals = fake).approvalsViewModel(null, null)

    private fun at(id: String, minute: Int): SempApproval =
        sempApproval(id).copy(requestedAt = "2026-10-21T13:$minute:00.000Z")

    private fun page(vararg rows: SempApproval, next: String? = null) =
        RepositoryResult.Content(SempApprovalsPage(rows.toList(), next))

    @Test fun `a read that began before a decision does not take it back`() = runTest(dispatcher) {
        for (reload in listOf(SempApprovalsAction.Refresh, SempApprovalsAction.Retry)) {
            val fake = FakeSempApprovalRepository()
            fake.decideAnswer = rejected
            val vm = approvals(fake)
            runCurrent()
            val read = CompletableDeferred<Unit>()
            fake.holdNextList = read
            vm.onAction(reload)
            runCurrent()

            vm.onAction(SempApprovalsAction.Decide("ap1", approve = false))
            fake.pending.clear()
            runCurrent()
            read.complete(Unit)
            runCurrent()

            assertTrue(vm.state.value.items.none { it.decision == SempDecisionState.PENDING }, "$reload")
            assertTrue(vm.state.value.items.none { it.decisionFailed }, "$reload")
            assertEquals(0, vm.state.value.pendingCount, "$reload")
            vm.close()
        }
    }

    @Test fun `a decision on its way stays when a read answers meanwhile`() = runTest(dispatcher) {
        val fake = FakeSempApprovalRepository()
        val decision = CompletableDeferred<Unit>()
        fake.decideGate = decision
        fake.decideAnswer = sempFailure(FailureKind.REJECTED)
        val vm = approvals(fake)
        runCurrent()
        vm.onAction(SempApprovalsAction.Decide("ap1", approve = true))
        runCurrent()
        vm.onAction(SempApprovalsAction.Refresh)
        runCurrent()
        assertEquals(SempDecisionState.APPROVING, vm.state.value.items.single().decision)

        decision.complete(Unit)
        runCurrent()
        assertTrue(vm.state.value.items.single().decisionFailed)
        vm.close()
    }

    @Test fun `an older count that answers last does not replace the newer one`() = runTest(dispatcher) {
        val fake = FakeSempApprovalRepository()
        fake.decideAnswer = rejected
        val vm = approvals(fake)
        runCurrent()
        val older = CompletableDeferred<Unit>()
        fake.holdNextCount = older
        vm.onAction(SempApprovalsAction.Decide("ap1", approve = false))
        runCurrent()
        fake.pending.clear()
        vm.onAction(SempApprovalsAction.Refresh)
        runCurrent()
        assertEquals(0, vm.state.value.pendingCount)

        older.complete(Unit)
        runCurrent()
        assertEquals(0, vm.state.value.pendingCount)
        vm.close()
    }

    @Test fun `a page that holds everything ends the list also under a request decided here`() = runTest(dispatcher) {
        val fake = FakeSempApprovalRepository()
        fake.decideAnswer = RepositoryResult.Content(at("a1", 10).copy(status = SempApprovalStatus.REJECTED))
        fake.listAnswer = page(at("a2", 20), at("a1", 10), next = "c1")
        val vm = approvals(fake)
        runCurrent()
        vm.onAction(SempApprovalsAction.Decide("a1", approve = false))
        runCurrent()

        fake.listAnswer = page(at("a2", 20))
        vm.onAction(SempApprovalsAction.Refresh)
        runCurrent()

        assertEquals(listOf("a2", "a1"), vm.state.value.items.map { it.id })
        assertFalse(vm.state.value.hasMore)
        vm.close()
    }

    @Test fun `the next page leaves out the requests shown already`() = runTest(dispatcher) {
        val fake = FakeSempApprovalRepository()
        fake.listAnswer = page(at("a3", 30), at("a2", 20), next = "c1")
        val vm = approvals(fake)
        runCurrent()

        fake.listAnswer = page(at("a2", 20), at("a1", 10))
        vm.onAction(SempApprovalsAction.LoadMore)
        runCurrent()

        assertEquals(listOf("a3", "a2", "a1"), vm.state.value.items.map { it.id })
        vm.close()
    }
}
