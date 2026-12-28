package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailRefusal
import cz.alldots.app.domain.MailAddress
import cz.alldots.app.domain.MailDraft
import cz.alldots.app.domain.MailDraftAttachment
import cz.alldots.app.domain.MailDraftMode
import cz.alldots.app.domain.MailOutcome
import cz.alldots.app.domain.MailPrefill
import cz.alldots.app.domain.MailSentDraft
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

private val FILE = MailComposeFile("plan.pdf", "application/pdf", "b2JzYWg=")

/** Keeping a message as a draft, its files and its Cc and Bcc. */
@OptIn(ExperimentalCoroutinesApi::class)
class MailComposeDraftTest : MainDispatcherTest() {
    private fun viewModel(drafts: ScriptedMailDraftRepository, start: MailComposeStart = MailComposeStart.New) =
        ScriptedMailRepository()
            .let { MailViewModelFactory(it, it, drafts, mailboxes, it, it, mailSpaces()) }
            .composeViewModel(start)

    private val mailboxes =
        ScriptedMailboxRepository(list = MailCall(mailContent(listOf(mailAccount("m1"), mailAccount("m2")))))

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

    @Test fun `a file that comes once the message is on its way or gone makes no other draft`() = runTest(dispatcher) {
        val drafts = ScriptedMailDraftRepository()
        val vm = viewModel(drafts)
        runCurrent()
        vm.onAction(MailComposeAction.AddAddress("petr@novak.cz"))
        vm.onAction(MailComposeAction.Send("Plán", "Text"))
        assertEquals(MailSendPhase.SENDING, vm.state.value.sendPhase)

        vm.onAction(MailComposeAction.AttachFiles(listOf(FILE), "Plán", "Text"))
        runCurrent()
        assertEquals(MailSendPhase.SENT, vm.state.value.sendPhase)
        vm.onAction(MailComposeAction.AttachFiles(listOf(FILE), "Plán", "Text"))
        runCurrent()

        assertEquals(1, drafts.create.count)
        assertEquals(0, drafts.attach.count)
        vm.close()
    }

    @Test fun `a file that is refused says why holds the send up and can be taken off`() = runTest(dispatcher) {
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

    @Test fun `text saved while a save is under way is saved after it and that one says how it went`() =
        runTest(dispatcher) {
            val first = CompletableDeferred<RepositoryResult<MailOutcome<MailDraft>>>()
            val second = CompletableDeferred<RepositoryResult<MailOutcome<MailDraft>>>()
            val drafts = ScriptedMailDraftRepository(
                create = MailCall({ first.await() }),
                update = MailCall({ second.await() }),
            )
            val vm = viewModel(drafts)
            runCurrent()
            vm.onAction(MailComposeAction.SaveDraft("S", "A", close = false))
            runCurrent()
            vm.onAction(MailComposeAction.SaveDraft("S", "AB", close = false))
            first.complete(RepositoryResult.Content(MailOutcome.Done(mailDraft())))
            runCurrent()
            assertEquals(MailDraftSavePhase.SAVING, vm.state.value.savePhase)
            second.complete(RepositoryResult.Content(MailOutcome.Done(mailDraft(version = "v2"))))
            runCurrent()
            assertEquals(MailDraftSavePhase.SAVED, vm.state.value.savePhase)
            assertEquals("AB", drafts.update.asked.single().third.body)
            vm.close()
        }

    @Test fun `a message that is being sent or was sent is not saved again`() = runTest(dispatcher) {
        val answer = CompletableDeferred<RepositoryResult<MailOutcome<MailSentDraft>>>()
        val drafts = ScriptedMailDraftRepository(send = MailCall({ answer.await() }))
        val vm = viewModel(drafts, MailComposeStart.Draft("d1"))
        runCurrent()
        vm.onAction(MailComposeAction.Send("S", "B"))
        runCurrent()
        vm.onAction(MailComposeAction.SaveDraft("S", "B", close = true))
        answer.complete(RepositoryResult.Content(MailOutcome.Done(MailSentDraft("d1", "t1", "Gmail"))))
        runCurrent()
        vm.onAction(MailComposeAction.SaveDraft("S", "B", close = true))
        runCurrent()
        assertEquals(1, drafts.update.count)
        assertEquals(0, drafts.create.count)
        vm.close()
    }

    @Test fun `a draft that was there before is deleted when the person asks for it`() = runTest(dispatcher) {
        val drafts = ScriptedMailDraftRepository(
            discard = MailCall(mailFailure(FailureKind.UNAVAILABLE), mailContent(Unit)),
        )
        val vm = viewModel(drafts, MailComposeStart.Draft("d1"))
        val effects = collectEffects(vm)
        runCurrent()
        vm.onAction(MailComposeAction.Discard)
        runCurrent()
        assertTrue(vm.state.value.discardFailed)
        assertEquals(emptyList(), effects)
        vm.onAction(MailComposeAction.Discard)
        runCurrent()
        assertEquals(listOf("d1", "d1"), drafts.discard.asked)
        assertEquals(listOf<MailComposeEffect>(MailComposeEffect.Close), effects)
        vm.close()
    }

    @Test fun `a file taken off while another is uploaded is not taken for that one`() = runTest(dispatcher) {
        val answer = CompletableDeferred<RepositoryResult<MailOutcome<MailDraft>>>()
        val drafts = ScriptedMailDraftRepository(
            read = MailCall(mailContent(mailDraft(files = listOf("f1")))),
            attach = MailCall({ answer.await() }),
        )
        val vm = viewModel(drafts, MailComposeStart.Draft("d1"))
        runCurrent()
        vm.onAction(MailComposeAction.AttachFiles(listOf(FILE), "S", "B"))
        runCurrent()
        vm.onAction(MailComposeAction.RemoveAttachment(vm.state.value.attachments.first().id))
        answer.complete(RepositoryResult.Content(MailOutcome.Done(mailDraft(files = listOf("f1", "f2")))))
        runCurrent()
        vm.onAction(MailComposeAction.RemoveAttachment(vm.state.value.attachments.single().id))
        runCurrent()
        assertEquals(listOf("d1" to "f1", "d1" to "f2"), drafts.detach.asked)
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
        vm.onAction(MailComposeAction.RemoveRecipient("d@x.cz", MailRecipientField.BCC))
        vm.onAction(MailComposeAction.Send("S", "T"))
        runCurrent()
        val sent = drafts.create.asked.single().first
        assertEquals(listOf(MailAddress("", "a@x.cz")), sent.to)
        assertEquals(listOf(MailAddress("B", "b@x.cz")), sent.cc)
        assertEquals(listOf(MailAddress("", "c@x.cz")), sent.bcc)
        vm.close()
    }

    @Test fun `an address of a blind copy can be a recipient too and removing it there keeps the copy`() =
        runTest(dispatcher) {
            val hidden = MailAddress("Eva", "eva@x.cz")
            val draft = mailDraft().copy(bcc = listOf(hidden))
            val drafts = ScriptedMailDraftRepository(read = MailCall(mailContent(draft)))
            val vm = viewModel(drafts, MailComposeStart.Draft("d1"))
            runCurrent()
            vm.onAction(MailComposeAction.AddAddress("EVA@x.cz"))
            assertTrue(MailRecipient("", "EVA@x.cz") in vm.state.value.to)
            vm.onAction(MailComposeAction.SearchContacts("e"))
            advanceTimeBy(1_000)
            runCurrent()
            assertFalse("eva@x.cz" in drafts.contacts.asked.single().second)
            vm.onAction(MailComposeAction.RemoveRecipient("EVA@x.cz"))
            vm.onAction(MailComposeAction.RemoveRecipient("eva@x.cz"))
            assertFalse(vm.state.value.to.any { it.address.equals("eva@x.cz", ignoreCase = true) })
            assertEquals(listOf(MailRecipient("Eva", "eva@x.cz")), vm.state.value.bcc)
            vm.close()
        }

    @Test fun `another sender makes the draft again in the other mailbox with its files`() = runTest(dispatcher) {
        val forward = mailDraft(MailDraftMode.FORWARD, files = listOf("f1", "f2"))
        fun moved(version: String, vararg files: Pair<String, String>) = forward.copy(
            id = "d2",
            mailboxId = "m2",
            version = version,
            attachments = files.map { (id, name) -> MailDraftAttachment(id, name, 10) },
        )
        val drafts = ScriptedMailDraftRepository(
            read = MailCall(mailContent(forward)),
            // The server gives the forward files of its own: one that is still wanted and one taken off before.
            prefilled = MailCall(mailDone(moved("w1", "g1" to "f1.pdf", "g9" to "gone.pdf"))),
            update = MailCall(mailDone(moved("w2", "g1" to "f1.pdf", "g9" to "gone.pdf"))),
            attachStored = MailCall(mailDone(moved("w3", "g1" to "f1.pdf", "g9" to "gone.pdf", "g2" to "f2.pdf"))),
            detach = MailCall(mailDone(moved("w4", "g1" to "f1.pdf", "g2" to "f2.pdf"))),
        )
        val vm = viewModel(drafts, MailComposeStart.Draft("d1"))
        runCurrent()
        vm.onAction(MailComposeAction.SelectSender("m2"))
        vm.onAction(MailComposeAction.SaveDraft("S", "T", close = false))
        runCurrent()
        assertEquals(MailDraftSavePhase.SAVED, vm.state.value.savePhase)
        assertEquals(MailPrefill("m2", MailDraftMode.FORWARD, "e3", body = ""), drafts.prefilled.asked.single())
        val (id, version, fields) = drafts.update.asked.single()
        assertEquals(listOf("d2", "w1", "m2", "T"), listOf(id, version, fields.mailboxId, fields.body))
        assertEquals(listOf("d2" to "f2"), drafts.attachStored.asked)
        assertEquals(listOf("d1"), drafts.discard.asked)

        vm.state.value.attachments.map { it.id }.forEach { vm.onAction(MailComposeAction.RemoveAttachment(it)) }
        runCurrent()
        assertEquals(listOf("d2" to "g9", "d2" to "g1", "d2" to "g2"), drafts.detach.asked)
        vm.onAction(MailComposeAction.Send("S", "T"))
        runCurrent()
        assertEquals(listOf("d2"), drafts.send.asked)
        vm.close()
    }

    @Test fun `a draft that cannot be made again for another sender stays where it was`() = runTest(dispatcher) {
        val note = mailDraft(files = listOf("f1"))
        val drafts = ScriptedMailDraftRepository(
            read = MailCall(mailContent(note)),
            create = MailCall(mailDone(note.copy(id = "d2", mailboxId = "m2", attachments = emptyList()))),
            attachStored = MailCall(mailFailure(FailureKind.UNAVAILABLE)),
        )
        val vm = viewModel(drafts, MailComposeStart.Draft("d1"))
        runCurrent()
        vm.onAction(MailComposeAction.SelectSender("m2"))
        vm.onAction(MailComposeAction.Send("S", "T"))
        runCurrent()
        assertEquals(MailSendPhase.FAILED, vm.state.value.sendPhase)
        assertEquals(listOf("d2"), drafts.discard.asked)
        assertEquals(0, drafts.send.count)
        vm.onAction(MailComposeAction.SelectSender("m1"))
        vm.onAction(MailComposeAction.Send("S", "T"))
        runCurrent()
        assertEquals(listOf("d1"), drafts.update.asked.map { it.first })
        vm.close()
    }

    @Test fun `leaving while the draft moves to another mailbox leaves no copy of it`() = runTest(dispatcher) {
        // Left by the discard of the message, and by the screen that only closes.
        for ((discards, gone) in listOf(true to listOf("d1", "d1", "d2"), false to listOf("d1"))) {
            val reply = mailDraft(MailDraftMode.REPLY)
            val answer = CompletableDeferred<RepositoryResult<MailOutcome<MailDraft>>>()
            val drafts = ScriptedMailDraftRepository(
                prefilled = MailCall(mailDone(reply), mailDone(reply.copy(id = "d2", mailboxId = "m2"))),
                update = MailCall({ answer.await() }),
            )
            val vm = viewModel(drafts, MailComposeStart.Reply("e3", "m1", MailReplyMode.REPLY))
            runCurrent()
            vm.onAction(MailComposeAction.SelectSender("m2"))
            vm.onAction(MailComposeAction.Send("S", "T"))
            runCurrent()
            if (discards) vm.onAction(MailComposeAction.Cancel)
            runCurrent()
            vm.close()
            answer.complete(RepositoryResult.Content(MailOutcome.Done(reply.copy(id = "d2", mailboxId = "m2"))))
            runCurrent()
            assertEquals(gone, drafts.discard.asked)
            assertEquals(0, drafts.send.count)
        }
    }
}
