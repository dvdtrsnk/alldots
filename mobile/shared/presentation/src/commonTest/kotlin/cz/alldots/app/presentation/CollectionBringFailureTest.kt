package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.LockRefusal
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class CollectionBringFailureTest : MainDispatcherTest() {
    @Test fun `a failed refusal refresh keeps the refusal through retry`() = runTest(dispatcher) {
        val fixture = BringFixture()
        val vm = fixture.factory().collectionViewModel(
            CollectionTarget.OfItem("healthRecords", "projects", "p-shared"),
        )
        runCurrent()
        val query = fixture.reads.queryAnswer
        fixture.reads.queryAnswer = { _, _ -> RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        fixture.access.recordRefused()
        runCurrent()
        assertEquals(CollectionPhase.ERROR, vm.state.value.phase)
        assertEquals(LockRefusal.RECORD_LOCKED, vm.state.value.refusal)
        fixture.reads.queryAnswer = query
        vm.onAction(CollectionAction.Retry)
        runCurrent()
        assertEquals(LockRefusal.RECORD_LOCKED, vm.state.value.refusal)
        vm.close()
    }

    @Test fun `a failed refresh and retry preserve an unanswered bring question`() = runTest(dispatcher) {
        val fixture = BringFixture()
        val vm = fixture.factory().collectionViewModel(
            CollectionTarget.OfItem("healthRecords", "projects", "p-shared"),
        )
        runCurrent()
        vm.onAction(CollectionAction.Write.Create("Fever"))
        runCurrent()
        val question = assertNotNull(vm.state.value.bring)
        val query = fixture.reads.queryAnswer
        fixture.reads.queryAnswer = { _, _ -> RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        vm.onAction(CollectionAction.Refresh)
        runCurrent()
        assertEquals(CollectionPhase.ERROR, vm.state.value.phase)
        assertEquals(question, vm.state.value.bring)
        fixture.reads.queryAnswer = query
        vm.onAction(CollectionAction.Retry)
        runCurrent()
        assertEquals(question, vm.state.value.bring)
        vm.onAction(CollectionAction.ConfirmBring)
        runCurrent()
        assertTrue(fixture.copies.calls.any { it.startsWith("bring:") })
        vm.close()
    }
}
