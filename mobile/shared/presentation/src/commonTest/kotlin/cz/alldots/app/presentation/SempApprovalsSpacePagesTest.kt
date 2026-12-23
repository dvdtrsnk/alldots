package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempApprovalsPage
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** The pages of the approval list over the personal tenant and the owned spaces, some of which do not answer. */
@OptIn(ExperimentalCoroutinesApi::class)
class SempApprovalsSpacePagesTest : MainDispatcherTest() {
    private fun page(next: String?, vararg minutes: Int) = RepositoryResult.Content(
        SempApprovalsPage(minutes.map { sempApproval("a$it").copy(requestedAt = "2026-12-22T10:$it:00Z") }, next),
    )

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

    @Test fun `the older requests of a space the person owns no more leave with a refresh`() = runTest(dispatcher) {
        val spaces = FakeSempSpaces(FAMILY)
        val inSpace = spaces.approvalsOf(FAMILY.id)
        inSpace.listAnswer = spacePage("n1", 45)
        val personal = FakeSempApprovalRepository()
        personal.listAnswer = page("c1", 50, 40)
        val vm = sempFactory(approvals = personal, spaces = spaces).approvalsViewModel(null, null)
        runCurrent()
        personal.listAnswer = page(null, 30)
        inSpace.listAnswer = spacePage(null, 25)
        repeat(2) {
            vm.onAction(SempApprovalsAction.LoadMore)
            runCurrent()
        }
        assertEquals(listOf("a50", "s45", "a40", "a30", "s25"), ids(vm))

        spaces.answer = RepositoryResult.Content(listOf(FAMILY.copy(role = SpaceRole.EDITOR)))
        personal.listAnswer = page("c1", 50, 40)
        vm.onAction(SempApprovalsAction.Refresh)
        runCurrent()

        assertEquals(listOf("a50", "a40", "a30"), ids(vm))
        vm.close()
    }
}
