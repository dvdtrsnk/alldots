package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectMailMissing
import cz.alldots.app.core.SharedMailRef
import cz.alldots.app.domain.MailAdder
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull

@OptIn(ExperimentalCoroutinesApi::class)
class ProjectMailThreadViewModelTest : MainDispatcherTest() {
    private val mail = FakeProjectMail()
    private val changes = MutableSharedFlow<Unit>()
    private val lost = MutableSharedFlow<Unit>()
    private var viewer = false

    private fun TestScope.opened(showsHtml: Boolean = false): ProjectMailThreadViewModel {
        val vm = ProjectMailThreadViewModel(
            "th1", "space-1", mail, { "me" }, { viewer }, showsHtml, changes, lost = lost,
        )
        advanceUntilIdle()
        return vm
    }

    private fun conversation(vm: ProjectMailThreadViewModel, action: ProjectMailThreadAction, test: TestScope) {
        vm.onAction(action)
        test.advanceUntilIdle()
        test.runCurrent()
    }

    private fun ProjectMailThreadViewModel.assertNoText() {
        assertEquals("", state.value.subject)
        assertEquals(emptyList(), state.value.messages)
        assertNull(state.value.sempTarget)
    }

    @Test fun `a viewer opens an attachment and no file is made of it and nothing can be changed`() =
        runTest(dispatcher) {
            viewer = true
            val vm = opened()
            val effects = collectEffects(vm)

            conversation(vm, ProjectMailThreadAction.Preview("m1", "a-m1"), this)
            conversation(vm, ProjectMailThreadAction.SaveAttachment("m1", "a-m1"), this)
            conversation(vm, ProjectMailThreadAction.AddTask, this)
            conversation(vm, ProjectMailThreadAction.TakeOut(), this)

            val preview = assertIs<ProjectMailThreadEffect.Preview>(effects.single())
            assertEquals("plan.pdf" to "application/pdf", preview.filename to preview.contentType)
            assertEquals(listOf("thread th1", "attachment m1 a-m1"), mail.calls)
            assertEquals(false, vm.state.value.canEdit)
            assertEquals(false, vm.state.value.canRemove)
            assertNull(vm.state.value.question)
        }

    @Test fun `an editor saves an attachment as a file of the project and opens it`() = runTest(dispatcher) {
        mail.conversation = RepositoryResult.Content(projectMailThread(canRemove = false))
        val vm = opened()
        val effects = collectEffects(vm)

        conversation(vm, ProjectMailThreadAction.SaveAttachment("m1", "a-m1"), this)
        conversation(vm, ProjectMailThreadAction.Open("file-1"), this)

        assertEquals("file-1", vm.state.value.messages.single().attachments.single().fileItemId)
        assertEquals(listOf("thread th1", "save m1 a-m1"), mail.calls)
        assertEquals(listOf<ProjectMailThreadEffect>(ProjectMailThreadEffect.OpenFile("file-1", "space-1")), effects)
        assertEquals(true, vm.state.value.canEdit)
        assertEquals(false, vm.state.value.canRemove)
    }

    @Test fun `a task is made in the project and the conversation read again`() = runTest(dispatcher) {
        val vm = opened()

        conversation(vm, ProjectMailThreadAction.AddTask, this)

        assertEquals(listOf("thread th1", "task th1", "thread th1"), mail.calls)
        assertEquals(false, vm.state.value.creatingTask)
    }

    @Test fun `a message without text shows its snippet and asks for none whatever the reason`() =
        runTest(dispatcher) {
            val missing = ProjectMailMissing.entries.map { projectMailMessage(it.name, it) }
            mail.conversation = RepositoryResult.Content(projectMailThread(missing))
            val vm = opened(showsHtml = true)

            missing.forEach {
                conversation(vm, ProjectMailThreadAction.ToggleMessage(it.emailId), this)
                conversation(vm, ProjectMailThreadAction.ShowImages(it.emailId), this)
            }

            assertEquals(listOf("thread th1"), mail.calls)
            assertEquals(ProjectMailMissing.entries, vm.state.value.messages.map { it.missing })
            assertEquals(missing.map { it.preview }, vm.state.value.messages.map { it.preview })
            assertEquals(listOf(""), vm.state.value.messages.map { it.bodyText }.distinct())
        }

    @Test fun `images of other servers are read only when asked`() = runTest(dispatcher) {
        val vm = opened(showsHtml = true)
        assertEquals(listOf("thread th1"), mail.calls)

        conversation(vm, ProjectMailThreadAction.ShowImages("m1"), this)

        assertEquals("content m1 true", mail.calls.last())
        assertEquals("<img src='x'>", vm.state.value.messages.single().bodyHtml)
    }

    @Test fun `a conversation is taken out only after the answer and the screen closes`() = runTest(dispatcher) {
        val vm = opened()
        val effects = collectEffects(vm)

        conversation(vm, ProjectMailThreadAction.TakeOut(), this)
        assertEquals(ProjectMailTakeOut("p1", "House", others = false), vm.state.value.question)
        assertEquals(listOf("thread th1"), mail.calls)

        conversation(vm, ProjectMailThreadAction.ConfirmTakeOut, this)

        assertEquals("takeOut th1 p1", mail.calls.last())
        assertEquals(listOf<ProjectMailThreadEffect>(ProjectMailThreadEffect.Close), effects)
        vm.assertNoText()
    }

    @Test fun `from one of two projects it is asked which and the conversation stays in the other`() =
        runTest(dispatcher) {
            val both = listOf(MAIL_HOUSE, MAIL_GARDEN)
            val others = listOf(MailAdder("u1", "Eva"))
            mail.conversation = RepositoryResult.Content(projectMailThread(projects = both, addedBy = others))
            val vm = opened()

            conversation(vm, ProjectMailThreadAction.TakeOut(), this)
            assertEquals(listOf("p1", "p2"), vm.state.value.takeOutFrom.map { it.id })
            assertNull(vm.state.value.question)
            conversation(vm, ProjectMailThreadAction.TakeOut("p2"), this)
            assertEquals(ProjectMailTakeOut("p2", "Garden", others = true), vm.state.value.question)
            conversation(vm, ProjectMailThreadAction.ConfirmTakeOut, this)

            assertEquals(listOf("thread th1", "takeOut th1 p2", "thread th1"), mail.calls)
            assertEquals("Offer", vm.state.value.subject)
        }

    @Test fun `a failed take out keeps the conversation and says so`() = runTest(dispatcher) {
        val vm = opened()
        mail.written = FailureKind.UNAVAILABLE

        conversation(vm, ProjectMailThreadAction.TakeOut(), this)
        conversation(vm, ProjectMailThreadAction.ConfirmTakeOut, this)

        assertEquals(true, vm.state.value.actionFailed)
        assertEquals("Offer", vm.state.value.subject)
        assertNotNull(vm.state.value.sempTarget)
    }

    @Test fun `a conversation taken out by somebody else is emptied and closed`() = runTest(dispatcher) {
        val vm = opened()
        val effects = collectEffects(vm)

        mail.conversation = RepositoryResult.Failure(FailureKind.NOT_FOUND)
        changes.emit(Unit)
        advanceUntilIdle()
        runCurrent()

        assertEquals(listOf<ProjectMailThreadEffect>(ProjectMailThreadEffect.Close), effects)
        vm.assertNoText()
    }

    @Test fun `a project lost while its conversation is open leaves no text`() = runTest(dispatcher) {
        val vm = opened()
        val effects = collectEffects(vm)

        lost.emit(Unit)
        advanceUntilIdle()
        runCurrent()

        assertEquals(listOf<ProjectMailThreadEffect>(ProjectMailThreadEffect.Close), effects)
        vm.assertNoText()
    }

    @Test fun `an answer is made from the newest message of another person`() = runTest(dispatcher) {
        val vm = opened()
        val effects = collectEffects(vm)

        conversation(vm, ProjectMailThreadAction.Reply(MailReplyMode.REPLY), this)

        val start = MailComposeStart.ProjectReply(SharedMailRef("space-1", "m1"), MailReplyMode.REPLY, null)
        assertEquals(listOf<ProjectMailThreadEffect>(ProjectMailThreadEffect.Compose(start)), effects)
    }
}
