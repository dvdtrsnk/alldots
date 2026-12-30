package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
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

@OptIn(ExperimentalCoroutinesApi::class)
class NoteEditorSharedRecordTest : NoteEditorTest() {
    @Test fun `a shared record stays read only while it is identified and rejects edits`() = runTest(dispatcher) {
        val gate = CompletableDeferred<RepositoryResult<Boolean>>()
        val vm = NoteEditorViewModel(
            NoteEditorSource.Page("p1", true), pages, journal, NoteEditorSettings(), sharedRecord = { gate.await() },
        )
        runCurrent()
        assertTrue(vm.state.value.readOnly)
        val before = vm.texts()
        vm.onAction(NoteEditorAction.SetRuns(vm.block(1).id, listOf(NoteEditorRun("Changed"))))
        gate.complete(RepositoryResult.Content(true))
        runCurrent()
        assertTrue(vm.state.value.readOnly)
        vm.onAction(NoteEditorAction.SetRuns(vm.block(1).id, listOf(NoteEditorRun("Changed"))))
        vm.onAction(NoteEditorAction.ToggleDone(vm.block(1).id))
        vm.onAction(NoteEditorAction.Move(listOf(vm.block(1).id), 0))
        vm.onAction(NoteEditorAction.MakeSubpage(vm.block(1).id))
        vm.onAction(NoteEditorAction.Delete(listOf(vm.block(1).id)))
        settle()
        assertEquals(before, vm.texts())
        assertEquals(listOf("info p1", "read p1"), pages.calls)
        vm.close()
    }

    @Test fun `an ordinary page is editable and an unread item stays locked`() = runTest(dispatcher) {
        for (result in listOf(RepositoryResult.Content(false), RepositoryResult.Failure(FailureKind.UNAVAILABLE))) {
            val vm = NoteEditorViewModel(
                NoteEditorSource.Page("p1", true), pages, journal, NoteEditorSettings(), sharedRecord = { result },
            )
            runCurrent()
            if (result is RepositoryResult.Content) assertFalse(vm.state.value.readOnly)
            else assertTrue(vm.state.value.readOnly)
            vm.close()
        }
    }
    @Test fun `a failed record check is retried by retry and refresh`() = runTest(dispatcher) {
        for (action in listOf(NoteEditorAction.Retry, NoteEditorAction.Refresh)) {
            var fails = true
            val vm = NoteEditorViewModel(
                NoteEditorSource.Page("p1", true), pages, journal, NoteEditorSettings(),
                sharedRecord = {
                    if (fails) RepositoryResult.Failure(FailureKind.UNAVAILABLE) else RepositoryResult.Content(false)
                },
            )
            runCurrent()
            assertTrue(vm.state.value.readOnly)
            assertEquals(FailureKind.UNAVAILABLE, vm.state.value.problemFailure)
            fails = false
            vm.onAction(action)
            runCurrent()
            assertFalse(vm.state.value.readOnly)
            vm.close()
        }
    }
    @Test fun `the next page change retries a failed record check`() = runTest(dispatcher) {
        var fails = true
        val changes = MutableSharedFlow<String>()
        val vm = NoteEditorViewModel(
            NoteEditorSource.Page("p1", true), pages, journal, NoteEditorSettings(), pageChanges = changes,
            sharedRecord = {
                if (fails) RepositoryResult.Failure(FailureKind.UNAVAILABLE) else RepositoryResult.Content(false)
            },
        )
        runCurrent()
        assertTrue(vm.state.value.readOnly)
        fails = false
        changes.emit("p1")
        runCurrent()
        assertFalse(vm.state.value.readOnly)
        vm.close()
    }

    /** An editor whose checks answer as [check] says, read again on every emission of the flow. */
    private fun TestScope.checked(check: () -> RepositoryResult<Boolean>): Pair<NoteEditorViewModel, () -> Unit> {
        val changes = MutableSharedFlow<String>(extraBufferCapacity = 1)
        val vm = NoteEditorViewModel(
            NoteEditorSource.Page("p1", true), pages, journal, NoteEditorSettings(saveDelayMillis = 700),
            pageChanges = changes, sharedRecord = { check() },
        )
        runCurrent()
        return vm to {
            changes.tryEmit("p1")
            runCurrent()
        }
    }

    @Test fun `a check that succeeds takes away the problem of the one that failed`() = runTest(dispatcher) {
        var answer: RepositoryResult<Boolean> = RepositoryResult.Content(false)
        val (vm, checkAgain) = checked { answer }
        repeat(2) {
            answer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            checkAgain()
            assertEquals(NoteEditorProblem.FAILED, vm.state.value.problem)
            typed(vm, 1, "Typed $it")
            assertEquals(NoteEditorProblem.FAILED, vm.state.value.problem, "a save says nothing of the check")

            answer = RepositoryResult.Content(false)
            checkAgain()
            assertNull(vm.state.value.problem)
            assertNull(vm.state.value.problemFailure)
        }
        vm.close()
    }

    @Test fun `a check that succeeds leaves the problem of a refused write`() = runTest(dispatcher) {
        for (refusedFirst in listOf(false, true)) {
            var answer: RepositoryResult<Boolean> = RepositoryResult.Content(false)
            val (vm, checkAgain) = checked { answer }
            fun refuse() {
                pages.failing = "replace"
                typed(vm, 1, "Refused $refusedFirst")
            }
            if (refusedFirst) refuse()
            answer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            checkAgain()
            if (!refusedFirst) refuse()

            answer = RepositoryResult.Content(false)
            checkAgain()

            assertEquals(NoteEditorProblem.FAILED, vm.state.value.problem, "$refusedFirst")
            assertEquals(FailureKind.UNAVAILABLE, vm.state.value.problemFailure, "$refusedFirst")
            pages.failing = null
            vm.close()
            runCurrent()
        }
    }

    @Test fun `the same refusal of a write before and after a failed check is shown again`() = runTest(dispatcher) {
        var answer: RepositoryResult<Boolean> = RepositoryResult.Content(false)
        val (vm, checkAgain) = checked { answer }
        pages.failing = "replace"
        typed(vm, 1, "Refused")
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.problemFailure)
        answer = RepositoryResult.Failure(FailureKind.INVALID_DATA)
        checkAgain()
        assertEquals(FailureKind.INVALID_DATA, vm.state.value.problemFailure)

        typed(vm, 1, "Refused again")
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.problemFailure)

        pages.failing = null
        vm.close()
        runCurrent()
    }

    @Test fun `a dismissed problem of a check does not come back`() = runTest(dispatcher) {
        var answer: RepositoryResult<Boolean> = RepositoryResult.Content(false)
        val (vm, checkAgain) = checked { answer }
        pages.failing = "replace"
        typed(vm, 1, "Refused")
        answer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        checkAgain()
        assertEquals(NoteEditorProblem.FAILED, vm.state.value.problem)

        vm.onAction(NoteEditorAction.DismissProblem)
        assertNull(vm.state.value.problem)
        pages.failing = null
        typed(vm, 1, "Saved")
        assertNull(vm.state.value.problem, "after a save")

        answer = RepositoryResult.Content(false)
        checkAgain()
        assertNull(vm.state.value.problem, "after a check")
        vm.close()
    }

    @Test fun `a page whose first check failed is read only until one succeeds`() = runTest(dispatcher) {
        var answer: RepositoryResult<Boolean> = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val (vm, checkAgain) = checked { answer }
        checkAgain()
        assertTrue(vm.state.value.readOnly)

        answer = RepositoryResult.Content(false)
        checkAgain()

        assertFalse(vm.state.value.readOnly)
        assertNull(vm.state.value.problem)
        vm.close()
    }
}
