package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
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
}
