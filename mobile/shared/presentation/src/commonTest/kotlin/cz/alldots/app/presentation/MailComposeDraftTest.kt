package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailRefusal
import cz.alldots.app.domain.MailAddress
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

/** Keeping a message as a draft, its files and its Cc and Bcc. */
@OptIn(ExperimentalCoroutinesApi::class)
class MailComposeDraftTest : MainDispatcherTest() {
    private fun viewModel(drafts: ScriptedMailDraftRepository, start: MailComposeStart = MailComposeStart.New) =
        ScriptedMailRepository().let { MailViewModelFactory(it, it, drafts, ScriptedMailboxRepository(), it, it) }
            .composeViewModel(start)

    private fun MailComposeViewModel.files() = state.value.attachments.map { it.filename to it.phase }

    @Test fun `a saved message stays a draft when the screen is left`() = runTest(dispatcher) {
        val drafts = ScriptedMailDraftRepository()
        val vm = viewModel(drafts)
        val effects = collectEffects(vm)
        runCurrent()

        vm.onAction(MailComposeAction.SaveDraft("Plán", "Text", close = false))
        assertEquals(MailDraftSavePhase.SAVING, vm.state.value.savePhase)
        runCurrent()
        assertEquals(MailDraftSavePhase.SAVED, vm.state.value.savePhase)
        assertEquals(emptyList(), effects)
        vm.onAction(MailComposeAction.Cancel)
        runCurrent()

        assertEquals("Plán" to "Text", drafts.create.asked.single().first.let { it.subject to it.body })
        assertEquals(0, drafts.discard.count)
        assertEquals(listOf<MailComposeEffect>(MailComposeEffect.Close), effects)
        vm.close()
    }

    @Test fun `saving and closing leaves only once the draft is saved`() = runTest(dispatcher) {
        val drafts = ScriptedMailDraftRepository(
            create = MailCall(mailRefused(MailRefusal.DRAFTS_FOLDER_MISSING), mailDone(mailDraft())),
        )
        val vm = viewModel(drafts)
        val effects = collectEffects(vm)
        runCurrent()

        vm.onAction(MailComposeAction.SaveDraft("", "Text", close = true))
        runCurrent()
        assertEquals(MailDraftSavePhase.FAILED, vm.state.value.savePhase)
        assertEquals(FailureKind.REJECTED, vm.state.value.saveFailure)
        assertEquals(MailRefusal.DRAFTS_FOLDER_MISSING, vm.state.value.saveRefusal)
        assertEquals(emptyList(), effects)
        vm.onAction(MailComposeAction.SaveDraft("", "Text", close = true))
        runCurrent()
        assertEquals(listOf<MailComposeEffect>(MailComposeEffect.Close), effects)
        vm.close()
    }

    @Test fun `a file goes to a draft made for it and the send carries the version it left`() = runTest(dispatcher) {
        val drafts = ScriptedMailDraftRepository()
        val vm = viewModel(drafts)
        runCurrent()

        vm.onAction(MailComposeAction.AddAddress("petr@novak.cz"))
        vm.onAction(MailComposeAction.AttachFiles(listOf(FILE), "Plán", "Text"))
        assertEquals(listOf("plan.pdf" to MailComposeAttachmentPhase.UPLOADING), vm.files())
        vm.onAction(MailComposeAction.Send("Plán", "Text"))
        assertEquals(MailSendPhase.IDLE, vm.state.value.sendPhase)
        runCurrent()
        assertEquals(listOf("plan.pdf" to MailComposeAttachmentPhase.READY), vm.files())
        assertEquals("Plán", drafts.create.asked.single().first.subject)
        val (draftId, file) = drafts.attach.asked.single()
        assertEquals("d1", draftId)
        assertEquals("obsah", file.bytes.decodeToString())
        vm.onAction(MailComposeAction.Send("Plán", "Text"))
        runCurrent()

        assertEquals("v3", drafts.update.asked.single().second)
        assertEquals(MailSendPhase.SENT, vm.state.value.sendPhase)
        vm.close()
    }

    @Test fun `a file that is refused says why, holds the send up and can be taken off`() = runTest(dispatcher) {
        val drafts = ScriptedMailDraftRepository(attach = MailCall(mailRefused(MailRefusal.ATTACHMENT_TOO_LARGE)))
        val vm = viewModel(drafts, MailComposeStart.Draft("d1"))
        runCurrent()
        vm.onAction(MailComposeAction.AttachFiles(listOf(FILE, FILE.copy(base64 = "?")), "S", "B"))
        runCurrent()

        val (refused, unreadable) = vm.state.value.attachments
        assertEquals(MailComposeAttachmentPhase.FAILED, refused.phase)
        assertEquals(MailRefusal.ATTACHMENT_TOO_LARGE, refused.refusal)
        assertEquals(FailureKind.INVALID_DATA, unreadable.failure)
        assertEquals(1, drafts.attach.count)
        vm.onAction(MailComposeAction.Send("S", "B"))
        runCurrent()
        assertEquals(0, drafts.send.count)
        vm.state.value.attachments.forEach { vm.onAction(MailComposeAction.RemoveAttachment(it.id)) }
        vm.onAction(MailComposeAction.Send("S", "B"))
        runCurrent()
        assertEquals(1, drafts.send.count)
        assertEquals(0, drafts.detach.count)
        vm.close()
    }

    @Test fun `a file taken off a draft comes back when that fails`() = runTest(dispatcher) {
        val drafts = ScriptedMailDraftRepository(
            read = MailCall(mailContent(mailDraft(files = listOf("f1", "f2")))),
            detach = MailCall(mailFailure(FailureKind.UNAVAILABLE), mailDone(mailDraft(files = listOf("f2")))),
        )
        val vm = viewModel(drafts, MailComposeStart.Draft("d1"))
        runCurrent()
        assertEquals(listOf("f1.pdf", "f2.pdf"), vm.state.value.attachments.map { it.filename })
        val first = vm.state.value.attachments.first().id
        repeat(2) {
            vm.onAction(MailComposeAction.RemoveAttachment(first))
            assertEquals(listOf("f2.pdf"), vm.state.value.attachments.map { file -> file.filename })
            runCurrent()
            val left = if (it == 0) listOf("f2.pdf", "f1.pdf") else listOf("f2.pdf")
            assertEquals(left, vm.state.value.attachments.map { file -> file.filename })
        }
        assertEquals(listOf("d1" to "f1", "d1" to "f1"), drafts.detach.asked)
        vm.close()
    }

    @Test fun `a file taken off while it is uploaded does not stay in the draft`() = runTest(dispatcher) {
        val answer = CompletableDeferred<RepositoryResult<MailOutcome<MailDraft>>>()
        val drafts = ScriptedMailDraftRepository(attach = MailCall({ answer.await() }))
        val vm = viewModel(drafts, MailComposeStart.Draft("d1"))
        runCurrent()
        vm.onAction(MailComposeAction.AttachFiles(listOf(FILE, FILE), "S", "B"))
        runCurrent()
        vm.state.value.attachments.forEach { vm.onAction(MailComposeAction.RemoveAttachment(it.id)) }
        answer.complete(RepositoryResult.Content(MailOutcome.Done(mailDraft(files = listOf("f1")))))
        runCurrent()
        assertEquals(1, drafts.attach.count)
        assertEquals(listOf("d1" to "f1"), drafts.detach.asked)
        assertTrue(vm.state.value.attachments.isEmpty())
        vm.close()
    }

    @Test fun `recipients keep the header they were given and each address counts once`() = runTest(dispatcher) {
        val drafts = ScriptedMailDraftRepository()
        val vm = viewModel(drafts)
        runCurrent()
        vm.onAction(MailComposeAction.AddAddress("a@x.cz"))
        vm.onAction(MailComposeAction.AddRecipient("B", "b@x.cz", MailRecipientField.CC))
        vm.onAction(MailComposeAction.AddAddress("c@x.cz", MailRecipientField.BCC))
        vm.onAction(MailComposeAction.AddAddress("d@x.cz", MailRecipientField.BCC))
        vm.onAction(MailComposeAction.AddAddress("B@x.cz", MailRecipientField.TO))
        vm.onAction(MailComposeAction.RemoveRecipient("d@x.cz"))
        vm.onAction(MailComposeAction.Send("S", "T"))
        runCurrent()
        val sent = drafts.create.asked.single().first
        assertEquals(listOf(MailAddress("", "a@x.cz")), sent.to)
        assertEquals(listOf(MailAddress("B", "b@x.cz")), sent.cc)
        assertEquals(listOf(MailAddress("", "c@x.cz")), sent.bcc)
        vm.close()
    }
}
