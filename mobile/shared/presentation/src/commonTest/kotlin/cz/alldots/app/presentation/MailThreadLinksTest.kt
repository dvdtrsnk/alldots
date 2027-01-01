package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailSharePreview
import cz.alldots.app.core.MailSpaceRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.MailSpaceItemRef
import cz.alldots.app.domain.MailSpaceProject
import cz.alldots.app.domain.MailThreadDetail
import cz.alldots.app.domain.ProjectNode
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val HALL_LINK = MailSpaceProject("s3", "c1")

/** A thread linked to several shared projects, the suggestion and the question before it is added. */
@OptIn(ExperimentalCoroutinesApi::class)
class MailThreadLinksTest : MailThreadSpaceFixture() {
    private val both = mailDetail(messages, spaceProjects = listOf(GARDEN_LINK, HALL_LINK))
    private val hallOnly = mailDetail(messages, spaceProjects = listOf(HALL_LINK))
    private val suggesting = mailDetail(messages, suggestedProject = GARDEN_LINK)

    private fun shareBoth() {
        projects.listed = listOf(sharedProject(FAMILY, "p0"), sharedProject(CLUB, "c0"))
    }

    private fun MailThreadViewModel.linkedRefs() = space.links.map { it.project }

    @Test fun `a second link leaves the first`() = runTest(dispatcher) {
        shareBoth()
        val writes = ScriptedMailSpaceRepository()
        val vm = open(linked, both, writes = writes)

        link(vm, HALL)

        assertEquals(listOf("t1" to HALL_LINK), writes.links.asked)
        assertEquals(listOf(GARDEN_REF, HALL_LINK.toRef()), vm.linkedRefs())
        vm.close()
    }

    @Test fun `a server that replaced the link is shown as it answers`() = runTest(dispatcher) {
        shareBoth()
        val vm = open(linked, hallOnly)

        link(vm, HALL)

        assertEquals(listOf(HALL_LINK.toRef()), vm.linkedRefs())
        vm.close()
    }

    @Test fun `one of two links is taken away`() = runTest(dispatcher) {
        shareBoth()
        val writes = ScriptedMailSpaceRepository()
        val vm = open(both, hallOnly, writes = writes)

        vm.space(MailThreadSpaceAction.Unlink(GARDEN_REF))
        runCurrent()

        assertEquals(listOf("t1" to GARDEN_LINK), writes.unlinks.asked)
        assertEquals(listOf(HALL_LINK.toRef()), vm.linkedRefs())
        vm.close()
    }

    @Test fun `a written link shows though the thread cannot be read again`() = runTest(dispatcher) {
        val mail = ScriptedMailRepository(
            thread = MailCall(mailContent(unlinked), mailFailure(FailureKind.UNAVAILABLE)),
        )
        val vm = open(mail = mail)

        link(vm)
        assertEquals(listOf(GARDEN_REF), vm.linkedRefs())
        vm.space(MailThreadSpaceAction.Unlink(GARDEN_REF))
        runCurrent()

        assertEquals(emptyList(), vm.linkedRefs())
        vm.close()
    }

    @Test fun `a question stays while another link is being written`() = runTest(dispatcher) {
        shareBoth()
        val vm = open(linked, writes = ScriptedMailSpaceRepository(unlinks = MailCall(neverAnswers())))
        vm.space(MailThreadSpaceAction.Unlink(GARDEN_REF))
        vm.space(MailThreadSpaceAction.OpenPicker)
        runCurrent()
        vm.space(MailThreadSpaceAction.Link("s3", "c1"))

        vm.space(MailThreadSpaceAction.ConfirmLink)

        assertEquals(HALL_LINK.toRef(), vm.space.question?.project?.project)
        vm.close()
    }

    @Test fun `a late preview of an earlier question does not reach the next one`() = runTest(dispatcher) {
        shareBoth()
        val gate = CompletableDeferred<Unit>()
        val earlier = answersLate(gate, RepositoryResult.Content(MailSharePreview(9, 9, 9, false)))
        val preview = MailSharePreview(1, 0, 0, true)
        val writes = ScriptedMailSpaceRepository(previews = MailCall(earlier, mailContent(preview)))
        val vm = open(suggesting, writes = writes)
        vm.space(MailThreadSpaceAction.OpenPicker)
        runCurrent()
        vm.space(MailThreadSpaceAction.Link("s3", "c1"))
        runCurrent()

        vm.space(MailThreadSpaceAction.Link("s1", "p1"))
        runCurrent()
        gate.complete(Unit)
        runCurrent()

        assertEquals(preview, vm.space.question?.preview)
        vm.close()
    }

    @Test fun `a task and a copy name their link`() = runTest(dispatcher) {
        shareBoth()
        val writes = ScriptedMailSpaceRepository(
            tasks = MailCall(spaceDone(MailSpaceItemRef("s3", "k1"))),
        )
        val vm = open(both, writes = writes)

        vm.space(MailThreadSpaceAction.OpenTaskForm(HALL_LINK.toRef()))
        vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
        vm.onAction(MailThreadAction.CopyAttachment("e3", "a1", HALL_LINK.toRef()))
        runCurrent()

        assertEquals(HALL_LINK, writes.tasks.asked.single().second)
        assertEquals(HALL_LINK, writes.copies.asked.single().third)
        assertEquals(setOf(HALL_LINK.toRef()), vm.file("a1").spaceCopies.keys)
        assertEquals("Klub", vm.space.madeTask?.spaceName)
        vm.close()
    }

    @Test fun `a task waiting for the link is refused when only another link is left`() = runTest(dispatcher) {
        shareBoth()
        val unreadable = mailFailure<MailThreadDetail>(FailureKind.UNAVAILABLE)
        val mail = ScriptedMailRepository(
            thread = MailCall(mailContent(both), unreadable, mailContent(hallOnly)),
        )
        val writes = failedRemoval()
        val vm = open(writes = writes, mail = mail)
        vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))
        vm.space(MailThreadSpaceAction.Unlink(GARDEN_REF))
        runCurrent()

        vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
        runCurrent()

        assertEquals(0, writes.tasks.count)
        assertEquals(MailSpaceRefusal.LINK_CHANGED, vm.space.taskForm?.failure?.refusal)
        vm.close()
    }

    @Test fun `a closed project is not offered`() = runTest(dispatcher) {
        val closed = mailDetail(messages, suggestedProject = MailSpaceProject("s1", "p2"))
        val vm = open(closed)
        vm.space(MailThreadSpaceAction.OpenPicker)
        runCurrent()

        assertNull(vm.space.suggested)
        assertFalse(vm.space.picker?.projects.orEmpty().any { it.id == "p2" })
        vm.close()
    }

    @Test fun `a suggestion is shown until it is linked`() = runTest(dispatcher) {
        val vm = open(suggesting, linked)
        val view = MailSpaceProjectView(GARDEN_REF, MailSpaceProjectPhase.READY, "Zahrada", "Rodina")
        assertEquals(view, vm.space.suggested)

        vm.space(MailThreadSpaceAction.Link("s1", "p1"))
        assertEquals(view, vm.space.question?.project)
        vm.space(MailThreadSpaceAction.ConfirmLink)
        runCurrent()

        assertNull(vm.space.suggested)
        assertEquals(listOf(view), vm.space.links)
        vm.close()
    }

    @Test fun `a suggestion that is linked already or cannot be named is left out`() = runTest(dispatcher) {
        val both = mailDetail(messages, spaceProjects = listOf(GARDEN_LINK), suggestedProject = GARDEN_LINK)
        val unreadable = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        for ((thread, tree) in listOf(both to catalog.tree, suggesting to unreadable)) {
            catalog.tree = tree
            val vm = open(thread)
            assertNull(vm.space.suggested)
            vm.close()
        }
    }

    @Test fun `a person who can only read sees no suggestion and an editor can link`() = runTest(dispatcher) {
        projects.listed = listOf(sharedProject(FAMILY.copy(role = SpaceRole.VIEWER), "p0"))
        val reader = open(suggesting)
        assertNull(reader.space.suggested)
        reader.close()

        projects.listed = listOf(sharedProject(FAMILY.copy(role = SpaceRole.EDITOR), "p0"))
        val writes = ScriptedMailSpaceRepository()
        val editor = open(suggesting, linked, writes = writes)
        assertEquals(GARDEN_REF, editor.space.suggested?.project)

        link(editor)

        assertEquals(1, writes.links.count)
        editor.close()
    }

    @Test fun `nothing that adds is sent before the question is confirmed`() = runTest(dispatcher) {
        for (fromSuggestion in listOf(false, true)) {
            val writes = ScriptedMailSpaceRepository()
            val vm = open(if (fromSuggestion) suggesting else unlinked, linked, writes = writes)
            if (!fromSuggestion) {
                vm.space(MailThreadSpaceAction.OpenPicker)
                runCurrent()
            }

            vm.space(MailThreadSpaceAction.Link("s1", "p1"))
            runCurrent()

            assertEquals(0, writes.links.count)
            assertNull(vm.space.picker)
            assertEquals(MailSharePreview(3, 1, 1024, true), vm.space.question?.preview)
            vm.space(MailThreadSpaceAction.DismissLink)
            vm.space(MailThreadSpaceAction.ConfirmLink)
            runCurrent()
            assertNull(vm.space.question)
            assertEquals(0, writes.links.count)
            vm.close()
        }
    }

    @Test fun `the question stands and can be confirmed when the preview fails or is late`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val answers = listOf<ScriptedStep<MailSharePreview>>(
            mailFailure(FailureKind.REJECTED),
            answersLate(gate, RepositoryResult.Content(MailSharePreview(1, 0, 0, false))),
        )
        for (answer in answers) {
            val writes = ScriptedMailSpaceRepository(previews = MailCall(answer))
            val vm = open(suggesting, linked, writes = writes)
            vm.space(MailThreadSpaceAction.Link("s1", "p1"))
            runCurrent()
            assertEquals(GARDEN_REF, vm.space.question?.project?.project)
            assertNull(vm.space.question?.preview)

            vm.space(MailThreadSpaceAction.ConfirmLink)
            runCurrent()

            assertEquals(1, writes.links.count)
            assertNull(vm.space.question)
            vm.close()
        }
    }

    @Test fun `a link whose tenant did not answer is an error and not gone`() = runTest(dispatcher) {
        catalog.tree = RepositoryResult.Content(
            ProjectTree.of(listOf(ProjectNode("c1", "Klubovna", null, tenant = Tenant.Space("s3")))),
        )
        val vm = open(linked)

        assertEquals(MailSpaceProjectPhase.ERROR, vm.link?.phase)
        assertEquals("Rodina", vm.link?.spaceName)
        vm.close()
    }

    @Test fun `a linked subproject missing from the tree is gone only when its space answered`() =
        runTest(dispatcher) {
            val space = Tenant.Space("s1")
            val root = ProjectNode("p0", "Rodina", null, tenant = space, shared = true)
            val remembered = ProjectNode("c2", "Dílna", "p0", tenant = space)
            listOf(
                Triple(listOf(root), setOf<Tenant>(space), MailSpaceProjectPhase.ERROR),
                Triple(listOf(root, remembered), setOf<Tenant>(space), MailSpaceProjectPhase.ERROR),
                Triple(listOf(root, remembered), emptySet<Tenant>(), MailSpaceProjectPhase.UNAVAILABLE),
            ).forEach { (nodes, unanswered, phase) ->
                catalog.tree = RepositoryResult.Content(ProjectTree.of(nodes, emptySet(), unanswered))
                val vm = open(linked)

                assertEquals(phase, vm.link?.phase, "$nodes $unanswered")
                vm.close()
            }
        }

    @Test fun `a link of a space that is shared with the person no more is gone`() = runTest(dispatcher) {
        catalog.tree = RepositoryResult.Content(ProjectTree.of(emptyList()))
        projects.listed = emptyList()
        val vm = open(linked)

        assertEquals(MailSpaceProjectPhase.UNAVAILABLE, vm.link?.phase)
        vm.close()
    }

    @Test fun `a link is not shown as gone while the shared projects cannot be read`() = runTest(dispatcher) {
        catalog.tree = RepositoryResult.Content(ProjectTree.of(emptyList()))
        projects.step = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        val vm = open(linked)

        assertEquals(MailSpaceProjectPhase.ERROR, vm.link?.phase)
        vm.close()
    }

    @Test fun `a lost space takes its question and suggestion, and no late answer brings them back`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val late = answersLate(gate, RepositoryResult.Content(MailSharePreview(1, 0, 0, false)))
            val vm = open(suggesting, writes = ScriptedMailSpaceRepository(previews = MailCall(late)))
            vm.space(MailThreadSpaceAction.Link("s1", "p1"))
            runCurrent()

            lostSpaces.emit("s1")
            gate.complete(Unit)
            runCurrent()

            assertNull(vm.space.question)
            assertNull(vm.space.suggested)
            vm.close()
        }

    @Test fun `losing the only space ends the offer and a suggestion still being named`() = runTest(dispatcher) {
        projects.listed = listOf(sharedProject(FAMILY, "p0"))
        val gate = CompletableDeferred<Unit>()
        catalog.openStep = {
            gate.await()
            RepositoryResult.Content(listOf(GARDEN))
        }
        val vm = open(suggesting)
        assertTrue(vm.space.canLink)

        lostSpaces.emit("s1")
        runCurrent()
        assertFalse(vm.space.canLink)
        gate.complete(Unit)
        runCurrent()

        assertNull(vm.space.suggested)
        vm.close()
    }

    @Test fun `a read of the projects on its way when a space is lost does not bring its projects back`() =
        runTest(dispatcher) {
            shareBoth()
            val gate = CompletableDeferred<Unit>()
            val vm = open(unlinked)
            var reads = 0
            catalog.openStep = {
                if (reads++ == 0) {
                    gate.await()
                    RepositoryResult.Content(listOf(GARDEN, HALL))
                } else {
                    RepositoryResult.Content(listOf(HALL))
                }
            }
            vm.space(MailThreadSpaceAction.OpenPicker)
            runCurrent()

            projects.listed = listOf(sharedProject(CLUB, "c0"))
            lostSpaces.emit("s1")
            gate.complete(Unit)
            runCurrent()

            assertEquals(listOf(HALL), vm.space.picker?.projects)
            vm.close()
        }

    @Test fun `a lost space takes its projects out of the read choice`() = runTest(dispatcher) {
        shareBoth()
        val vm = open(unlinked)
        vm.space(MailThreadSpaceAction.OpenPicker)
        runCurrent()
        assertEquals(listOf(GARDEN, HALL), vm.space.picker?.projects)

        lostSpaces.emit("s1")
        runCurrent()

        assertEquals(listOf(HALL), vm.space.picker?.projects)
        vm.close()
    }

    @Test fun `neither a personal project nor one that can only be read is offered`() = runTest(dispatcher) {
        val personal = ProjectRef("x1", "Own")
        val readOnly = ProjectRef("p1", "Zahrada", spaceId = "s1", readOnly = true)
        catalog.open = RepositoryResult.Content(listOf(personal, readOnly, HALL))
        shareBoth()
        val vm = open(suggesting)

        vm.space(MailThreadSpaceAction.OpenPicker)
        runCurrent()

        assertEquals(listOf(HALL), vm.space.picker?.projects)
        assertNull(vm.space.suggested)
        vm.close()
    }
}
