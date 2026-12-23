package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempApprovalExecution
import cz.alldots.app.domain.SempApprovalStatus
import cz.alldots.app.domain.SempApprovalsPage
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

private val OWNED_TEAM = TEAM.copy(role = SpaceRole.OWNER)

@OptIn(ExperimentalCoroutinesApi::class)
class SempApprovalsViewModelTest : MainDispatcherTest() {

    private val queued = SempApprovalExecution.QUEUED
    private val done = SempApprovalExecution.SUCCEEDED

    private fun approved(execution: SempApprovalExecution) =
        sempApproval(status = SempApprovalStatus.APPROVED, execution = execution)

    private fun approvals(fake: FakeSempApprovalRepository) =
        sempFactory(approvals = fake).approvalsViewModel(null, null)

    private fun TestScope.effectsOf(vm: SempApprovalsViewModel): List<SempApprovalsEffect> {
        val list = mutableListOf<SempApprovalsEffect>()
        backgroundScope.launch { vm.effects.toList(list) }
        return list
    }

    @Test fun `shows the requests that wait with their count and what each is about`() = runTest(dispatcher) {
        val fake = FakeSempApprovalRepository()
        val vm = approvals(fake)
        assertEquals(SempApprovalsPhase.LOADING, vm.state.value.phase)
        runCurrent()

        val item = vm.state.value.items.single()
        assertEquals(SempApprovalsPhase.READY, vm.state.value.phase)
        assertEquals(SempApprovalsTab.PENDING, vm.state.value.tab)
        assertEquals(1, vm.state.value.pendingCount)
        assertEquals("approval.itemDelete", item.descriptionKey)
        assertEquals(mapOf("itemName" to "Tax return"), item.descriptionParams)
        assertEquals(SempRisk.IRREVERSIBLE, item.risk)
        assertEquals(SempOrigin.CHAT, item.origin)
        assertEquals(listOf("itemId"), item.argumentKeys)
        assertEquals(SempDecisionState.PENDING, item.decision)
        vm.close()
    }

    @Test fun `the decided tab lists what was decided and how it came out`() = runTest(dispatcher) {
        val fake = FakeSempApprovalRepository()
        fake.decided += sempApproval("d1", SempApprovalStatus.APPROVED, SempApprovalExecution.CONFLICT)
            .copy(conflictKey = "approval.conflict.deleted")
        fake.decided += sempApproval("d2", SempApprovalStatus.REJECTED)
        val vm = approvals(fake)
        runCurrent()

        vm.onAction(SempApprovalsAction.SetTab(SempApprovalsTab.DECIDED))
        assertEquals(SempApprovalsPhase.LOADING, vm.state.value.phase)
        runCurrent()

        assertEquals(listOf(false), fake.listCalls.drop(1).map { it.first })
        assertEquals(
            listOf(SempDecisionState.CONFLICT, SempDecisionState.REJECTED),
            vm.state.value.items.map { it.decision },
        )
        assertEquals("approval.conflict.deleted", vm.state.value.items.first().conflictKey)
        vm.close()
    }

    @Test fun `choosing the tab that is open reads nothing again`() = runTest(dispatcher) {
        val fake = FakeSempApprovalRepository()
        val vm = approvals(fake)
        runCurrent()

        vm.onAction(SempApprovalsAction.SetTab(SempApprovalsTab.PENDING))
        runCurrent()

        assertEquals(1, fake.listCalls.size)
        vm.close()
    }

    @Test fun `approving follows the request from queued to carried out and counts what still waits`() =
        runTest(dispatcher) {
            val fake = FakeSempApprovalRepository()
            fake.getAnswers += RepositoryResult.Content(approved(queued))
            fake.getAnswers += RepositoryResult.Content(approved(done))
            val vm = approvals(fake)
            runCurrent()

            vm.onAction(SempApprovalsAction.Decide("ap1", approve = true))
            runCurrent()
            assertEquals(SempDecisionState.QUEUED, vm.state.value.items.single().decision)

            advanceTimeBy(1_600)
            assertEquals(SempDecisionState.QUEUED, vm.state.value.items.single().decision)
            advanceTimeBy(1_600)
            assertEquals(SempDecisionState.EXECUTED, vm.state.value.items.single().decision)
            assertEquals(listOf("ap1" to true), fake.decisions)
            vm.close()
        }

    @Test fun `a refresh brings new requests and keeps what was decided here`() = runTest(dispatcher) {
        val fake = FakeSempApprovalRepository()
        fake.decideAnswer = RepositoryResult.Content(sempApproval(status = SempApprovalStatus.REJECTED))
        val vm = approvals(fake)
        runCurrent()
        vm.onAction(SempApprovalsAction.Decide("ap1", approve = false))
        runCurrent()

        fake.pending = mutableListOf(sempApproval("ap2"))
        vm.onAction(SempApprovalsAction.Refresh)
        runCurrent()
        val decisions = vm.state.value.items.associate { it.id to it.decision }
        assertEquals(mapOf("ap1" to SempDecisionState.REJECTED, "ap2" to SempDecisionState.PENDING), decisions)

        fake.pending.clear()
        vm.onAction(SempApprovalsAction.Refresh)
        runCurrent()
        assertEquals(listOf("ap1"), vm.state.value.items.map { it.id })

        fake.listAnswer = sempFailure()
        vm.onAction(SempApprovalsAction.Refresh)
        runCurrent()
        assertEquals(SempApprovalsPhase.READY, vm.state.value.phase)
        vm.close()
    }

    private fun page(next: String?, vararg minutes: Int) = RepositoryResult.Content(
        SempApprovalsPage(minutes.map { sempApproval("a$it").copy(requestedAt = "2026-12-22T10:$it:00Z") }, next),
    )

    @Test fun `more requests asked for during a refresh are those after its page`() = runTest(dispatcher) {
        val fake = FakeSempApprovalRepository()
        fake.listAnswer = page("c1", 20, 10)
        val vm = approvals(fake)
        runCurrent()

        val refresh = CompletableDeferred<Unit>()
        fake.holdNextList = refresh
        fake.listAnswer = page("c4", 50, 40)
        vm.onAction(SempApprovalsAction.Refresh)
        runCurrent()
        vm.onAction(SempApprovalsAction.LoadMore)
        fake.listAnswer = page("c2", 30, 20)
        runCurrent()
        assertTrue(vm.state.value.loadingMore)
        refresh.complete(Unit)
        runCurrent()

        assertEquals(true to "c4", fake.listCalls.last())
        assertEquals(listOf("a50", "a40", "a30", "a20"), vm.state.value.items.map { it.id })
        assertFalse(vm.state.value.loadingMore)
        vm.close()
    }

    @Test fun `a refresh with more new requests than a page goes on from that page`() = runTest(dispatcher) {
        val fake = FakeSempApprovalRepository()
        fake.listAnswer = page("c1", 20, 10)
        val vm = approvals(fake)
        runCurrent()

        fake.listAnswer = page("c4", 50, 40)
        vm.onAction(SempApprovalsAction.Refresh)
        runCurrent()
        assertEquals(listOf("a50", "a40"), vm.state.value.items.map { it.id })

        fake.listAnswer = page("c2", 30, 20)
        vm.onAction(SempApprovalsAction.LoadMore)
        runCurrent()
        assertEquals(true to "c4", fake.listCalls.last())
        assertEquals(listOf("a50", "a40", "a30", "a20"), vm.state.value.items.map { it.id })

        // A page that reaches what is shown keeps the older ones and their place in the list.
        fake.listAnswer = page("c5", 55, 50)
        vm.onAction(SempApprovalsAction.Refresh)
        runCurrent()
        assertEquals(listOf("a55", "a50", "a40", "a30", "a20"), vm.state.value.items.map { it.id })
        vm.onAction(SempApprovalsAction.LoadMore)
        runCurrent()
        assertEquals(true to "c2", fake.listCalls.last())
        vm.close()
    }

    @Test fun `a change of the requests reads the list again and one during the first read is not lost`() =
        runTest(dispatcher) {
            val fake = FakeSempApprovalRepository()
            val changes = MutableSharedFlow<Unit>()
            val vm = sempFactory(approvals = fake, approvalChanges = changes).approvalsViewModel(null, null)
            runCurrent()
            assertEquals(listOf("ap1"), vm.state.value.items.map { it.id })

            fake.pending = mutableListOf(sempApproval("ap2"))
            changes.emit(Unit)
            runCurrent()
            assertEquals(listOf("ap2"), vm.state.value.items.map { it.id })

            fake.listDelay = 100
            vm.onAction(SempApprovalsAction.Retry)
            runCurrent()
            changes.emit(Unit)
            advanceTimeBy(50)
            assertEquals(SempApprovalsPhase.LOADING, vm.state.value.phase)
            val reads = fake.listCalls.size
            advanceTimeBy(200)
            assertEquals(SempApprovalsPhase.READY, vm.state.value.phase)
            assertEquals(reads + 1, fake.listCalls.size)
            vm.close()
        }

    @Test fun `a request that conflicted when it was carried out says so`() = runTest(dispatcher) {
        val fake = FakeSempApprovalRepository()
        fake.getAnswers += RepositoryResult.Content(
            sempApproval(status = SempApprovalStatus.APPROVED, execution = SempApprovalExecution.CONFLICT)
                .copy(conflictKey = "approval.conflict.deleted"),
        )
        val vm = approvals(fake)
        runCurrent()

        vm.onAction(SempApprovalsAction.Decide("ap1", approve = true))
        runCurrent()
        advanceTimeBy(1_600)

        assertEquals(SempDecisionState.CONFLICT, vm.state.value.items.single().decision)
        assertEquals("approval.conflict.deleted", vm.state.value.items.single().conflictKey)
        vm.close()
    }

    @Test fun `rejecting is final at once and a failed decision leaves the request pending`() = runTest(dispatcher) {
        val fake = FakeSempApprovalRepository()
        fake.decideAnswer = RepositoryResult.Content(sempApproval(status = SempApprovalStatus.REJECTED))
        val vm = approvals(fake)
        runCurrent()
        vm.onAction(SempApprovalsAction.Decide("ap1", approve = false))
        runCurrent()
        assertEquals(SempDecisionState.REJECTED, vm.state.value.items.single().decision)
        assertEquals(listOf("ap1" to false), fake.decisions)

        val failing = FakeSempApprovalRepository()
        failing.decideAnswer = sempFailure(FailureKind.UNAVAILABLE)
        val other = approvals(failing)
        runCurrent()
        other.onAction(SempApprovalsAction.Decide("ap1", approve = true))
        runCurrent()
        val item = other.state.value.items.single()
        assertEquals(SempDecisionState.PENDING, item.decision)
        assertTrue(item.decisionFailed)
        assertEquals(FailureKind.UNAVAILABLE, item.decisionFailure)
        vm.close()
        other.close()
    }

    @Test fun `a request is not decided twice while a decision is on its way`() = runTest(dispatcher) {
        val fake = FakeSempApprovalRepository()
        val vm = approvals(fake)
        runCurrent()

        vm.onAction(SempApprovalsAction.Decide("ap1", approve = true))
        vm.onAction(SempApprovalsAction.Decide("ap1", approve = false))
        runCurrent()

        assertEquals(listOf("ap1" to true), fake.decisions)
        vm.close()
    }

    @Test fun `a request that is not in the list is not decided`() = runTest(dispatcher) {
        val fake = FakeSempApprovalRepository()
        val vm = approvals(fake)
        runCurrent()

        vm.onAction(SempApprovalsAction.Decide("missing", approve = true))
        runCurrent()

        assertTrue(fake.decisions.isEmpty())
        vm.close()
    }

    @Test fun `details open and close and the thread and run of a request are opened by the app`() =
        runTest(dispatcher) {
            val vm = approvals(FakeSempApprovalRepository())
            val effects = effectsOf(vm)
            runCurrent()

            vm.onAction(SempApprovalsAction.ToggleDetails("ap1"))
            assertTrue("ap1" in vm.state.value.expanded)
            vm.onAction(SempApprovalsAction.ToggleDetails("ap1"))
            assertFalse("ap1" in vm.state.value.expanded)
            vm.onAction(SempApprovalsAction.OpenThread("ap1"))
            vm.onAction(SempApprovalsAction.OpenRun("ap1"))
            vm.onAction(SempApprovalsAction.OpenThread("missing"))
            runCurrent()

            assertEquals(listOf(SempApprovalsEffect.OpenThread("t1"), SempApprovalsEffect.OpenRun("r1", null)), effects)
            vm.close()
        }

    @Test fun `more requests are added after the ones shown`() = runTest(dispatcher) {
        val fake = FakeSempApprovalRepository()
        fake.listAnswer = RepositoryResult.Content(SempApprovalsPage(listOf(sempApproval("a1")), "next"))
        val vm = approvals(fake)
        runCurrent()
        assertTrue(vm.state.value.hasMore)

        fake.listAnswer = RepositoryResult.Content(SempApprovalsPage(listOf(sempApproval("a2")), null))
        vm.onAction(SempApprovalsAction.LoadMore)
        runCurrent()

        assertEquals(listOf("a1", "a2"), vm.state.value.items.map { it.id })
        assertFalse(vm.state.value.hasMore)
        assertEquals(true to "next", fake.listCalls.last())
        vm.close()
    }

    @Test fun `a failure keeps its reason and retry reads the queue again`() = runTest(dispatcher) {
        val fake = FakeSempApprovalRepository()
        fake.listAnswer = sempFailure(FailureKind.UNAUTHORIZED)
        val vm = approvals(fake)
        runCurrent()
        assertEquals(SempApprovalsPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.UNAUTHORIZED, vm.state.value.failure)

        fake.listAnswer = null
        vm.onAction(SempApprovalsAction.Retry)
        runCurrent()

        assertEquals(SempApprovalsPhase.READY, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `a closed screen ignores actions`() = runTest(dispatcher) {
        val fake = FakeSempApprovalRepository()
        val vm = approvals(fake)
        runCurrent()
        vm.close()

        vm.onAction(SempApprovalsAction.Decide("ap1", approve = true))
        runCurrent()

        assertTrue(fake.decisions.isEmpty())
    }

    private fun inFamily(id: String, at: String = "2026-10-22T08:00:00.000Z") =
        sempApproval(id).copy(requestedAt = at, runId = "run-$id", threadId = null, threadTitle = null)

    @Test fun `a request of an owned space is listed by time with the space's name`() = runTest(dispatcher) {
        val spaces = FakeSempSpaces(FAMILY, TEAM)
        spaces.approvalsOf(FAMILY.id).pending += inFamily("s1", at = "2026-10-20T08:00:00.000Z")
        val vm = sempFactory(spaces = spaces).approvalsViewModel(null, null)
        runCurrent()

        assertEquals(listOf("ap1" to null, "s1" to "Rodina"), vm.state.value.items.map { it.id to it.spaceName })
        assertEquals(FAMILY.id, vm.state.value.items.last().spaceId)
        assertEquals(2, vm.state.value.pendingCount)
        assertEquals(setOf(FAMILY.id), spaces.asked)
        vm.close()
    }

    @Test fun `a request of a space is decided and followed there and its run opens there`() = runTest(dispatcher) {
        val spaces = FakeSempSpaces(FAMILY)
        val inSpace = spaces.approvalsOf(FAMILY.id)
        inSpace.pending += inFamily("s1")
        val answered = inFamily("s1").copy(status = SempApprovalStatus.APPROVED, execution = queued)
        inSpace.decideAnswer = RepositoryResult.Content(answered)
        inSpace.getAnswers += RepositoryResult.Content(answered.copy(execution = done))
        val personal = FakeSempApprovalRepository()
        val vm = sempFactory(approvals = personal, spaces = spaces).approvalsViewModel(null, null)
        val effects = effectsOf(vm)
        runCurrent()

        vm.onAction(SempApprovalsAction.Decide("s1", approve = true))
        runCurrent()
        advanceTimeBy(1_600)
        val item = vm.state.value.items.first()
        assertEquals(SempDecisionState.EXECUTED, item.decision)
        assertEquals("Rodina", item.spaceName)
        assertEquals(listOf("s1" to true), inSpace.decisions)
        assertEquals(1, inSpace.getCalls)
        assertTrue(personal.decisions.isEmpty())
        assertEquals(0, personal.getCalls)

        vm.onAction(SempApprovalsAction.OpenRun("s1"))
        vm.onAction(SempApprovalsAction.OpenThread("s1"))
        runCurrent()
        assertEquals(listOf<SempApprovalsEffect>(SempApprovalsEffect.OpenRun("run-s1", FAMILY.id)), effects)
        vm.close()
    }

    @Test fun `a space that fails is named beside the personal requests also when more is read`() =
        runTest(dispatcher) {
            val spaces = FakeSempSpaces(FAMILY)
            val inSpace = spaces.approvalsOf(FAMILY.id)
            inSpace.listAnswer = sempFailure(FailureKind.UNAVAILABLE)
            val vm = sempFactory(spaces = spaces).approvalsViewModel(null, null)
            runCurrent()
            assertEquals(SempApprovalsPhase.READY, vm.state.value.phase)
            assertEquals(listOf("ap1"), vm.state.value.items.map { it.id })
            assertEquals(listOf("Rodina"), vm.state.value.unavailableSpaces)

            inSpace.listAnswer = RepositoryResult.Content(SempApprovalsPage(listOf(inFamily("s1")), "next"))
            vm.onAction(SempApprovalsAction.Retry)
            runCurrent()
            assertTrue(vm.state.value.unavailableSpaces.isEmpty())
            assertEquals(listOf("s1"), vm.state.value.items.map { it.id })
            assertTrue(vm.state.value.hasMore)

            inSpace.listAnswer = sempFailure(FailureKind.UNAVAILABLE)
            vm.onAction(SempApprovalsAction.LoadMore)
            runCurrent()
            assertEquals(listOf("s1", "ap1"), vm.state.value.items.map { it.id })
            assertEquals(listOf("Rodina"), vm.state.value.unavailableSpaces)
            assertFalse(vm.state.value.hasMore)
            vm.close()
        }

    @Test fun `the requests of a lost space leave the list and are not followed any more`() = runTest(dispatcher) {
        val spaces = FakeSempSpaces(FAMILY)
        val inSpace = spaces.approvalsOf(FAMILY.id)
        inSpace.pending += inFamily("s1")
        inSpace.decideAnswer = RepositoryResult.Content(approved(queued).copy(id = "s1"))
        val vm = sempFactory(spaces = spaces).approvalsViewModel("s1", FAMILY.id)
        runCurrent()
        vm.onAction(SempApprovalsAction.Decide("s1", approve = true))
        runCurrent()
        val reads = inSpace.getCalls

        spaces.lose(FAMILY.id)
        runCurrent()
        advanceTimeBy(5_000)

        assertEquals(listOf("ap1"), vm.state.value.items.map { it.id })
        assertEquals(1, vm.state.value.pendingCount)
        assertEquals(reads, inSpace.getCalls)
        vm.close()
    }

    @Test fun `a lost space leaves the rest of the list as it is without reading it again`() = runTest(dispatcher) {
        val spaces = FakeSempSpaces(FAMILY, OWNED_TEAM)
        spaces.approvalsOf(FAMILY.id).pending += inFamily("s1")
        spaces.approvalsOf(OWNED_TEAM.id).listAnswer = sempFailure(FailureKind.UNAVAILABLE)
        val personal = FakeSempApprovalRepository()
        personal.decideAnswer = RepositoryResult.Content(sempApproval(status = SempApprovalStatus.REJECTED))
        val vm = sempFactory(approvals = personal, spaces = spaces).approvalsViewModel(null, null)
        runCurrent()
        assertEquals(listOf(OWNED_TEAM.name), vm.state.value.unavailableSpaces)
        vm.onAction(SempApprovalsAction.Decide("ap1", approve = false))
        runCurrent()
        val lists = personal.listCalls.size

        spaces.gate = CompletableDeferred()
        spaces.lose(FAMILY.id)
        spaces.lose(OWNED_TEAM.id)
        runCurrent()

        assertEquals(SempApprovalsPhase.READY, vm.state.value.phase)
        assertEquals(listOf("ap1" to SempDecisionState.REJECTED), vm.state.value.items.map { it.id to it.decision })
        assertTrue(vm.state.value.unavailableSpaces.isEmpty())
        assertEquals(lists, personal.listCalls.size)
        vm.close()
    }

    @Test fun `a count a decision began before a space was lost does not replace the newer one`() =
        runTest(dispatcher) {
            val spaces = FakeSempSpaces(FAMILY)
            spaces.approvalsOf(FAMILY.id).pending += inFamily("s1")
            val personal = FakeSempApprovalRepository()
            personal.decideAnswer = RepositoryResult.Content(sempApproval(status = SempApprovalStatus.REJECTED))
            val vm = sempFactory(approvals = personal, spaces = spaces).approvalsViewModel(null, null)
            runCurrent()
            assertEquals(2, vm.state.value.pendingCount)
            val earlier = CompletableDeferred<Unit>()
            spaces.gate = earlier
            vm.onAction(SempApprovalsAction.Decide("ap1", approve = false))
            runCurrent()

            spaces.gate = null
            spaces.lose(FAMILY.id)
            runCurrent()
            earlier.complete(Unit)
            runCurrent()

            assertEquals(1, vm.state.value.pendingCount)
            vm.close()
        }

    @Test fun `a space lost while the list or more of it is read does not come back with the answer`() =
        runTest(dispatcher) {
            val spaces = FakeSempSpaces(FAMILY)
            val inSpace = spaces.approvalsOf(FAMILY.id)
            inSpace.pending += inFamily("s1")
            val first = CompletableDeferred<Unit>()
            spaces.gate = first
            val vm = sempFactory(spaces = spaces).approvalsViewModel(null, null)
            runCurrent()
            spaces.lose(FAMILY.id)
            spaces.gate = null
            first.complete(Unit)
            runCurrent()
            assertEquals(listOf("ap1"), vm.state.value.items.map { it.id })
            vm.close()

            spaces.answer = RepositoryResult.Content(listOf(FAMILY))
            inSpace.listAnswer = RepositoryResult.Content(SempApprovalsPage(listOf(inFamily("s1")), "next"))
            val paged = sempFactory(spaces = spaces).approvalsViewModel(null, null)
            runCurrent()
            assertEquals(listOf("s1"), paged.state.value.items.map { it.id })
            val more = CompletableDeferred<Unit>()
            spaces.gate = more
            paged.onAction(SempApprovalsAction.LoadMore)
            runCurrent()
            spaces.lose(FAMILY.id)
            spaces.gate = null
            more.complete(Unit)
            runCurrent()
            assertEquals(listOf("ap1"), paged.state.value.items.map { it.id })
            assertFalse(paged.state.value.hasMore)
            assertFalse(paged.state.value.loadingMore)
            paged.close()
        }

    @Test fun `the request a queue opened with stays on top once when more brings it again`() = runTest(dispatcher) {
        val fake = FakeSempApprovalRepository()
        fake.getAnswers += RepositoryResult.Content(sempApproval("a2"))
        fake.listAnswer = RepositoryResult.Content(SempApprovalsPage(listOf(sempApproval("a1")), "next"))
        val vm = sempFactory(approvals = fake).approvalsViewModel("a2", null)
        runCurrent()

        val more = listOf(sempApproval("a2"), sempApproval("a3"))
        fake.listAnswer = RepositoryResult.Content(SempApprovalsPage(more, null))
        vm.onAction(SempApprovalsAction.LoadMore)
        runCurrent()

        assertEquals(listOf("a2", "a1", "a3"), vm.state.value.items.map { it.id })
        vm.close()
    }

    @Test fun `a queue opened with a request shows it first with its details until the tab is left`() =
        runTest(dispatcher) {
            val spaces = FakeSempSpaces(FAMILY)
            val inSpace = spaces.approvalsOf(FAMILY.id)
            inSpace.pending += inFamily("s1", at = "2026-10-20T08:00:00.000Z")
            val vm = sempFactory(spaces = spaces).approvalsViewModel("s1", FAMILY.id)
            runCurrent()
            assertEquals(listOf("s1" to "Rodina", "ap1" to null), vm.state.value.items.map { it.id to it.spaceName })
            assertEquals(setOf("s1"), vm.state.value.expanded)

            vm.onAction(SempApprovalsAction.SetTab(SempApprovalsTab.DECIDED))
            vm.onAction(SempApprovalsAction.SetTab(SempApprovalsTab.PENDING))
            runCurrent()
            assertEquals(listOf("ap1", "s1"), vm.state.value.items.map { it.id })
            vm.close()
        }

    @Test fun `a queue opened with a personal request asks the personal tenant and shows it also when decided`() =
        runTest(dispatcher) {
            val spaces = FakeSempSpaces(FAMILY)
            val fake = FakeSempApprovalRepository()
            fake.getAnswers += RepositoryResult.Content(approved(done).copy(id = "old"))
            val vm = sempFactory(approvals = fake, spaces = spaces).approvalsViewModel("old", null)
            runCurrent()

            assertEquals(listOf("old", "ap1"), vm.state.value.items.map { it.id })
            assertEquals(SempDecisionState.EXECUTED, vm.state.value.items.first().decision)
            assertEquals(0, spaces.approvalsOf(FAMILY.id).getCalls)
            vm.close()
        }

    @Test fun `a queue opened with a request that is gone shows the others`() = runTest(dispatcher) {
        val fake = FakeSempApprovalRepository()
        fake.getAnswers += sempFailure(FailureKind.NOT_FOUND)
        val vm = sempFactory(approvals = fake).approvalsViewModel("gone", null)
        runCurrent()

        assertEquals(SempApprovalsPhase.READY, vm.state.value.phase)
        assertEquals(listOf("ap1"), vm.state.value.items.map { it.id })
        vm.close()
    }

    private fun spacePage(next: String?, vararg minutes: Int) = RepositoryResult.Content(
        SempApprovalsPage(minutes.map { inFamily("s$it", at = "2026-12-22T10:$it:00Z") }, next),
    )

    private fun ids(vm: SempApprovalsViewModel) = vm.state.value.items.map { it.id }

    @Test fun `a space that answers again after more was read is paged from the refreshed page`() =
        runTest(dispatcher) {
            val spaces = FakeSempSpaces(FAMILY)
            val inSpace = spaces.approvalsOf(FAMILY.id)
            inSpace.listAnswer = sempFailure(FailureKind.UNAVAILABLE)
            val personal = FakeSempApprovalRepository()
            personal.listAnswer = page("c1", 50, 40)
            val vm = sempFactory(approvals = personal, spaces = spaces).approvalsViewModel(null, null)
            runCurrent()
            personal.listAnswer = page(null, 30)
            vm.onAction(SempApprovalsAction.LoadMore)
            runCurrent()
            assertEquals(listOf("a50", "a40", "a30"), ids(vm))
            assertEquals(listOf("Rodina"), vm.state.value.unavailableSpaces)

            personal.listAnswer = page("c1", 50, 40)
            inSpace.listAnswer = spacePage("n1", 45)
            vm.onAction(SempApprovalsAction.Refresh)
            runCurrent()
            assertTrue(vm.state.value.unavailableSpaces.isEmpty())
            assertTrue(vm.state.value.hasMore)

            personal.listAnswer = page(null, 30)
            inSpace.listAnswer = spacePage(null, 35)
            repeat(2) {
                vm.onAction(SempApprovalsAction.LoadMore)
                runCurrent()
            }
            assertEquals(listOf("a50", "s45", "a40", "s35", "a30"), ids(vm))
            assertFalse(vm.state.value.hasMore)
            vm.close()
        }

    @Test fun `more requests keep the order when a space was not read by the refresh before`() = runTest(dispatcher) {
        val spaces = FakeSempSpaces(FAMILY)
        val inSpace = spaces.approvalsOf(FAMILY.id)
        inSpace.listAnswer = spacePage(null, 15)
        val personal = FakeSempApprovalRepository()
        personal.listAnswer = page(null, 20, 10)
        val vm = sempFactory(approvals = personal, spaces = spaces).approvalsViewModel(null, null)
        runCurrent()

        inSpace.listAnswer = sempFailure(FailureKind.UNAVAILABLE)
        personal.listAnswer = page("c5", 50, 40)
        vm.onAction(SempApprovalsAction.Refresh)
        runCurrent()
        personal.listAnswer = page(null, 30, 20, 10)
        vm.onAction(SempApprovalsAction.LoadMore)
        runCurrent()

        assertEquals(listOf("a50", "a40", "a30", "a20", "s15", "a10"), ids(vm))
        vm.close()
    }

    @Test fun `the requests of the spaces stay when the spaces cannot be read again`() = runTest(dispatcher) {
        val spaces = FakeSempSpaces(FAMILY)
        spaces.approvalsOf(FAMILY.id).listAnswer = spacePage(null, 15)
        val personal = FakeSempApprovalRepository()
        personal.listAnswer = page(null, 20, 10)
        val vm = sempFactory(approvals = personal, spaces = spaces).approvalsViewModel(null, null)
        runCurrent()

        spaces.answer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        vm.onAction(SempApprovalsAction.Refresh)
        runCurrent()

        assertEquals(listOf("a20", "s15", "a10"), ids(vm))
        vm.close()
    }

    @Test fun `a request a space got while it could not be read is shown once the space answers`() =
        runTest(dispatcher) {
            val spaces = FakeSempSpaces(FAMILY)
            val inSpace = spaces.approvalsOf(FAMILY.id)
            inSpace.listAnswer = spacePage("n1", 45)
            val personal = FakeSempApprovalRepository()
            personal.listAnswer = page("c1", 50, 40)
            val vm = sempFactory(approvals = personal, spaces = spaces).approvalsViewModel(null, null)
            runCurrent()

            inSpace.listAnswer = sempFailure(FailureKind.UNAVAILABLE)
            personal.listAnswer = page("c1", 57, 56, 50)
            vm.onAction(SempApprovalsAction.Refresh)
            runCurrent()

            inSpace.listAnswer = spacePage("n1", 55, 45)
            personal.listAnswer = page("c2", 59, 58, 57)
            vm.onAction(SempApprovalsAction.Refresh)
            runCurrent()
            personal.listAnswer = page("c1", 56, 50)
            vm.onAction(SempApprovalsAction.LoadMore)
            runCurrent()

            assertEquals(listOf("a59", "a58", "a57", "a56", "s55", "a50"), ids(vm))
            vm.close()
        }

    @Test fun `the older requests of a space owned again after it was lost are read again`() = runTest(dispatcher) {
        val spaces = FakeSempSpaces(FAMILY)
        val inSpace = spaces.approvalsOf(FAMILY.id)
        inSpace.listAnswer = spacePage(null, 45, 35)
        val personal = FakeSempApprovalRepository()
        personal.listAnswer = page("c1", 50, 40)
        val vm = sempFactory(approvals = personal, spaces = spaces).approvalsViewModel(null, null)
        runCurrent()

        spaces.lose(FAMILY.id)
        runCurrent()
        assertEquals(listOf("a50", "a40"), ids(vm))
        spaces.answer = RepositoryResult.Content(listOf(FAMILY))
        vm.onAction(SempApprovalsAction.Refresh)
        runCurrent()
        personal.listAnswer = page(null, 30)
        vm.onAction(SempApprovalsAction.LoadMore)
        runCurrent()

        assertEquals(listOf("a50", "s45", "a40", "s35", "a30"), ids(vm))
        vm.close()
    }
}
