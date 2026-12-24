package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailAddress
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SyncChanges
import cz.alldots.app.domain.SyncTopic
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The list of unsent drafts, and offering one of them as Semp's reply in its thread. */
@OptIn(ExperimentalCoroutinesApi::class)
class MailDraftsViewModelTest : MainDispatcherTest() {
    private val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 10)
    private val sync = SyncChanges()

    private fun factory(
        drafts: ScriptedMailDraftRepository,
        mail: ScriptedMailRepository = ScriptedMailRepository(),
    ) = MailViewModelFactory(mail, mail, drafts, ScriptedMailboxRepository(), mail, mail, mailSpaces(), changes, sync)

    @Test fun `the drafts are listed with their recipients and their text without the quote`() = runTest(dispatcher) {
        val draft = mailDraft(agent = false, body = "Dobrý den,\nděkuji.\n\n> citace", files = listOf("f1"))
            .copy(cc = listOf(MailAddress("", "c@x.cz")), bcc = emptyList(), updatedAt = "2026-12-21T10:00:00Z")
        val vm = factory(ScriptedMailDraftRepository(unsent = MailCall(mailContent(listOf(draft))))).draftsViewModel()
        assertEquals(MailDraftsPhase.LOADING, vm.state.value.phase)
        runCurrent()
        val expected = MailDraftItem(
            "d1", "m1", "t1", "Re: Nabídka", listOf("Petr", "c@x.cz"), "Dobrý den, děkuji.", "2026-12-21T10:00:00Z",
            hasAttachment = true, bySemp = false,
        )
        assertEquals(MailDraftsState(MailDraftsPhase.CONTENT, drafts = listOf(expected)), vm.state.value)
        vm.close()
    }

    @Test fun `a failed first load can be tried again and a failed refresh keeps the drafts`() = runTest(dispatcher) {
        val drafts = ScriptedMailDraftRepository(
            unsent = MailCall(
                mailFailure(FailureKind.UNAVAILABLE),
                mailContent(listOf(mailDraft())),
                mailFailure(FailureKind.UNAVAILABLE),
            ),
        )
        val vm = factory(drafts).draftsViewModel()
        runCurrent()
        assertEquals(MailDraftsPhase.ERROR to FailureKind.UNAVAILABLE, vm.state.value.let { it.phase to it.failure })
        vm.onAction(MailDraftsAction.Retry)
        assertEquals(MailDraftsPhase.LOADING, vm.state.value.phase)
        runCurrent()
        vm.onAction(MailDraftsAction.Refresh)
        runCurrent()
        assertEquals(1, vm.state.value.drafts.size)
        assertFalse(vm.state.value.actionFailed)
        vm.close()
        vm.onAction(MailDraftsAction.Retry)
        runCurrent()
        assertEquals(3, drafts.unsent.count)
    }

    @Test fun `writes here and elsewhere read the drafts again once they are quiet`() = runTest(dispatcher) {
        val drafts = ScriptedMailDraftRepository()
        val vm = factory(drafts).draftsViewModel()
        runCurrent()
        repeat(3) { changes.tryEmit(Unit) }
        runCurrent()
        assertEquals(1, drafts.unsent.count)
        advanceTimeBy(REMOTE_REFRESH_DELAY_MILLIS + 1)
        runCurrent()
        assertEquals(2, drafts.unsent.count)
        sync.raise(setOf(SyncTopic.MAIL_ACCOUNTS))
        advanceTimeBy(REMOTE_REFRESH_DELAY_MILLIS + 1)
        runCurrent()
        assertEquals(3, drafts.unsent.count)
        vm.close()
    }

    @Test fun `a discarded draft leaves at once and comes back when the server keeps it`() = runTest(dispatcher) {
        val drafts = ScriptedMailDraftRepository(
            unsent = MailCall(mailContent(listOf(mailDraft()))),
            discard = MailCall(mailFailure(FailureKind.UNAVAILABLE)),
        )
        val vm = factory(drafts).draftsViewModel()
        runCurrent()
        vm.onAction(MailDraftsAction.Discard("d1"))
        assertEquals(emptyList(), vm.state.value.drafts)
        runCurrent()
        assertEquals(listOf("d1"), drafts.discard.asked)
        assertEquals(1, vm.state.value.drafts.size)
        assertTrue(vm.state.value.actionFailed)
        vm.onAction(MailDraftsAction.DismissFailure)
        assertFalse(vm.state.value.actionFailed)
        vm.close()
    }

    @Test fun `a draft is discarded also when the list is closed right after`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val drafts = ScriptedMailDraftRepository(
            unsent = MailCall(mailContent(listOf(mailDraft()))),
            discard = MailCall({
                gate.await()
                mailContent(Unit)()
            }),
        )
        val vm = factory(drafts).draftsViewModel()
        runCurrent()
        vm.onAction(MailDraftsAction.Discard("d1"))
        runCurrent()
        vm.close()
        gate.complete(Unit)
        runCurrent()
        assertEquals(listOf("d1"), drafts.discard.asked)
        assertEquals(0, drafts.discard.cancellations)
    }

    @Test fun `a draft of Semp is offered in its thread stays through a reload and is sent`() = runTest(dispatcher) {
        val drafts = ScriptedMailDraftRepository()
        val vm = factory(drafts).threadViewModel("t1")
        runCurrent()
        assertEquals(null, vm.state.value.draft)
        vm.onAction(MailThreadAction.ShowDraft("d1"))
        runCurrent()
        vm.onAction(MailThreadAction.Refresh)
        runCurrent()
        assertEquals("d1", vm.state.value.draft?.id)
        vm.onAction(MailThreadAction.SendDraft("Dobrý den"))
        runCurrent()
        assertEquals(listOf("d1"), drafts.send.asked)
        assertEquals(MailSendPhase.SENT to null, vm.state.value.let { it.sendPhase to it.draft })
        vm.close()
    }

    @Test fun `an offered draft follows its editor and leaves once it is gone`() = runTest(dispatcher) {
        val drafts = ScriptedMailDraftRepository(
            read = MailCall(
                mailContent(mailDraft()),
                mailContent(mailDraft(body = "Nově", version = "v2")),
                mailFailure(FailureKind.UNAVAILABLE),
                mailFailure(FailureKind.NOT_FOUND),
            ),
        )
        val vm = factory(drafts).threadViewModel("t1")
        runCurrent()
        val shown = (1..4).map {
            vm.onAction(MailThreadAction.ShowDraft("d1"))
            runCurrent()
            vm.state.value.draft?.body
        }
        assertEquals(listOf("Dobrý den", "Nově", "Nově", null), shown)
        vm.close()
    }

    @Test fun `an offered draft leaves once it was sent here or in its editor`() = runTest(dispatcher) {
        val sent = mailContent(mailDraft(version = "v2").copy(isSent = true))
        val drafts = ScriptedMailDraftRepository(read = MailCall(mailContent(mailDraft()), sent, sent))
        val vm = factory(drafts).threadViewModel("t1")
        runCurrent()
        vm.onAction(MailThreadAction.ShowDraft("d1"))
        runCurrent()
        assertEquals("d1", vm.state.value.draft?.id)
        repeat(2) {
            vm.onAction(MailThreadAction.ShowDraft("d1"))
            runCurrent()
            assertNull(vm.state.value.draft)
        }
        vm.close()
    }

    @Test fun `a draft of the person or of another thread is not offered as the reply of Semp`() = runTest(dispatcher) {
        for (other in listOf(mailDraft(agent = false), mailDraft().copy(threadId = "t2"))) {
            val drafts = ScriptedMailDraftRepository(read = MailCall(mailContent(other)))
            val vm = factory(drafts).threadViewModel("t1")
            runCurrent()
            vm.onAction(MailThreadAction.ShowDraft("d1"))
            runCurrent()
            assertEquals(null, vm.state.value.draft)
            vm.close()
        }
    }

    @Test fun `an older read of the offered draft never replaces a newer one or a sent one`() = runTest(dispatcher) {
        val old = CompletableDeferred<Unit>()
        val drafts = ScriptedMailDraftRepository(
            read = MailCall(
                answersLate(old, RepositoryResult.Content(mailDraft())),
                mailContent(mailDraft(body = "Nově", version = "v2")),
                answersLate(old, RepositoryResult.Content(mailDraft(body = "Nově", version = "v2"))),
            ),
        )
        val vm = factory(drafts).threadViewModel("t1")
        runCurrent()
        vm.onAction(MailThreadAction.ShowDraft("d1"))
        runCurrent()
        vm.onAction(MailThreadAction.ShowDraft("d1"))
        runCurrent()
        assertEquals("Nově", vm.state.value.draft?.body)
        vm.onAction(MailThreadAction.ShowDraft("d1"))
        runCurrent()
        vm.onAction(MailThreadAction.SendDraft("Nově"))
        runCurrent()
        old.complete(Unit)
        runCurrent()

        assertEquals(MailSendPhase.SENT to null, vm.state.value.let { it.sendPhase to it.draft })
        vm.close()
    }
}
