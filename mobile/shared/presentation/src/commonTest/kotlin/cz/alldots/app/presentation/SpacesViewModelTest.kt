package cz.alldots.app.presentation

import androidx.lifecycle.ViewModelStore
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRefusal
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class SpacesViewModelTest : MainDispatcherTest() {
    private fun viewModel(spaces: FakeSpaces, changes: MutableSharedFlow<Unit> = MutableSharedFlow()) =
        SpacesViewModelFactory(spaces, changes).spacesViewModel()

    private val family = SpaceRow("s1", "Rodina", SpaceRole.OWNER)
    private val team = SpaceRow("s2", "Tým", SpaceRole.VIEWER)
    private val club = SpaceInvitationOfferRow("o1", "Klub", "Jana", SpaceRole.EDITOR)

    private fun invited() = FakeSpaces(offers = listOf(offer("o1")))

    @Test fun `lists each space with its role and the invitations waiting for an answer`() = runTest(dispatcher) {
        val vm = viewModel(invited())
        assertEquals(SpacesState(), vm.state.value)
        runCurrent()
        assertEquals(SpacesPhase.CONTENT, vm.state.value.phase)
        assertEquals(listOf(family, team), vm.state.value.spaces)
        assertEquals(listOf(club), vm.state.value.invitations)
        vm.close()
    }

    @Test fun `accepting an invitation lists its space and removes the invitation`() = runTest(dispatcher) {
        val spaces = invited()
        val vm = viewModel(spaces)
        runCurrent()
        vm.onAction(SpacesAction.Accept("o1"))
        assertTrue(vm.state.value.working)
        runCurrent()
        assertEquals(listOf("accept o1"), spaces.writes)
        assertEquals(listOf(SpaceRow("from-o1", "Klub", SpaceRole.EDITOR), family, team), vm.state.value.spaces)
        assertTrue(vm.state.value.invitations.isEmpty())
        assertEquals(false, vm.state.value.working)
        assertNull(vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `declining an invitation removes it and lists no space`() = runTest(dispatcher) {
        val spaces = invited()
        val vm = viewModel(spaces)
        runCurrent()
        vm.onAction(SpacesAction.Decline("o1"))
        runCurrent()
        assertEquals(listOf("decline o1"), spaces.writes)
        assertEquals(listOf(family, team), vm.state.value.spaces)
        assertTrue(vm.state.value.invitations.isEmpty())
        vm.close()
    }

    @Test fun `an invitation the server answers as unknown is removed and reported as no longer available`() =
        runTest(dispatcher) {
            val spaces = invited()
            val vm = viewModel(spaces)
            runCurrent()
            spaces.offers = emptyList()
            vm.onAction(SpacesAction.Accept("o1"))
            runCurrent()
            assertTrue(vm.state.value.invitations.isEmpty())
            assertEquals(listOf(family, team), vm.state.value.spaces)
            assertEquals(SpaceFailure(null, SpaceRefusal.NOT_FOUND), vm.state.value.writeFailure)
            assertEquals(false, vm.state.value.working)
            vm.onAction(SpacesAction.DismissFailure)
            assertNull(vm.state.value.writeFailure)
            vm.close()
        }

    @Test fun `an invitation that is not shown is not answered`() = runTest(dispatcher) {
        val spaces = invited()
        val vm = viewModel(spaces)
        runCurrent()
        vm.onAction(SpacesAction.Accept("other"))
        vm.onAction(SpacesAction.Decline("other"))
        runCurrent()
        assertTrue(spaces.writes.isEmpty())
        vm.close()
    }

    @Test fun `creating a space lists it as owned`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val vm = viewModel(spaces)
        runCurrent()
        vm.onAction(SpacesAction.Create("Klub"))
        runCurrent()
        assertEquals(listOf("create Klub"), spaces.writes)
        assertEquals(SpaceRow("new-2", "Klub", SpaceRole.OWNER), vm.state.value.spaces.first { it.name == "Klub" })
        assertEquals(3, vm.state.value.spaces.size)
        vm.close()
    }

    @Test fun `a refused creation keeps the list and names its refusal until dismissed`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val vm = viewModel(spaces)
        runCurrent()
        spaces.refusal = SpaceRefusal.RATE_LIMITED
        vm.onAction(SpacesAction.Create("Klub"))
        runCurrent()
        assertEquals(listOf(family, team), vm.state.value.spaces)
        assertEquals(SpaceFailure(null, SpaceRefusal.RATE_LIMITED), vm.state.value.writeFailure)
        assertEquals(false, vm.state.value.working)
        vm.onAction(SpacesAction.DismissFailure)
        assertNull(vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `a write that fails without a refusal keeps its kind`() = runTest(dispatcher) {
        val spaces = invited()
        val vm = viewModel(spaces)
        runCurrent()
        spaces.failure = FailureKind.UNAVAILABLE
        vm.onAction(SpacesAction.Accept("o1"))
        runCurrent()
        assertEquals(SpaceFailure(FailureKind.UNAVAILABLE), vm.state.value.writeFailure)
        assertEquals(listOf(club), vm.state.value.invitations)
        vm.close()
    }

    @Test fun `a second write waits while one runs`() = runTest(dispatcher) {
        val spaces = invited()
        val vm = viewModel(spaces)
        runCurrent()
        vm.onAction(SpacesAction.Accept("o1"))
        vm.onAction(SpacesAction.Create("Klub"))
        runCurrent()
        assertEquals(listOf("accept o1"), spaces.writes)
        vm.close()
    }

    @Test fun `a failed load is an error with its kind and retry loads again`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        spaces.spacesStep = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        val vm = viewModel(spaces)
        runCurrent()
        assertEquals(SpacesState(SpacesPhase.ERROR, FailureKind.UNAVAILABLE), vm.state.value)
        spaces.spacesStep = null
        vm.onAction(SpacesAction.Retry)
        assertEquals(SpacesState(), vm.state.value)
        runCurrent()
        assertEquals(SpacesPhase.CONTENT, vm.state.value.phase)
        vm.close()
    }

    @Test fun `an unexpected exception is an error without a kind`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        spaces.spacesStep = { error("unexpected") }
        val vm = viewModel(spaces)
        runCurrent()
        assertEquals(SpacesState(SpacesPhase.ERROR, null), vm.state.value)
        vm.close()
    }

    @Test fun `a write of the window reads the lists again without leaving the content`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val changes = MutableSharedFlow<Unit>()
        val vm = viewModel(spaces, changes)
        runCurrent()
        spaces.spaces = spaces.spaces + TEAM.copy(id = "s3", name = "Zahrada")
        changes.emit(Unit)
        runCurrent()
        assertEquals(listOf("Rodina", "Tým", "Zahrada"), vm.state.value.spaces.map { it.name })
        vm.close()
    }

    @Test fun `a write whose reading fails keeps the content and names the failure`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val vm = viewModel(spaces)
        runCurrent()
        spaces.spacesStep = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        vm.onAction(SpacesAction.Create("Klub"))
        runCurrent()
        assertEquals(listOf("create Klub"), spaces.writes)
        assertEquals(SpacesPhase.CONTENT, vm.state.value.phase)
        assertEquals(listOf(family, team), vm.state.value.spaces)
        assertEquals(SpaceFailure(FailureKind.UNAVAILABLE), vm.state.value.writeFailure)
        assertEquals(false, vm.state.value.working)
        vm.close()
    }

    @Test fun `a refresh that answers after a write does not replace what the write read`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val spaces = FakeSpaces()
        val changes = MutableSharedFlow<Unit>()
        val vm = viewModel(spaces, changes)
        runCurrent()
        spaces.spacesStep = {
            gate.await()
            RepositoryResult.Content(listOf(FAMILY))
        }
        changes.emit(Unit)
        runCurrent()
        spaces.spacesStep = null
        vm.onAction(SpacesAction.Create("Klub"))
        runCurrent()
        gate.complete(Unit)
        runCurrent()
        assertEquals(listOf("Klub", "Rodina", "Tým"), vm.state.value.spaces.map { it.name })
        assertEquals(false, vm.state.value.working)
        vm.close()
    }

    @Test fun `a load that was superseded and answers late is not published`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val spaces = FakeSpaces()
        spaces.spacesStep = {
            gate.await()
            RepositoryResult.Content(listOf(TEAM))
        }
        val vm = viewModel(spaces)
        runCurrent()
        spaces.spacesStep = null
        vm.onAction(SpacesAction.Retry)
        runCurrent()
        gate.complete(Unit)
        runCurrent()
        assertEquals(listOf(family, team), vm.state.value.spaces)
        assertEquals(1, spaces.spaceReadCancellations)
        vm.close()
    }

    @Test fun `closing cancels the load and ignores later actions and clearing the store does the same`() =
        runTest(dispatcher) {
            val spaces = FakeSpaces()
            spaces.spacesStep = { kotlinx.coroutines.awaitCancellation() }
            val vm = viewModel(spaces)
            runCurrent()
            vm.close()
            runCurrent()
            assertEquals(1, spaces.spaceReadCancellations)
            vm.onAction(SpacesAction.Create("Klub"))
            runCurrent()
            assertTrue(spaces.writes.isEmpty())

            val stored = FakeSpaces()
            stored.spacesStep = { kotlinx.coroutines.awaitCancellation() }
            val store = ViewModelStore()
            val owned = store.provide { SpacesViewModelFactory(stored).spacesViewModel() }
            runCurrent()
            store.clear()
            runCurrent()
            assertTrue(owned.isClosed)
            assertEquals(1, stored.spaceReadCancellations)
        }
}
