package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempApprovalExecution
import cz.alldots.app.domain.SempApprovalStatus
import cz.alldots.app.domain.SempPreview
import cz.alldots.app.domain.SempThreadKind
import cz.alldots.app.domain.SempThreadsPage
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.toList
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

@OptIn(ExperimentalCoroutinesApi::class)
class SempChatsViewModelTest : MainDispatcherTest() {

    private fun chats(
        chats: FakeSempRepository = FakeSempRepository(),
        approvals: FakeSempApprovalRepository = FakeSempApprovalRepository(),
    ) = sempFactory(chats = chats, approvals = approvals).chatsViewModel()

    private fun TestScope.effectsOf(vm: SempChatsViewModel): List<SempChatsEffect> {
        val list = mutableListOf<SempChatsEffect>()
        backgroundScope.launch { vm.effects.toList(list) }
        return list
    }

    private fun page(vararg rows: cz.alldots.app.domain.SempThreadRow, next: String? = null) =
        RepositoryResult.Content(SempThreadsPage(rows.toList(), next))

    @Test fun `loads the threads and the requests that wait with their count`() = runTest(dispatcher) {
        val fake =
            FakeSempRepository(threadsAnswer = page(sempThreadRow("t1"), sempThreadRow("t2", SempThreadKind.TICK)))
        val vm = chats(fake)
        assertEquals(SempChatsPhase.LOADING, vm.state.value.phase)
        runCurrent()

        val state = vm.state.value
        assertEquals(SempChatsPhase.READY, state.phase)
        assertEquals(listOf("t1", "t2"), state.rows.map { it.id })
        assertEquals(SempThreadType.TICK, state.rows[1].type)
        assertEquals(1, state.approvals.size)
        assertEquals(1, state.approvalCount)
        assertEquals(
            setOf(SempThreadKind.CHAT, SempThreadKind.ITEM, SempThreadKind.TICK),
            fake.threadQueries.single().kinds,
        )
        vm.close()
    }

    @Test fun `a preview that is a system message keeps its key and a thread that waits is marked`() =
        runTest(dispatcher) {
            val row = sempThreadRow("t1")
                .copy(preview = SempPreview(null, "approval.outcome.executed"), hasPendingApproval = true)
            val vm = chats(FakeSempRepository(threadsAnswer = page(row)))
            runCurrent()

            assertEquals("approval.outcome.executed", vm.state.value.rows.single().previewSystemKey)
            assertNull(vm.state.value.rows.single().previewText)
            assertTrue(vm.state.value.rows.single().waiting)
            vm.close()
        }

    @Test fun `a change of the requests reads them again without the chats`() = runTest(dispatcher) {
        val fake = FakeSempRepository(threadsAnswer = page(sempThreadRow("t1")))
        val approvals = FakeSempApprovalRepository()
        val changes = MutableSharedFlow<Unit>()
        val vm = sempFactory(chats = fake, approvals = approvals, approvalChanges = changes).chatsViewModel()
        runCurrent()

        approvals.pending = mutableListOf(sempApproval("ap2"), sempApproval("ap3"))
        changes.emit(Unit)
        runCurrent()
        assertEquals(listOf("ap2", "ap3"), vm.state.value.approvals.map { it.id })
        assertEquals(2, vm.state.value.approvalCount)
        assertEquals(1, fake.threadQueries.size)
        vm.close()
    }

    @Test fun `a filter asks for its kinds and keeps the rows while it reads`() = runTest(dispatcher) {
        val fake = FakeSempRepository(threadsAnswer = page(sempThreadRow("t1")))
        val vm = chats(fake)
        runCurrent()

        vm.onAction(SempChatsAction.SetFilter(SempChatsFilter.TICKS))
        assertEquals(SempChatsPhase.READY, vm.state.value.phase)
        runCurrent()
        vm.onAction(SempChatsAction.SetFilter(SempChatsFilter.CHATS))
        runCurrent()

        assertEquals(setOf(SempThreadKind.TICK), fake.threadQueries[1].kinds)
        assertEquals(setOf(SempThreadKind.CHAT, SempThreadKind.ITEM), fake.threadQueries[2].kinds)
        vm.close()
    }

    @Test fun `typing waits for a pause and only the last text is searched`() = runTest(dispatcher) {
        val fake = FakeSempRepository(threadsAnswer = page(sempThreadRow("t1")))
        val vm = chats(fake)
        runCurrent()

        vm.onAction(SempChatsAction.SetQuery("fa"))
        advanceTimeBy(100)
        vm.onAction(SempChatsAction.SetQuery("faktura"))
        advanceTimeBy(400)

        assertEquals(listOf("", "faktura"), fake.threadQueries.map { it.search.orEmpty() })
        assertEquals("faktura", vm.state.value.query)
        vm.close()
    }

    @Test fun `a failure keeps its reason and retry reads again`() = runTest(dispatcher) {
        val fake = FakeSempRepository(threadsAnswer = sempFailure(FailureKind.UNAUTHORIZED))
        val vm = chats(fake)
        runCurrent()
        assertEquals(SempChatsPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.UNAUTHORIZED, vm.state.value.failure)

        fake.threadsAnswer = page(sempThreadRow("t1"))
        vm.onAction(SempChatsAction.Retry)
        runCurrent()

        assertEquals(SempChatsPhase.READY, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `a refresh takes the newest page over the older ones already read and survives a failure`() =
        runTest(dispatcher) {
            fun row(id: String, minute: Int) = sempThreadRow(id).copy(lastActivityAt = "2026-12-22T10:$minute:00Z")
            val fake = FakeSempRepository(threadsAnswer = page(row("t3", 30), row("t2", 20), next = "c1"))
            val vm = chats(fake)
            runCurrent()
            fake.threadsAnswer = page(row("t1", 10), next = "c2")
            vm.onAction(SempChatsAction.LoadMore)
            runCurrent()

            fake.threadsAnswer = page(row("t2", 40), row("t3", 30), next = "c9")
            vm.onAction(SempChatsAction.Refresh)
            runCurrent()
            assertEquals(listOf("t2", "t3", "t1"), vm.state.value.rows.map { it.id })

            vm.onAction(SempChatsAction.LoadMore)
            runCurrent()
            assertEquals("c2", fake.threadQueries.last().cursor)

            fake.threadsAnswer = sempFailure()
            vm.onAction(SempChatsAction.Refresh)
            runCurrent()
            assertEquals(SempChatsPhase.READY, vm.state.value.phase)
            assertTrue(vm.state.value.rows.isNotEmpty())
            vm.close()
        }

    @Test fun `a refresh with more new chats than a page goes on from that page`() = runTest(dispatcher) {
        fun row(id: String, minute: Int) = sempThreadRow(id).copy(lastActivityAt = "2026-12-22T10:$minute:00Z")
        val fake = FakeSempRepository(threadsAnswer = page(row("t2", 20), row("t1", 10), next = "c1"))
        val vm = chats(fake)
        runCurrent()

        // `t1` moved up; the page does not reach a chat that stayed where it was.
        fake.threadsAnswer = page(row("t5", 50), row("t1", 40), next = "c5")
        vm.onAction(SempChatsAction.Refresh)
        runCurrent()
        assertEquals(listOf("t5", "t1"), vm.state.value.rows.map { it.id })

        fake.threadsAnswer = page(row("t3", 30), row("t2", 20), next = null)
        vm.onAction(SempChatsAction.LoadMore)
        runCurrent()
        assertEquals("c5", fake.threadQueries.last().cursor)
        assertEquals(listOf("t5", "t1", "t3", "t2"), vm.state.value.rows.map { it.id })
        vm.close()
    }

    @Test fun `more chats asked for during a refresh are those after its page`() = runTest(dispatcher) {
        fun row(id: String, minute: Int) = sempThreadRow(id).copy(lastActivityAt = "2026-12-22T10:$minute:00Z")
        val fake = FakeSempRepository(threadsAnswer = page(row("t2", 20), row("t1", 10), next = "c1"))
        val vm = chats(fake)
        runCurrent()

        val refresh = CompletableDeferred<Unit>()
        fake.holdNextThreads = refresh
        fake.threadsAnswer = page(row("t5", 50), row("t4", 40), next = "c4")
        vm.onAction(SempChatsAction.Refresh)
        runCurrent()
        vm.onAction(SempChatsAction.LoadMore)
        fake.threadsAnswer = page(row("t3", 30), row("t2", 20), next = "c2")
        runCurrent()
        assertTrue(vm.state.value.loadingMore)
        refresh.complete(Unit)
        runCurrent()

        assertEquals("c4", fake.threadQueries.last().cursor)
        assertEquals(listOf("t5", "t4", "t3", "t2"), vm.state.value.rows.map { it.id })
        assertFalse(vm.state.value.loadingMore)
        vm.close()
    }

    @Test fun `a request decided here leaves the list even while more chats load`() = runTest(dispatcher) {
        val approvals = FakeSempApprovalRepository()
        approvals.decideAnswer = RepositoryResult.Content(sempApproval(status = SempApprovalStatus.REJECTED))
        val vm = chats(FakeSempRepository(threadsAnswer = page(sempThreadRow("t1"), next = "c1")), approvals)
        runCurrent()

        vm.onAction(SempChatsAction.Decide("ap1", approve = false))
        approvals.pending.clear()
        runCurrent()
        assertEquals(0, vm.state.value.approvalCount)
        vm.onAction(SempChatsAction.LoadMore)
        advanceTimeBy(6_000)

        assertEquals(emptyList(), vm.state.value.approvals)
        assertFalse(vm.state.value.loadingMore)
        vm.close()
    }

    @Test fun `more rows are added after the ones shown`() = runTest(dispatcher) {
        val fake = FakeSempRepository(threadsAnswer = page(sempThreadRow("t1"), next = "c1"))
        val vm = chats(fake)
        runCurrent()
        assertTrue(vm.state.value.hasMore)

        fake.threadsAnswer = page(sempThreadRow("t2"))
        vm.onAction(SempChatsAction.LoadMore)
        runCurrent()

        assertEquals(listOf("t1", "t2"), vm.state.value.rows.map { it.id })
        assertFalse(vm.state.value.hasMore)
        assertEquals("c1", fake.threadQueries.last().cursor)
        vm.close()
    }

    @Test fun `approving a request here follows it and reads the list again`() = runTest(dispatcher) {
        val approvals = FakeSempApprovalRepository()
        approvals.getAnswers += RepositoryResult.Content(
            sempApproval(status = SempApprovalStatus.APPROVED, execution = SempApprovalExecution.SUCCEEDED),
        )
        val vm = chats(approvals = approvals)
        runCurrent()

        vm.onAction(SempChatsAction.Decide("ap1", approve = true))
        runCurrent()
        assertEquals(SempDecisionState.QUEUED, vm.state.value.approvals.single().decision)
        approvals.pending.clear()
        advanceTimeBy(1_600)
        runCurrent()

        assertEquals(listOf("ap1" to true), approvals.decisions)
        assertTrue(vm.state.value.approvals.isEmpty())
        assertEquals(0, vm.state.value.approvalCount)
        vm.close()
    }

    @Test fun `a request that could not be decided stays pending with the failure`() = runTest(dispatcher) {
        val approvals = FakeSempApprovalRepository()
        approvals.decideAnswer = sempFailure(FailureKind.UNAVAILABLE)
        val vm = chats(approvals = approvals)
        runCurrent()

        vm.onAction(SempChatsAction.Decide("ap1", approve = false))
        runCurrent()

        val card = vm.state.value.approvals.single()
        assertEquals(SempDecisionState.PENDING, card.decision)
        assertTrue(card.decisionFailed)
        vm.close()
    }

    @Test fun `opening a thread the approvals or a new chat is an effect and an unknown thread is not`() =
        runTest(dispatcher) {
            val vm = chats(FakeSempRepository(threadsAnswer = page(sempThreadRow("t1"))))
            val effects = effectsOf(vm)
            runCurrent()

            vm.onAction(SempChatsAction.OpenThread("t1"))
            vm.onAction(SempChatsAction.OpenThread("missing"))
            vm.onAction(SempChatsAction.OpenApprovals)
            vm.onAction(SempChatsAction.OpenNewChat)
            runCurrent()

            assertEquals(3, effects.size)
            assertEquals("t1", (effects[0] as SempChatsEffect.OpenThread).row.id)
            assertEquals(SempChatsEffect.OpenApprovals, effects[1])
            assertEquals(SempChatsEffect.OpenNewChat, effects[2])
            vm.close()
        }

    @Test fun `a closed screen ignores actions and a read that answers late shows nothing`() = runTest(dispatcher) {
        val fake = FakeSempRepository(threadsAnswer = page(sempThreadRow("t1")))
        val vm = chats(fake)
        vm.close()
        runCurrent()
        vm.onAction(SempChatsAction.SetFilter(SempChatsFilter.TICKS))

        assertEquals(SempChatsPhase.LOADING, vm.state.value.phase)
        assertEquals(SempChatsFilter.ALL, vm.state.value.filter)
    }

    @Test fun `a request of an owned space is shown counted and decided in the space until the space is lost`() =
        runTest(dispatcher) {
            val spaces = FakeSempSpaces(FAMILY)
            val inSpace = spaces.approvalsOf(FAMILY.id)
            inSpace.pending += sempApproval("s1").copy(requestedAt = "2026-10-22T08:00:00.000Z")
            inSpace.decideAnswer = sempFailure(FailureKind.UNAVAILABLE)
            val personal = FakeSempApprovalRepository()
            val vm = sempFactory(approvals = personal, spaces = spaces).chatsViewModel()
            runCurrent()
            assertEquals(listOf("Rodina", null), vm.state.value.approvals.map { it.spaceName })
            assertEquals(2, vm.state.value.approvalCount)

            vm.onAction(SempChatsAction.Decide("s1", approve = true))
            runCurrent()
            assertEquals(listOf("s1" to true), inSpace.decisions)
            assertTrue(personal.decisions.isEmpty())
            assertTrue(vm.state.value.approvals.first().decisionFailed)

            val gate = CompletableDeferred<Unit>()
            spaces.gate = gate
            spaces.lose(FAMILY.id)
            runCurrent()
            assertEquals(listOf("ap1"), vm.state.value.approvals.map { it.id })
            gate.complete(Unit)
            runCurrent()
            assertEquals(1, vm.state.value.approvalCount)
            vm.close()
        }

    @Test fun `a decision of a lost space is not followed any more`() = runTest(dispatcher) {
        val spaces = FakeSempSpaces(FAMILY)
        val inSpace = spaces.approvalsOf(FAMILY.id)
        inSpace.pending += sempApproval("s1")
        inSpace.decideAnswer = RepositoryResult.Content(
            sempApproval("s1", SempApprovalStatus.APPROVED, SempApprovalExecution.QUEUED),
        )
        val vm = sempFactory(spaces = spaces).chatsViewModel()
        runCurrent()
        vm.onAction(SempChatsAction.Decide("s1", approve = true))
        runCurrent()

        spaces.lose(FAMILY.id)
        advanceTimeBy(5_000)

        assertEquals(0, inSpace.getCalls)
        vm.close()
    }

    @Test fun `a request of a space that cannot be read when the requests change stays shown`() = runTest(dispatcher) {
        val spaces = FakeSempSpaces(FAMILY)
        val inSpace = spaces.approvalsOf(FAMILY.id)
        inSpace.pending += sempApproval("s1").copy(requestedAt = "2026-10-22T08:00:00.000Z")
        val changes = MutableSharedFlow<Unit>()
        val vm = sempFactory(spaces = spaces, approvalChanges = changes).chatsViewModel()
        runCurrent()

        inSpace.listAnswer = sempFailure(FailureKind.UNAVAILABLE)
        changes.emit(Unit)
        runCurrent()
        assertEquals(listOf("s1", "ap1"), vm.state.value.approvals.map { it.id })

        inSpace.pending.clear()
        inSpace.listAnswer = null
        changes.emit(Unit)
        runCurrent()
        assertEquals(listOf("ap1"), vm.state.value.approvals.map { it.id })
        vm.close()
    }
}
