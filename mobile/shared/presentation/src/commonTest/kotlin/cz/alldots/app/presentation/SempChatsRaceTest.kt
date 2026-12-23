package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempApprovalStatus
import cz.alldots.app.domain.SempThreadsPage
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** What the history shows of the waiting requests when reads, changes and decisions overlap. */
@OptIn(ExperimentalCoroutinesApi::class)
class SempChatsRaceTest : MainDispatcherTest() {
    private val approvals = FakeSempApprovalRepository()
    private val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 4)

    private fun page(vararg ids: String, next: String? = null) =
        RepositoryResult.Content(SempThreadsPage(ids.map { sempThreadRow(it) }, next))

    private fun chats(chats: FakeSempRepository = FakeSempRepository(threadsAnswer = page("t1"))) =
        sempFactory(chats = chats, approvals = approvals, approvalChanges = changes).chatsViewModel()

    @Test fun `a read that began before a decision does not take it back`() = runTest(dispatcher) {
        val reads = mapOf<String, suspend (SempChatsViewModel) -> Unit>(
            "refresh" to { it.onAction(SempChatsAction.Refresh) },
            "filter" to { it.onAction(SempChatsAction.SetFilter(SempChatsFilter.CHATS)) },
            "change" to { changes.emit(Unit) },
        )
        for ((name, read) in reads) {
            approvals.pending = mutableListOf(sempApproval())
            approvals.decideAnswer = RepositoryResult.Content(sempApproval(status = SempApprovalStatus.REJECTED))
            val vm = chats()
            runCurrent()
            val held = CompletableDeferred<Unit>()
            approvals.holdNextList = held
            read(vm)
            runCurrent()
            vm.onAction(SempChatsAction.Decide("ap1", approve = false))
            approvals.pending.clear()
            runCurrent()
            held.complete(Unit)
            runCurrent()

            assertEquals(emptyList(), vm.state.value.approvals, name)
            assertEquals(0, vm.state.value.approvalCount, name)
            vm.close()
        }
    }

    @Test fun `a request being decided stays through a read that no longer lists it and tells the refusal`() =
        runTest(dispatcher) {
            val decision = CompletableDeferred<Unit>()
            approvals.decideGate = decision
            approvals.decideAnswer = sempFailure(FailureKind.REJECTED)
            val vm = chats()
            runCurrent()
            vm.onAction(SempChatsAction.Decide("ap1", approve = true))
            approvals.pending = mutableListOf(sempApproval("ap2"))
            vm.onAction(SempChatsAction.Refresh)
            runCurrent()
            assertEquals(setOf("ap1", "ap2"), vm.state.value.approvals.map { it.id }.toSet())

            decision.complete(Unit)
            runCurrent()
            assertEquals(FailureKind.REJECTED, vm.state.value.approvals.first { it.id == "ap1" }.decisionFailure)
            vm.close()
        }

    @Test fun `an older read of the requests does not replace what a newer refresh found`() = runTest(dispatcher) {
        val vm = chats()
        runCurrent()
        val older = CompletableDeferred<Unit>()
        approvals.holdNextList = older
        changes.emit(Unit)
        runCurrent()
        approvals.pending = mutableListOf(sempApproval("ap2"), sempApproval("ap3"))
        vm.onAction(SempChatsAction.Refresh)
        runCurrent()
        older.complete(Unit)
        runCurrent()

        assertEquals(listOf("ap2", "ap3"), vm.state.value.approvals.map { it.id })
        assertEquals(2, vm.state.value.approvalCount)
        vm.close()
    }

    @Test fun `a change during a load or a decision that failed is not lost`() = runTest(dispatcher) {
        val first = CompletableDeferred<Unit>()
        approvals.holdNextList = first
        val vm = chats()
        runCurrent()
        approvals.pending = mutableListOf(sempApproval("ap2"))
        changes.emit(Unit)
        first.complete(Unit)
        runCurrent()
        assertEquals(listOf("ap2"), vm.state.value.approvals.map { it.id })

        val decision = CompletableDeferred<Unit>()
        approvals.decideGate = decision
        approvals.decideAnswer = sempFailure()
        vm.onAction(SempChatsAction.Decide("ap2", approve = true))
        runCurrent()
        approvals.pending += sempApproval("ap3")
        changes.emit(Unit)
        decision.complete(Unit)
        runCurrent()
        assertEquals(setOf("ap2", "ap3"), vm.state.value.approvals.map { it.id }.toSet())
        assertTrue(vm.state.value.approvals.first { it.id == "ap2" }.decisionFailed)
        vm.close()
    }

    @Test fun `an older count that answers last does not replace the newer one`() = runTest(dispatcher) {
        approvals.decideAnswer = sempFailure()
        val vm = chats()
        runCurrent()
        val older = CompletableDeferred<Unit>()
        approvals.holdNextCount = older
        vm.onAction(SempChatsAction.Decide("ap1", approve = false))
        runCurrent()
        approvals.pending += sempApproval("ap2")
        vm.onAction(SempChatsAction.Refresh)
        runCurrent()
        older.complete(Unit)
        runCurrent()

        assertEquals(2, vm.state.value.approvalCount)
        vm.close()
    }

    @Test fun `the next page leaves out the chats shown already`() = runTest(dispatcher) {
        val fake = FakeSempRepository(threadsAnswer = page("t3", "t2", next = "c1"))
        val vm = chats(fake)
        runCurrent()
        fake.threadsAnswer = page("t2", "t1")
        vm.onAction(SempChatsAction.LoadMore)
        runCurrent()

        assertEquals(listOf("t3", "t2", "t1"), vm.state.value.rows.map { it.id })
        vm.close()
    }
}
