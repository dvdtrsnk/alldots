package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectSharingRefusal
import cz.alldots.app.core.SpaceRefusal
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.SpaceProject
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

private val INVITED_COTTAGE = SpaceProject("p1", "Chalupa")
private val INVITED_GARDEN = SpaceProject("p2", "Zahrada")

private val INVITED_COTTAGE_ROW = ProjectInvitationRow("i1", "p1", "Chalupa", "Jana", SpaceRole.EDITOR)
private val INVITED_GARDEN_ROW = ProjectInvitationRow("i2", "p2", "Zahrada", "Jana", SpaceRole.EDITOR)

@OptIn(ExperimentalCoroutinesApi::class)
class ProjectInvitationsViewModelTest : MainDispatcherTest() {
    private val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 8)

    private fun invited() =
        FakeSpaces(offers = listOf(offer("i1", project = INVITED_COTTAGE), offer("i2", project = INVITED_GARDEN)))

    private fun TestScope.opened(spaces: FakeSpaces): ProjectInvitationsViewModel =
        ProjectSharingViewModelFactory(FakeSharing(), spaces, changes).invitationsViewModel().also { runCurrent() }

    private fun TestScope.effectsOf(vm: ProjectInvitationsViewModel): List<ProjectInvitationsEffect> {
        val effects = mutableListOf<ProjectInvitationsEffect>()
        backgroundScope.launch { vm.effects.collect { effects += it } }
        runCurrent()
        return effects
    }

    private fun TestScope.does(vm: ProjectInvitationsViewModel, action: ProjectInvitationsAction) {
        vm.onAction(action)
        runCurrent()
    }

    private fun TestScope.windowChanged() {
        changes.tryEmit(Unit)
        runCurrent()
    }

    @Test fun `the invitations are listed in the server's order without any notification`() = runTest(dispatcher) {
        val spaces = invited()
        val vm = opened(spaces)
        assertEquals(ProjectInvitationsPhase.CONTENT, vm.state.value.phase)
        assertEquals(listOf(INVITED_COTTAGE_ROW, INVITED_GARDEN_ROW), vm.state.value.invitations)
        spaces.offers = listOf(offer("i2", project = INVITED_GARDEN))
        windowChanged()
        assertEquals(listOf(INVITED_GARDEN_ROW), vm.state.value.invitations)
        vm.close()
    }

    @Test fun `an invitation that is to no project is not listed`() = runTest(dispatcher) {
        val vm = opened(FakeSpaces(offers = listOf(offer("i0"), offer("i1", project = INVITED_COTTAGE))))
        assertEquals(listOf(INVITED_COTTAGE_ROW), vm.state.value.invitations)
        vm.close()
    }

    @Test fun `an accepted invitation leaves the list and asks once to open its project`() = runTest(dispatcher) {
        val spaces = invited()
        val vm = opened(spaces)
        val effects = effectsOf(vm)
        vm.onAction(ProjectInvitationsAction.Accept("i1"))
        assertEquals("i1", vm.state.value.answeringId)
        runCurrent()
        windowChanged()
        assertEquals(listOf(INVITED_GARDEN_ROW), vm.state.value.invitations)
        assertNull(vm.state.value.answeringId)
        assertEquals(
            listOf<ProjectInvitationsEffect>(ProjectInvitationsEffect.OpenProject("p1", "from-i1", "Chalupa")),
            effects,
        )
        vm.close()
    }

    @Test fun `a declined invitation leaves the list and opens nothing`() = runTest(dispatcher) {
        val spaces = invited()
        val vm = opened(spaces)
        val effects = effectsOf(vm)
        does(vm, ProjectInvitationsAction.Decline("i1"))
        assertEquals(listOf("decline i1"), spaces.writes)
        assertEquals(listOf(INVITED_GARDEN_ROW), vm.state.value.invitations)
        assertEquals(emptyList(), effects)
        vm.close()
    }

    @Test fun `one invitation is answered at a time and only a listed one`() = runTest(dispatcher) {
        val spaces = invited()
        val vm = opened(spaces)
        vm.onAction(ProjectInvitationsAction.Accept("i9"))
        vm.onAction(ProjectInvitationsAction.Accept("i1"))
        vm.onAction(ProjectInvitationsAction.Decline("i2"))
        runCurrent()
        assertEquals(listOf("accept i1"), spaces.writes)
        assertEquals(listOf(INVITED_GARDEN_ROW), vm.state.value.invitations)
        vm.close()
    }

    @Test fun `an invitation answered elsewhere leaves the list and is told`() = runTest(dispatcher) {
        val spaces = invited()
        val vm = opened(spaces)
        val effects = effectsOf(vm)
        spaces.offers = listOf(offer("i2", project = INVITED_GARDEN))
        does(vm, ProjectInvitationsAction.Accept("i1"))
        assertEquals(listOf(INVITED_GARDEN_ROW), vm.state.value.invitations)
        assertEquals(ProjectSharingFailure(null, ProjectSharingRefusal.NOT_FOUND), vm.state.value.writeFailure)
        assertEquals(emptyList(), effects)
        does(vm, ProjectInvitationsAction.DismissFailure)
        assertNull(vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `an answer that did not go through keeps the invitation and tells why`() = runTest(dispatcher) {
        listOf(
            Triple(SpaceRefusal.TRANSFER_RUNNING, null, ProjectSharingRefusal.TRANSFER_RUNNING),
            Triple(SpaceRefusal.RATE_LIMITED, null, ProjectSharingRefusal.RATE_LIMITED),
            Triple(null, FailureKind.UNAVAILABLE, null),
        ).forEach { (refusal, kind, told) ->
            val spaces = invited().apply {
                this.refusal = refusal
                failure = kind
            }
            val vm = opened(spaces)
            val effects = effectsOf(vm)
            does(vm, ProjectInvitationsAction.Accept("i1"))
            assertEquals(listOf(INVITED_COTTAGE_ROW, INVITED_GARDEN_ROW), vm.state.value.invitations)
            assertNull(vm.state.value.answeringId)
            assertEquals(ProjectSharingFailure(kind, told), vm.state.value.writeFailure)
            assertEquals(emptyList(), effects)
            vm.close()
        }
    }

    @Test fun `a list that failed to load comes back with the next change or a retry`() = runTest(dispatcher) {
        listOf<(ProjectInvitationsViewModel) -> Unit>(
            { changes.tryEmit(Unit) },
            { it.onAction(ProjectInvitationsAction.Retry) },
        ).forEach { again ->
            val spaces = invited().apply { offersFailure = FailureKind.UNAVAILABLE }
            val vm = opened(spaces)
            assertEquals(ProjectInvitationsPhase.ERROR, vm.state.value.phase)
            assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)
            spaces.offersFailure = null
            again(vm)
            runCurrent()
            assertEquals(ProjectInvitationsPhase.CONTENT, vm.state.value.phase)
            assertNull(vm.state.value.failure)
            assertEquals(listOf(INVITED_COTTAGE_ROW, INVITED_GARDEN_ROW), vm.state.value.invitations)
            vm.close()
        }
    }

    @Test fun `a change that fails to read keeps the list`() = runTest(dispatcher) {
        val spaces = invited()
        val vm = opened(spaces)
        spaces.offersFailure = FailureKind.UNAVAILABLE
        windowChanged()
        assertEquals(ProjectInvitationsPhase.CONTENT, vm.state.value.phase)
        assertEquals(listOf(INVITED_COTTAGE_ROW, INVITED_GARDEN_ROW), vm.state.value.invitations)
        vm.close()
    }
}
