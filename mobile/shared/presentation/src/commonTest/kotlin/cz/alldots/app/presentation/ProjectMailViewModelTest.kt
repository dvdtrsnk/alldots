package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailAdder
import cz.alldots.app.domain.ProjectMailPage
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

@OptIn(ExperimentalCoroutinesApi::class)
class ProjectMailViewModelTest : MainDispatcherTest() {
    private val mail = FakeProjectMail()
    private val changes = MutableSharedFlow<Unit>()
    private val lost = MutableSharedFlow<Unit>()

    private fun viewModel() = ProjectMailViewModel("p1", "space-1", mail, { "me" }, changes, lost)

    private fun page(vararg ids: String, next: String? = null) =
        RepositoryResult.Content(ProjectMailPage(ids.map { projectMailRow(it) }, next))

    @Test fun `a row names who added it unless the person did and the project below it belongs to`() =
        runTest(dispatcher) {
            val eva = MailAdder("u1", "Eva")
            mail.pages = {
                RepositoryResult.Content(
                    ProjectMailPage(
                        listOf(
                            projectMailRow("theirs", listOf(eva), MAIL_GARDEN),
                            projectMailRow("mine", listOf(MailAdder("me", "Me"), eva)),
                            projectMailRow("own", listOf(eva), ownThreadId = "o1"),
                        ),
                        null,
                    ),
                )
            }
            val vm = viewModel()
            advanceUntilIdle()

            assertEquals(ProjectMailPhase.CONTENT, vm.state.value.phase)
            assertEquals(listOf("Eva", null, null), vm.state.value.threads.map { it.addedByName })
            assertEquals(listOf("Garden", null, null), vm.state.value.threads.map { it.subprojectName })
        }

    @Test fun `more pages are appended once each and a failed one keeps the list`() = runTest(dispatcher) {
        mail.pages = { cursor -> if (cursor == null) page("a", next = "n") else page("a", "b", next = "m") }
        val vm = viewModel()
        advanceUntilIdle()

        vm.onAction(ProjectMailAction.LoadMore)
        advanceUntilIdle()
        assertEquals(listOf("a", "b"), vm.state.value.threads.map { it.threadId })

        mail.pages = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        vm.onAction(ProjectMailAction.LoadMore)
        advanceUntilIdle()
        assertEquals(listOf("a", "b"), vm.state.value.threads.map { it.threadId })
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)
    }

    @Test fun `a failed first read is an error that a retry reads again and a change reads the list again`() =
        runTest(dispatcher) {
            mail.pages = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
            val vm = viewModel()
            advanceUntilIdle()
            assertEquals(ProjectMailPhase.ERROR, vm.state.value.phase)

            mail.pages = { page() }
            vm.onAction(ProjectMailAction.Retry)
            advanceUntilIdle()
            assertEquals(ProjectMailPhase.EMPTY, vm.state.value.phase)
            assertNull(vm.state.value.failure)

            mail.pages = { page("new") }
            changes.emit(Unit)
            advanceUntilIdle()
            assertEquals(listOf("new"), vm.state.value.threads.map { it.threadId })
        }

    @Test fun `a conversation opens in the space`() = runTest(dispatcher) {
        val vm = viewModel()
        val effects = collectEffects(vm)
        advanceUntilIdle()

        vm.onAction(ProjectMailAction.Open("th1"))
        advanceUntilIdle()
        runCurrent()

        assertEquals(listOf<ProjectMailEffect>(ProjectMailEffect.OpenThread("th1", "space-1")), effects)
    }

    @Test fun `losing the project leaves no row`() = runTest(dispatcher) {
        val vm = viewModel()
        advanceUntilIdle()

        lost.emit(Unit)
        advanceUntilIdle()

        assertEquals(emptyList(), vm.state.value.threads)
        assertEquals(FailureKind.NOT_FOUND, vm.state.value.failure)
    }
}
