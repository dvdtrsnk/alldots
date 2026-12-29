package cz.alldots.app.presentation

import androidx.lifecycle.ViewModelStore
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailAdder
import cz.alldots.app.domain.ProjectMailPage
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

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

    @Test fun `a member without a name leaves no name and the one with a name is named`() = runTest(dispatcher) {
        val nameless = MailAdder("u1", "")
        mail.pages = {
            RepositoryResult.Content(
                ProjectMailPage(
                    listOf(
                        projectMailRow("nameless", listOf(nameless)),
                        projectMailRow("one", listOf(nameless, MailAdder("u2", "Eva"))),
                    ),
                    null,
                ),
            )
        }
        val vm = viewModel()
        advanceUntilIdle()

        assertEquals(listOf(null, "Eva"), vm.state.value.threads.map { it.addedByName })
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
        assertEquals(Failed(FailureKind.UNAVAILABLE), vm.state.value.failure)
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
        assertEquals(Failed(FailureKind.NOT_FOUND), vm.state.value.failure)
    }

    @Test fun `an unexpected failure of a refresh or of more keeps the list and is told`() = runTest(dispatcher) {
        listOf(ProjectMailAction.Refresh, ProjectMailAction.LoadMore).forEach { action ->
            mail.pages = { page("a", next = "n") }
            val vm = viewModel()
            advanceUntilIdle()

            mail.pages = { error("boom") }
            vm.onAction(action)
            advanceUntilIdle()

            assertEquals(listOf("a"), vm.state.value.threads.map { it.threadId }, "$action")
            assertEquals(Failed(null), vm.state.value.failure, "$action")
            vm.close()
        }
    }

    @Test fun `a read that a newer one replaced does not answer over it`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        var reads = 0
        mail.beforeAnswer = {
            reads += 1
            if (reads == 1) withContext(NonCancellable) { gate.await() }
        }
        mail.pages = { page("old") }
        val vm = viewModel()
        runCurrent()
        mail.pages = { page("new") }
        vm.onAction(ProjectMailAction.Retry)
        runCurrent()

        mail.pages = { page("old") }
        gate.complete(Unit)
        runCurrent()

        assertEquals(2, reads)
        assertEquals(listOf("new"), vm.state.value.threads.map { it.threadId })
        vm.close()
    }

    @Test fun `closing drops a late answer and every later action`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        var answered = false
        mail.beforeAnswer = {
            withContext(NonCancellable) { gate.await() }
            answered = true
        }
        val vm = viewModel()
        runCurrent()

        vm.close()
        vm.onAction(ProjectMailAction.Retry)
        gate.complete(Unit)
        runCurrent()

        assertTrue(answered)
        assertEquals(ProjectMailPhase.LOADING, vm.state.value.phase)
        assertEquals(listOf("threads p1 null"), mail.calls)
    }

    @Test fun `clearing the owning store ends it like close`() = runTest(dispatcher) {
        mail.beforeAnswer = { awaitCancellation() }
        val store = ViewModelStore()
        val vm = store.provide { viewModel() }
        runCurrent()

        store.clear()
        runCurrent()

        assertTrue(vm.isClosed)
        vm.onAction(ProjectMailAction.Retry)
        runCurrent()
        assertEquals(listOf("threads p1 null"), mail.calls)
    }
}
