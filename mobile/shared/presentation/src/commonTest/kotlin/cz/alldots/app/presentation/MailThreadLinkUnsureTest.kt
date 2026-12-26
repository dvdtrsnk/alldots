package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailSpaceRefusal
import cz.alldots.app.domain.MailSpaceOutcome
import cz.alldots.app.domain.MailSpaceProject
import cz.alldots.app.domain.MailThreadDetail
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** What goes through the link of a thread after a write of it failed, which the server may have carried out. */
@OptIn(ExperimentalCoroutinesApi::class)
class MailThreadLinkUnsureTest : MailThreadSpaceFixture() {
    @Test fun `after a lost answer to a new link nothing is sent until the thread says where it leads`() =
        runTest(dispatcher) {
            projects.listed = listOf(sharedProject(FAMILY, "p0"), sharedProject(CLUB, "c0"))
            val unreadable = mailFailure<MailThreadDetail>(FailureKind.UNAVAILABLE)
            val club = MailSpaceProject("s3", "c1")
            val mail = ScriptedMailRepository(
                thread = MailCall(
                    mailContent(linked),
                    unreadable,
                    unreadable,
                    mailContent(mailDetail(messages, spaceProjects = listOf(club))),
                ),
            )
            val gate = CompletableDeferred<Unit>()
            val lost = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            val writes = ScriptedMailSpaceRepository(links = MailCall(answersLate(gate, lost)))
            val vm = open(writes = writes, mail = mail)
            vm.space(MailThreadSpaceAction.OpenPicker)
            runCurrent()
            vm.space(MailThreadSpaceAction.Link("s3", "c1"))
            vm.space(MailThreadSpaceAction.ConfirmLink)
            vm.onAction(MailThreadAction.CopyAttachment("e3", "a1", GARDEN_REF))
            vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))
            assertNull(vm.space.taskForm, "the link is being written")
            gate.complete(Unit)
            runCurrent()
            vm.space(MailThreadSpaceAction.ClosePicker)
            assertTrue(vm.state.value.actionFailed, "the choice closed before the question, so the thread says it")

            vm.onAction(MailThreadAction.CopyAttachment("e3", "a1", GARDEN_REF))
            runCurrent()
            assertTrue(vm.state.value.actionFailed)
            vm.onAction(MailThreadAction.DismissFailure)
            vm.onAction(MailThreadAction.CopyAttachment("e3", "a1", GARDEN_REF))
            runCurrent()
            assertEquals("s3", vm.link?.project?.spaceId)
            assertEquals(0, writes.copies.count, "the thread turned out to lead elsewhere")
            assertTrue(vm.state.value.actionFailed)
            assertEquals(MailSpaceRefusal.LINK_CHANGED, vm.space.failure?.refusal)

            vm.onAction(MailThreadAction.CopyAttachment("e3", "a1", club.toRef()))
            runCurrent()
            assertEquals(listOf(Triple("e3", "a1", club)), writes.copies.asked)
            vm.close()
        }

    @Test fun `a task is offered once the thread confirmed the link a failed removal left`() = runTest(dispatcher) {
        val unreadable = mailFailure<MailThreadDetail>(FailureKind.UNAVAILABLE)
        val mail = ScriptedMailRepository(thread = MailCall(mailContent(linked), unreadable, mailContent(linked)))
        val lost = mailFailure<MailSpaceOutcome<Unit>>(FailureKind.UNAVAILABLE)
        val vm = open(writes = ScriptedMailSpaceRepository(unlinks = MailCall(lost)), mail = mail)
        vm.space(MailThreadSpaceAction.Unlink(GARDEN_REF))
        runCurrent()

        vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))
        assertNull(vm.space.taskForm)
        runCurrent()

        assertEquals<Pair<String, MailSpaceFailure?>?>("Re: Nabídka" to null, vm.form)
        vm.close()
    }

    /** A thread whose removal of the link failed and could not be read since, with the [reads] that follow. */
    private fun TestScope.openUnsure(
        writes: ScriptedMailSpaceRepository,
        vararg reads: ScriptedStep<MailThreadDetail>,
    ): MailThreadViewModel {
        val unreadable = mailFailure<MailThreadDetail>(FailureKind.UNAVAILABLE)
        val mail = ScriptedMailRepository(thread = MailCall(mailContent(linked), unreadable, *reads))
        val vm = open(writes = writes, mail = mail)
        vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))
        vm.space(MailThreadSpaceAction.Unlink(GARDEN_REF))
        runCurrent()
        return vm
    }

    @Test fun `everything asked for while the link is confirmed is sent by the read that confirms it`() =
        runTest(dispatcher) {
            val writes = failedRemoval()
            val vm = openUnsure(writes, neverAnswers(), neverAnswers(), neverAnswers(), mailContent(linked))

            vm.onAction(MailThreadAction.CopyAttachment("e3", "a1", GARDEN_REF))
            runCurrent()
            vm.onAction(MailThreadAction.CopyAttachment("e3", "a2", GARDEN_REF))
            runCurrent()
            vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
            runCurrent()
            assertEquals(0, writes.copies.count + writes.tasks.count, "the link is not confirmed yet")
            vm.onAction(MailThreadAction.Refresh)
            runCurrent()

            assertEquals(listOf("a1", "a2"), writes.copies.asked.map { it.second })
            assertEquals(listOf("Zavolat"), writes.tasks.asked.map { it.third.name })
            vm.close()
        }

    @Test fun `what the person takes back while the link is confirmed is not sent`() = runTest(dispatcher) {
        val cases = listOf(MailThreadSpaceAction.Unlink(GARDEN_REF) to 0, MailThreadSpaceAction.CloseTaskForm to 1)
        for ((takenBack, copies) in cases) {
            val gate = CompletableDeferred<Unit>()
            val writes = failedRemoval(neverAnswers())
            val vm = openUnsure(writes, answersLate(gate, RepositoryResult.Content(linked)))
            vm.onAction(MailThreadAction.CopyAttachment("e3", "a1", GARDEN_REF))
            vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))

            vm.space(takenBack)
            gate.complete(Unit)
            runCurrent()

            assertEquals(0, writes.tasks.count, "$takenBack")
            assertEquals(copies, writes.copies.count, "$takenBack")
            vm.close()
        }
    }

    @Test fun `taking one link away keeps what waits for another`() = runTest(dispatcher) {
        projects.listed = listOf(sharedProject(FAMILY, "p0"), sharedProject(CLUB, "c0"))
        val hall = MailSpaceProject("s3", "c1")
        val both = mailDetail(messages, spaceProjects = listOf(GARDEN_LINK, hall))
        val mail = ScriptedMailRepository(
            thread = MailCall(
                mailContent(both),
                mailFailure(FailureKind.UNAVAILABLE),
                neverAnswers(),
                mailContent(mailDetail(messages, spaceProjects = listOf(hall))),
            ),
        )
        val writes = failedRemoval(spaceDone(Unit))
        val vm = open(writes = writes, mail = mail)
        vm.space(MailThreadSpaceAction.Unlink(GARDEN_REF))
        runCurrent()
        vm.onAction(MailThreadAction.CopyAttachment("e3", "a1", hall.toRef()))
        runCurrent()

        vm.space(MailThreadSpaceAction.Unlink(GARDEN_REF))
        runCurrent()

        assertEquals(listOf(Triple("e3", "a1", hall)), writes.copies.asked)
        vm.close()
    }

    @Test fun `the last of the tasks asked for while the link is confirmed is made`() = runTest(dispatcher) {
        val writes = failedRemoval()
        val vm = openUnsure(writes, mailContent(linked))
        vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
        vm.space(MailThreadSpaceAction.CreateTask("Zavolat dodavateli", null))
        runCurrent()

        assertEquals(listOf("Zavolat dodavateli"), writes.tasks.asked.map { it.third.name })
        vm.close()
    }
}
