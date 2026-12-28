package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailOutcome
import cz.alldots.app.domain.MailSpaceProject
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

@OptIn(ExperimentalCoroutinesApi::class)
class MailThreadStaleDraftTest : MainDispatcherTest() {
    private val withDraft = mailDetail(
        messages = listOf(
            mailMessage("e1"),
            mailMessage("e2", own = true, purpose = "sent"),
            mailMessage("dr", purpose = "drafts"),
        ),
    )

    /** Makes the next read of the shared projects wait for [gate]. */
    private fun FakeSharedProjects.holdNext(gate: CompletableDeferred<Unit>) {
        var held = false
        step = {
            if (!held) {
                held = true
                gate.await()
            }
            RepositoryResult.Content(listed)
        }
    }

    private fun held(mail: ScriptedMailRepository, drafts: ScriptedMailDraftRepository, projects: FakeSharedProjects) =
        MailViewModelFactory(mail, mail, drafts, ScriptedMailboxRepository(), mail, mail, mailSpaces(projects))
            .threadViewModel("t1")

    @Test fun `a draft written while the readers are read is not replaced by the one read before`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val projects = FakeSharedProjects()
            val linked = withDraft.copy(spaceProjects = listOf(MailSpaceProject("s1", "p1")))
            val drafts = ScriptedMailDraftRepository(
                read = MailCall(mailContent(mailDraft())),
                update = MailCall(mailDone(mailDraft(body = "Nový", version = "v2"))),
            )
            val vm = held(ScriptedMailRepository(thread = MailCall(mailContent(linked))), drafts, projects)
            runCurrent()
            projects.step = {
                gate.await()
                RepositoryResult.Content(projects.listed)
            }
            vm.onAction(MailThreadAction.Reload)
            runCurrent()

            vm.onAction(MailThreadAction.EditDraft("Nový"))
            runCurrent()
            gate.complete(Unit)
            runCurrent()

            assertEquals("Nový", vm.state.value.draft?.body)
            vm.close()
        }

    @Test fun `a shown draft whose readers answer late does not replace a newer version`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val linked = listOf(MailSpaceProject("s1", "p1"))
        val drafts = ScriptedMailDraftRepository(
            read = MailCall(mailContent(mailDraft(body = "Starý")), mailContent(mailDraft(body = "Nový"))),
        )
        val mail = ScriptedMailRepository(
            thread = MailCall(
                mailContent(mailDetail(spaceProjects = linked)),
                mailContent(withDraft.copy(spaceProjects = linked)),
            ),
        )
        val projects = FakeSharedProjects()
        val vm = held(mail, drafts, projects)
        runCurrent()
        projects.holdNext(gate)
        vm.onAction(MailThreadAction.ShowDraft("d1"))
        runCurrent()
        vm.onAction(MailThreadAction.Reload)
        runCurrent()

        gate.complete(Unit)
        runCurrent()

        assertEquals("Nový", vm.state.value.draft?.body)
        vm.close()
    }

    @Test fun `a send while the readers of another draft are read sends the draft that is shown`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val linked = withDraft.copy(spaceProjects = listOf(MailSpaceProject("s1", "p1")))
            val other = mailDraft(body = "Jiný").copy(id = "d2")
            val drafts = ScriptedMailDraftRepository(read = MailCall(mailContent(mailDraft()), mailContent(other)))
            val projects = FakeSharedProjects()
            val vm = held(ScriptedMailRepository(thread = MailCall(mailContent(linked))), drafts, projects)
            runCurrent()
            projects.holdNext(gate)
            vm.onAction(MailThreadAction.ShowDraft("d2"))
            runCurrent()
            assertEquals("d1", vm.state.value.draft?.id)

            vm.onAction(MailThreadAction.SendDraft("Dobrý den"))
            runCurrent()
            gate.complete(Unit)
            runCurrent()

            assertEquals(0, drafts.update.count)
            assertEquals(listOf("d1"), drafts.send.asked)
            vm.close()
        }

    @Test fun `a chosen draft survives a different draft found by a later load`() = runTest(dispatcher) {
        val selected = mailDraft(body = "Selected").copy(id = "d2")
        val drafts = ScriptedMailDraftRepository(
            read = MailCall(mailContent(mailDraft()), mailContent(selected), mailContent(mailDraft(body = "Reloaded"))),
        )
        val vm = held(ScriptedMailRepository(thread = MailCall(mailContent(withDraft))), drafts, FakeSharedProjects())
        runCurrent()
        vm.onAction(MailThreadAction.ShowDraft("d2"))
        runCurrent()
        vm.onAction(MailThreadAction.Reload)
        runCurrent()
        assertEquals("d2", vm.state.value.draft?.id)
        assertEquals("Selected", vm.state.value.draft?.body)
        vm.close()
    }

    @Test fun `a chosen draft replaces a different one installed while its readers wait`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val linked = listOf(MailSpaceProject("s1", "p1"))
        val selected = mailDraft(body = "Selected").copy(id = "d2")
        val drafts = ScriptedMailDraftRepository(read = MailCall(mailContent(selected), mailContent(mailDraft())))
        val mail = ScriptedMailRepository(
            thread = MailCall(
                mailContent(mailDetail(spaceProjects = linked)), mailContent(withDraft.copy(spaceProjects = linked)),
            ),
        )
        val projects = FakeSharedProjects()
        val vm = held(mail, drafts, projects)
        runCurrent()
        projects.holdNext(gate)
        vm.onAction(MailThreadAction.ShowDraft("d2"))
        runCurrent()
        vm.onAction(MailThreadAction.Reload)
        runCurrent()
        gate.complete(Unit)
        runCurrent()
        assertEquals("d2", vm.state.value.draft?.id)
        assertEquals("Selected", vm.state.value.draft?.body)
        vm.close()
    }

    @Test fun `a load begun before a choice cannot replace it when its thread answers`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val selected = mailDraft(body = "Selected").copy(id = "d2")
        val drafts = ScriptedMailDraftRepository(read = MailCall(mailContent(mailDraft()), mailContent(selected)))
        val mail = ScriptedMailRepository(
            thread = MailCall(mailContent(withDraft), answersLate(gate, RepositoryResult.Content(withDraft))),
        )
        val vm = held(mail, drafts, FakeSharedProjects())
        runCurrent()
        vm.onAction(MailThreadAction.Reload)
        runCurrent()
        vm.onAction(MailThreadAction.ShowDraft("d2"))
        runCurrent()
        gate.complete(Unit)
        runCurrent()
        assertEquals("d2", vm.state.value.draft?.id)
        vm.close()
    }

    @Test fun `the last of two explicitly chosen drafts wins`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val first = mailDraft(body = "First").copy(id = "d2")
        val second = mailDraft(body = "Second").copy(id = "d3")
        val drafts = ScriptedMailDraftRepository(
            read = MailCall(answersLate(gate, RepositoryResult.Content(first)), mailContent(second)),
        )
        val vm = held(ScriptedMailRepository(), drafts, FakeSharedProjects())
        runCurrent()
        vm.onAction(MailThreadAction.ShowDraft("d2"))
        runCurrent()
        vm.onAction(MailThreadAction.ShowDraft("d3"))
        runCurrent()
        gate.complete(Unit)
        runCurrent()
        assertEquals("d3", vm.state.value.draft?.id)
        vm.close()
    }

    @Test fun `a reload while the draft is written does not replace the draft that is sent`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val drafts = ScriptedMailDraftRepository(
            read = MailCall(mailContent(mailDraft()), mailContent(mailDraft(body = "Jiný"))),
            update = MailCall(answersLate(gate, RepositoryResult.Content(MailOutcome.Done(mailDraft(body = "Nový"))))),
        )
        val vm = held(ScriptedMailRepository(thread = MailCall(mailContent(withDraft))), drafts, FakeSharedProjects())
        runCurrent()
        vm.onAction(MailThreadAction.SendDraft("Nový"))
        runCurrent()

        vm.onAction(MailThreadAction.Reload)
        runCurrent()

        assertEquals("Dobrý den", vm.state.value.draft?.body)
        gate.complete(Unit)
        runCurrent()
        vm.close()
    }

    @Test fun `a saved text whose send failed is the text of the shown draft`() = runTest(dispatcher) {
        val drafts = ScriptedMailDraftRepository(
            update = MailCall(mailDone(mailDraft(body = "Nový", version = "v2"))),
            send = MailCall(mailFailure(FailureKind.UNAVAILABLE)),
        )
        val vm = held(ScriptedMailRepository(thread = MailCall(mailContent(withDraft))), drafts, FakeSharedProjects())
        runCurrent()

        vm.onAction(MailThreadAction.SendDraft("Nový"))
        runCurrent()

        assertEquals(MailSendPhase.FAILED, vm.state.value.sendPhase)
        assertEquals("Nový", vm.state.value.draft?.body)
        vm.close()
    }

    @Test fun `a draft that is not shown while the thread is read anew is not sent`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val drafts = ScriptedMailDraftRepository()
        val mail = ScriptedMailRepository(
            thread = MailCall(mailContent(withDraft), answersLate(gate, RepositoryResult.Content(withDraft))),
        )
        val vm = held(mail, drafts, FakeSharedProjects())
        runCurrent()
        vm.onAction(MailThreadAction.Retry)
        runCurrent()

        vm.onAction(MailThreadAction.SendDraft("Dobrý den"))
        runCurrent()

        gate.complete(Unit)
        runCurrent()

        assertEquals(0, drafts.send.count)
        vm.close()
    }
}
