package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempRunStatus
import cz.alldots.app.domain.SempRunStepsPage
import cz.alldots.app.domain.SempRunTrigger
import cz.alldots.app.domain.SempRunUsage
import kotlinx.coroutines.ExperimentalCoroutinesApi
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

private fun failedTick() = sempRun(SempRunStatus.ERROR, SempRunTrigger.TICK)

@OptIn(ExperimentalCoroutinesApi::class)
class SempRunViewModelTest : MainDispatcherTest() {

    private fun run(runs: FakeSempRunRepository, messageId: String? = null) =
        sempAgentFactory(runs = runs).runViewModel("r1", messageId)

    private fun TestScope.effectsOf(vm: SempRunViewModel): List<SempRunEffect> {
        val list = mutableListOf<SempRunEffect>()
        backgroundScope.launch { vm.effects.toList(list) }
        return list
    }

    @Test fun `a finished run shows how it started went and what it cost`() = runTest(dispatcher) {
        val usage = listOf(SempRunUsage("Claude Sonnet", 2, 6_180, 240, 0.021))
        val runs = FakeSempRunRepository(
            runAnswer = RepositoryResult.Content(
                sempRun().copy(usage = usage, approvalCount = 2, pendingApprovalCount = 1),
            ),
            stepsAnswer = RepositoryResult.Content(
                SempRunStepsPage(listOf(sempRunStep("1"), sempRunStep("2")), null, true),
            ),
        )
        val vm = run(runs, "m1")
        assertEquals(SempRunPhase.LOADING, vm.state.value.phase)
        runCurrent()

        val state = vm.state.value
        assertEquals(SempRunPhase.READY, state.phase)
        assertEquals("Move the invoice", state.run?.title)
        assertEquals(SempRunDisplay.DONE, state.run?.display)
        assertEquals(SempRunTriggerKind.USER, state.run?.trigger)
        assertEquals(4_100L, state.run?.durationMs)
        assertEquals(2, state.run?.approvalCount)
        assertEquals(1, state.run?.pendingApprovalCount)
        assertEquals(0.021, state.run?.totalCostUsd)
        assertNull(state.run?.result)
        assertFalse(state.inSpace)
        assertEquals("Claude Sonnet", state.run?.usage?.single()?.modelName)
        assertEquals(SempStepsPhase.READY, state.stepsPhase)
        assertEquals(listOf("Step 1", "Step 2"), state.steps.map { it.title })
        assertTrue(state.historyTruncated)
        assertEquals(listOf(Triple<String, String?, String?>("r1", "m1", null)), runs.stepCalls)
        vm.close()
    }

    @Test fun `a run that is still going is read again until it ends`() = runTest(dispatcher) {
        val runs = FakeSempRunRepository()
        runs.runAnswers += RepositoryResult.Content(sempRun(SempRunStatus.RUNNING))
        runs.runAnswers += RepositoryResult.Content(sempRun(SempRunStatus.RUNNING))
        runs.runAnswers += RepositoryResult.Content(sempRun(SempRunStatus.DONE))
        val vm = run(runs)
        runCurrent()
        assertEquals(SempRunDisplay.RUNNING, vm.state.value.run?.display)

        advanceTimeBy(2_100)
        assertEquals(SempRunDisplay.RUNNING, vm.state.value.run?.display)
        advanceTimeBy(2_100)
        assertEquals(SempRunDisplay.DONE, vm.state.value.run?.display)
        val calls = runs.runCalls
        advanceTimeBy(30_000)

        assertEquals(calls, runs.runCalls)
        vm.close()
    }

    @Test fun `a run that cannot be read is an error with its reason and retry reads it again`() = runTest(dispatcher) {
        val runs = FakeSempRunRepository(runAnswer = sempFailure(FailureKind.NOT_FOUND))
        val vm = run(runs)
        runCurrent()
        assertEquals(SempRunPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.NOT_FOUND, vm.state.value.failure)

        runs.runAnswer = RepositoryResult.Content(sempRun())
        vm.onAction(SempRunAction.Retry)
        runCurrent()

        assertEquals(SempRunPhase.READY, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `steps that cannot be read leave the run itself shown`() = runTest(dispatcher) {
        val vm = run(FakeSempRunRepository(stepsAnswer = sempFailure()))
        runCurrent()

        assertEquals(SempRunPhase.READY, vm.state.value.phase)
        assertEquals(SempStepsPhase.ERROR, vm.state.value.stepsPhase)
        vm.close()
    }

    @Test fun `only a failed run of an automatic task that nothing retried can be retried`() = runTest(dispatcher) {
        val failedTick = sempRun(SempRunStatus.ERROR, SempRunTrigger.TICK)
        val retried = failedTick.copy(retriedByRunId = "r2")
        val chat = sempRun(SempRunStatus.ERROR, SempRunTrigger.USER)

        listOf(failedTick to true, retried to false, chat to false).forEach { (answer, expected) ->
            val vm = run(FakeSempRunRepository(runAnswer = RepositoryResult.Content(answer)))
            runCurrent()
            assertEquals(expected, vm.state.value.run?.canRetry)
            vm.close()
        }
    }

    @Test fun `retrying a run asks the server and reads the run again`() = runTest(dispatcher) {
        val runs = FakeSempRunRepository(runAnswer = RepositoryResult.Content(failedTick()))
        val vm = run(runs)
        runCurrent()

        vm.onAction(SempRunAction.RetryRun)
        runCurrent()

        assertEquals(listOf("r1"), runs.retried)
        assertFalse(vm.state.value.retrying)
        assertFalse(vm.state.value.retryFailed)
        assertEquals(2, runs.runCalls)
        vm.close()
    }

    @Test fun `a retry the server refused is shown and a run that cannot be retried is not asked`() =
        runTest(dispatcher) {
            val runs = FakeSempRunRepository(runAnswer = RepositoryResult.Content(failedTick()))
            runs.retryAnswer = sempFailure(FailureKind.REJECTED)
            val vm = run(runs)
            runCurrent()

            vm.onAction(SempRunAction.RetryRun)
            runCurrent()
            assertTrue(vm.state.value.retryFailed)
            vm.close()

            val done = FakeSempRunRepository()
            val other = run(done)
            runCurrent()
            other.onAction(SempRunAction.RetryRun)
            runCurrent()
            assertTrue(done.retried.isEmpty())
            other.close()
        }

    @Test fun `the thread and the approvals are opened by the app`() = runTest(dispatcher) {
        val vm = run(FakeSempRunRepository())
        val effects = effectsOf(vm)
        runCurrent()

        vm.onAction(SempRunAction.OpenThread)
        vm.onAction(SempRunAction.OpenApprovals)
        runCurrent()

        assertEquals(listOf(SempRunEffect.OpenThread("t1"), SempRunEffect.OpenApprovals), effects)
        vm.close()
    }

    @Test fun `a closed screen ignores actions`() = runTest(dispatcher) {
        val runs = FakeSempRunRepository()
        val vm = run(runs)
        runCurrent()
        vm.close()

        vm.onAction(SempRunAction.Retry)
        runCurrent()

        assertEquals(1, runs.runCalls)
    }

    private fun TestScope.spaceRun(fixture: SempSpaceFixture, runs: FakeSempRunRepository): SempRunViewModel {
        val vm = sempAgentFactory(runs = runs, space = fixture.space).runViewModel("r1", null)
        runCurrent()
        return vm
    }

    /** A run as the server tells it in a space: without a cost. */
    private fun spaceRuns(status: SempRunStatus = SempRunStatus.DONE) = FakeSempRunRepository(
        runAnswer = RepositoryResult.Content(sempRun(status, SempRunTrigger.TICK).copy(totalCostUsd = null)),
        stepsAnswer = RepositoryResult.Content(SempRunStepsPage(listOf(sempRunStep("1")), null, false)),
    )

    @Test fun `a run of a space shows every member its result and only the owner its steps`() = runTest(dispatcher) {
        val steps = mapOf(SpaceRole.VIEWER to 0, SpaceRole.EDITOR to 0, SpaceRole.OWNER to 1)
        for ((role, count) in steps) {
            val runs = spaceRuns()
            val vm = spaceRun(SempSpaceFixture(role), runs)

            val state = vm.state.value
            assertEquals(SempRunPhase.READY, state.phase, "$role")
            assertTrue(state.inSpace, "$role")
            assertEquals("The invoice is moved.", state.run?.result, "$role")
            assertEquals(4_100L, state.run?.durationMs, "$role")
            assertNull(state.run?.totalCostUsd, "$role")
            assertNull(state.run?.threadId, "$role")
            assertEquals(count, runs.stepCalls.size, "$role")
            assertEquals(count, state.steps.size, "$role")
            assertEquals(if (count == 0) SempStepsPhase.NONE else SempStepsPhase.READY, state.stepsPhase, "$role")
            vm.close()
        }
    }

    @Test fun `only the owner of the space retries a failed run`() = runTest(dispatcher) {
        for ((role, offered) in listOf(SpaceRole.EDITOR to false, SpaceRole.OWNER to true)) {
            val runs = spaceRuns(SempRunStatus.ERROR)
            val vm = spaceRun(SempSpaceFixture(role), runs)
            assertEquals(offered, vm.state.value.run?.canRetry, "$role")

            vm.onAction(SempRunAction.RetryRun)
            runCurrent()

            assertEquals(if (offered) listOf("r1") else emptyList(), runs.retried, "$role")
            vm.close()
        }
    }

    @Test fun `a run of a space opens neither a thread nor the approvals`() = runTest(dispatcher) {
        val vm = spaceRun(SempSpaceFixture(SpaceRole.OWNER), spaceRuns())
        val effects = effectsOf(vm)

        vm.onAction(SempRunAction.OpenThread)
        vm.onAction(SempRunAction.OpenApprovals)
        runCurrent()

        assertTrue(effects.isEmpty())
        vm.close()
    }

    @Test fun `the steps leave with the ownership and come with it`() = runTest(dispatcher) {
        val fixture = SempSpaceFixture(SpaceRole.OWNER)
        val runs = spaceRuns(SempRunStatus.ERROR)
        val vm = spaceRun(fixture, runs)
        assertEquals(1, vm.state.value.steps.size)
        fixture.serverRole = SpaceRole.EDITOR
        fixture.keptRole = SpaceRole.EDITOR

        fixture.access.ownerRefused()
        runCurrent()

        assertEquals(1, fixture.serverReads)
        assertTrue(vm.state.value.steps.isEmpty())
        assertEquals(SempStepsPhase.NONE, vm.state.value.stepsPhase)
        assertEquals(false, vm.state.value.run?.canRetry)
        assertEquals(SempRunPhase.READY, vm.state.value.phase)

        fixture.keptRole = SpaceRole.OWNER
        fixture.access.refresh()
        runCurrent()

        assertEquals(1, vm.state.value.steps.size)
        assertEquals(true, vm.state.value.run?.canRetry)
        vm.close()
    }
}
