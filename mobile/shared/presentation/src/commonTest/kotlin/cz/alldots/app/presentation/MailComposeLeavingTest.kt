package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailDraft
import cz.alldots.app.domain.MailOutcome
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private val FILE = MailComposeFile("plan.pdf", "application/pdf", "b2JzYWg=")

/** What the person does while a write of the message is on its way: takes a file off, sends, saves or leaves. */
@OptIn(ExperimentalCoroutinesApi::class)
class MailComposeLeavingTest : MainDispatcherTest() {
    private val answer = CompletableDeferred<RepositoryResult<MailOutcome<MailDraft>>>()

    private fun viewModel(drafts: ScriptedMailDraftRepository, start: MailComposeStart = MailComposeStart.New) =
        ScriptedMailRepository()
            .let { MailViewModelFactory(it, it, drafts, ScriptedMailboxRepository(), it, it, mailSpaces()) }
            .composeViewModel(start)

    private fun arrives(draft: MailDraft) = answer.complete(RepositoryResult.Content(MailOutcome.Done(draft)))

    @Test fun `a file taken off while it is uploaded is out of the message before it is sent`() =
        runTest(dispatcher) {
            val drafts = ScriptedMailDraftRepository(attach = MailCall({ answer.await() }))
            val vm = viewModel(drafts, MailComposeStart.Draft("d1"))
            runCurrent()
            vm.onAction(MailComposeAction.AttachFiles(listOf(FILE), "S", "B"))
            runCurrent()
            vm.onAction(MailComposeAction.RemoveAttachment(vm.state.value.attachments.single().id))
            vm.onAction(MailComposeAction.Send("S", "B"))
            runCurrent()
            assertEquals(0, drafts.send.count)

            arrives(mailDraft(version = "v3", files = listOf("f1")))
            runCurrent()

            assertEquals(listOf("d1" to "f1"), drafts.detach.asked)
            // The version the removal left says it went before the send.
            assertEquals("v4", drafts.update.asked.single().second)
            assertEquals(MailSendPhase.SENT, vm.state.value.sendPhase)
            vm.close()
        }

    @Test fun `a file that cannot be taken off shows again and holds the waiting send up`() = runTest(dispatcher) {
        val gone = MailCall<Pair<String, String>, MailOutcome<MailDraft>>(mailFailure(FailureKind.UNAVAILABLE))
        // Taken off while it is uploaded, and taken off once it is in the draft.
        for (uploaded in listOf(false, true)) {
            val held = CompletableDeferred<RepositoryResult<MailOutcome<MailDraft>>>()
            val drafts = ScriptedMailDraftRepository(
                attach = MailCall({ held.await() }),
                detach = gone,
            )
            val vm = viewModel(drafts, MailComposeStart.Draft("d1"))
            runCurrent()
            vm.onAction(MailComposeAction.AttachFiles(listOf(FILE), "S", "B"))
            runCurrent()
            val arrived = RepositoryResult.Content(MailOutcome.Done(mailDraft(files = listOf("f1"))))
            if (uploaded) held.complete(arrived)
            runCurrent()
            vm.onAction(MailComposeAction.RemoveAttachment(vm.state.value.attachments.single().id))
            vm.onAction(MailComposeAction.Send("S", "B"))
            held.complete(arrived)
            runCurrent()

            val back = vm.state.value.attachments.single()
            assertEquals("plan.pdf" to MailComposeAttachmentPhase.READY, back.filename to back.phase)
            assertEquals(FailureKind.UNAVAILABLE, back.failure)
            assertEquals(0, drafts.send.count)
            assertEquals(MailSendPhase.FAILED, vm.state.value.sendPhase)
            assertEquals(FailureKind.UNAVAILABLE, vm.state.value.sendFailure)

            // The person sees the file now, so sending again sends it.
            vm.onAction(MailComposeAction.Send("S", "B"))
            runCurrent()
            assertEquals(1, drafts.send.count)
            vm.close()
        }
    }

    @Test fun `a draft being made when the person leaves is discarded once it is there`() = runTest(dispatcher) {
        val leaving = listOf(
            MailComposeAction.AttachFiles(listOf(FILE), "S", "B"),
            MailComposeAction.Send("S", "B"),
        )
        for (action in leaving) {
            val made = CompletableDeferred<RepositoryResult<MailOutcome<MailDraft>>>()
            val drafts = ScriptedMailDraftRepository(create = MailCall({ made.await() }))
            val vm = viewModel(drafts)
            val effects = collectEffects(vm)
            runCurrent()
            vm.onAction(MailComposeAction.AddAddress("petr@novak.cz"))
            vm.onAction(action)
            runCurrent()
            vm.onAction(MailComposeAction.Cancel)
            runCurrent()
            assertEquals(emptyList(), effects)

            made.complete(RepositoryResult.Content(MailOutcome.Done(mailDraft())))
            runCurrent()

            assertEquals(listOf("d1"), drafts.discard.asked)
            assertEquals(0, drafts.send.count + drafts.attach.count)
            assertEquals(listOf<MailComposeEffect>(MailComposeEffect.Close), effects)
            vm.close()
        }
    }

    @Test fun `leaving while a save is on its way keeps the draft`() = runTest(dispatcher) {
        val drafts = ScriptedMailDraftRepository(update = MailCall({ answer.await() }))
        val vm = viewModel(drafts, MailComposeStart.Reply("e3", "m1", MailReplyMode.REPLY))
        val effects = collectEffects(vm)
        runCurrent()
        vm.onAction(MailComposeAction.SaveDraft("S", "B", close = false))
        runCurrent()
        vm.onAction(MailComposeAction.Cancel)
        runCurrent()
        arrives(mailDraft(version = "v2"))
        runCurrent()

        assertEquals(0, drafts.discard.count)
        assertEquals(listOf<MailComposeEffect>(MailComposeEffect.Close), effects)
        vm.close()
    }

    @Test fun `two saves that close tell the screen to close once`() = runTest(dispatcher) {
        val drafts = ScriptedMailDraftRepository()
        val vm = viewModel(drafts)
        val effects = collectEffects(vm)
        runCurrent()
        repeat(2) { vm.onAction(MailComposeAction.SaveDraft("S", "B", close = true)) }
        runCurrent()

        assertTrue(drafts.create.count == 1 && drafts.update.count == 1)
        assertEquals(listOf<MailComposeEffect>(MailComposeEffect.Close), effects)
        vm.close()
    }
}
