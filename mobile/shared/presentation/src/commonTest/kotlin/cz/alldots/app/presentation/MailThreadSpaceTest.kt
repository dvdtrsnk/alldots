package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailContentUnavailable
import cz.alldots.app.core.MailRefusal
import cz.alldots.app.core.MailSpaceRefusal
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.MailSpaceItemRef
import cz.alldots.app.domain.MailSpaceOutcome
import cz.alldots.app.domain.MailSpaceProject
import cz.alldots.app.domain.ProjectNode
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The link of a thread to a project of a space, and the task and the copies made through it. */
@OptIn(ExperimentalCoroutinesApi::class)
class MailThreadSpaceTest : MailThreadSpaceFixture() {
    /** The tree of the shared project of the person, which has no `p1` any more. */
    private val withoutGarden = ProjectTree.of(listOf(ProjectNode("p0", "Dům", null, tenant = Tenant.Space("s1"))))

    @Test fun `the choice offers the open projects of the shared projects the person can edit`() =
        runTest(dispatcher) {
            val vm = open(unlinked)
            assertTrue(vm.space.canLink)

            vm.space(MailThreadSpaceAction.OpenPicker)
            assertEquals(MailSpacePicker(projectsPhase = ChoicesPhase.LOADING), vm.space.picker)
            runCurrent()

            assertEquals(MailSpacePicker(listOf(GARDEN, HALL), ChoicesPhase.READY), vm.space.picker)
            assertEquals(listOf("projects"), catalog.asked)
            vm.close()
        }

    @Test fun `a person who can edit no shared project is offered nothing`() = runTest(dispatcher) {
        projects.listed = listOf(sharedProject(TEAM, "t0"), sharedProject(FAMILY.copy(role = SpaceRole.VIEWER), "p0"))
        val vm = open(unlinked)

        vm.space(MailThreadSpaceAction.OpenPicker)
        runCurrent()

        assertEquals(MailThreadSpaceState(), vm.space)
        vm.close()
    }

    @Test fun `a list of projects that cannot be read is an error that can be read again`() = runTest(dispatcher) {
        catalog.open = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val vm = open(unlinked)
        vm.space(MailThreadSpaceAction.OpenPicker)
        runCurrent()
        assertEquals(ChoicesPhase.ERROR, vm.space.picker?.projectsPhase)

        catalog.open = RepositoryResult.Content(listOf(GARDEN))
        vm.space(MailThreadSpaceAction.RetryProjects)
        runCurrent()

        assertEquals(ChoicesPhase.READY, vm.space.picker?.projectsPhase)
        val asked = catalog.asked.size
        vm.space(MailThreadSpaceAction.RetryProjects)
        runCurrent()
        assertEquals(asked, catalog.asked.size, "Only a failed list is read again on request")
        vm.close()
    }

    @Test fun `a confirmed link is sent once shows its names and reads the thread again`() = runTest(dispatcher) {
        val writes = ScriptedMailSpaceRepository()
        val mail = mailOf(unlinked, linked)
        val vm = open(writes = writes, mail = mail)
        assertNull(vm.link)
        vm.space(MailThreadSpaceAction.OpenPicker)
        runCurrent()

        vm.space(MailThreadSpaceAction.Link("s1", "unknown"))
        assertNull(vm.space.question)
        vm.space(MailThreadSpaceAction.Link("s1", "p1"))
        val expected = MailSpaceProjectView(GARDEN_REF, MailSpaceProjectPhase.READY, "Zahrada", "Rodina")
        assertEquals(expected, vm.space.question?.project)
        vm.space(MailThreadSpaceAction.ConfirmLink)
        vm.space(MailThreadSpaceAction.ConfirmLink)
        assertTrue(vm.space.writingLink)
        runCurrent()

        assertEquals(listOf("t1" to GARDEN_LINK), writes.links.asked)
        assertEquals(MailThreadSpaceState(true, listOf(expected)), vm.space)
        assertEquals(2, mail.thread.count)
        vm.space(MailThreadSpaceAction.OpenPicker)
        runCurrent()
        vm.space(MailThreadSpaceAction.Link("s1", "p1"))
        assertNull(vm.space.question, "A project already linked is not asked about")
        vm.close()
    }

    @Test fun `a link that did not go through says why in the thread or in the choice opened meanwhile`() =
        runTest(dispatcher) {
            val failure = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            val writes = ScriptedMailSpaceRepository(links = MailCall({ failure }))
            val mail = mailOf(unlinked)
            val vm = open(writes = writes, mail = mail)
            link(vm)

            assertTrue(vm.state.value.actionFailed)
            assertEquals(MailSpaceFailure(FailureKind.UNAVAILABLE), vm.space.failure)
            assertEquals(2, mail.thread.count, "the server may have written the link all the same")
            assertNull(vm.link)
            vm.onAction(MailThreadAction.DismissFailure)
            assertNull(vm.space.failure)

            vm.space(MailThreadSpaceAction.OpenPicker)
            runCurrent()
            vm.space(MailThreadSpaceAction.Link("s1", "p1"))
            vm.space(MailThreadSpaceAction.ConfirmLink)
            vm.space(MailThreadSpaceAction.OpenPicker)
            runCurrent()
            assertEquals(MailSpaceFailure(FailureKind.UNAVAILABLE), vm.space.picker?.failure)
            assertFalse(vm.state.value.actionFailed)
            vm.close()
        }

    @Test fun `a link that could not be removed stays and says why`() = runTest(dispatcher) {
        val refused = spaceRefused<Unit>(MailSpaceRefusal.NOT_FOUND)
        val cases = listOf(
            refused to MailSpaceFailure(FailureKind.REJECTED, refusal = MailSpaceRefusal.NOT_FOUND),
            mailFailure<MailSpaceOutcome<Unit>>(FailureKind.UNAVAILABLE) to MailSpaceFailure(FailureKind.UNAVAILABLE),
        )
        for ((failing, failure) in cases) {
            val vm = open(linked, writes = ScriptedMailSpaceRepository(unlinks = MailCall(failing)))
            vm.space(MailThreadSpaceAction.Unlink(GARDEN_REF))
            runCurrent()

            assertEquals(GARDEN_REF, vm.link?.project)
            assertFalse(vm.space.writingLink)
            assertTrue(vm.state.value.actionFailed)
            assertEquals(failure, vm.space.failure)
            vm.close()
        }
    }

    @Test fun `a later failure of the thread does not repeat the reason of its space`() = runTest(dispatcher) {
        val mail = ScriptedMailRepository(
            thread = MailCall(mailContent(linked)),
            flag = MailCall(mailRefused(MailRefusal.REAUTHORIZATION_REQUIRED)),
            moves = MailCall(mailRefused(MailRefusal.REAUTHORIZATION_REQUIRED)),
            tasks = MailCall(mailFailure(FailureKind.UNAVAILABLE)),
        )
        val cases = listOf(
            MailThreadAction.ToggleFlag to MailRefusal.REAUTHORIZATION_REQUIRED,
            MailThreadAction.Move(MailThreadMove.ARCHIVE) to MailRefusal.REAUTHORIZATION_REQUIRED,
            MailThreadAction.AddTask to null,
        )
        val vm = open(writes = failedRemoval(), mail = mail)
        for ((action, refusal) in cases) {
            vm.space(MailThreadSpaceAction.Unlink(GARDEN_REF))
            runCurrent()
            assertEquals(MailSpaceFailure(FailureKind.UNAVAILABLE), vm.space.failure)

            vm.onAction(action)
            runCurrent()

            assertTrue(vm.state.value.actionFailed, "$action")
            assertEquals(refusal, vm.state.value.actionRefusal, "$action")
            assertNull(vm.space.failure, "$action")
        }
        vm.close()
    }

    @Test fun `a refused link names the reason and reads the projects and the thread again`() = runTest(dispatcher) {
        val writes = ScriptedMailSpaceRepository(links = MailCall(spaceRefused(MailSpaceRefusal.NOT_OWNER)))
        val mail = mailOf(unlinked)
        val vm = open(writes = writes, mail = mail)
        vm.space(MailThreadSpaceAction.OpenPicker)
        runCurrent()
        projects.listed = listOf(sharedProject(FAMILY.copy(role = SpaceRole.VIEWER), "p0"))

        vm.space(MailThreadSpaceAction.Link("s1", "p1"))
        vm.space(MailThreadSpaceAction.ConfirmLink)
        runCurrent()

        assertEquals(MailSpaceRefusal.NOT_OWNER, vm.space.failure?.refusal)
        assertFalse(vm.space.canLink)
        assertEquals(2, mail.thread.count)
        vm.close()
    }

    @Test fun `the names of a link come from the project list of the space`() = runTest(dispatcher) {
        val unreadable = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val cases = listOf(
            Triple("p1", catalog.tree, MailSpaceProjectPhase.READY to "Zahrada"),
            Triple("p2", catalog.tree, MailSpaceProjectPhase.READY to "Hotovo"),
            Triple("gone", catalog.tree, MailSpaceProjectPhase.UNAVAILABLE to null),
            Triple("p1", unreadable, MailSpaceProjectPhase.ERROR to null),
        )
        for ((projectId, tree, shown) in cases) {
            catalog.tree = tree
            catalog.asked.clear()
            val vm = open(mailDetail(messages, spaceProjects = listOf(MailSpaceProject("s1", projectId))))

            val link = vm.link
            assertEquals(shown, link?.phase to link?.projectName, projectId)
            assertEquals("Rodina", link?.spaceName, projectId)
            assertEquals(listOf("tree"), catalog.asked, projectId)
            vm.close()
        }
    }

    @Test fun `an unavailable project can still be unlinked`() = runTest(dispatcher) {
        val writes = ScriptedMailSpaceRepository()
        val gone = mailDetail(messages, spaceProjects = listOf(MailSpaceProject("s1", "gone")))
        val vm = open(gone, unlinked, writes = writes)
        assertEquals(MailSpaceProjectPhase.UNAVAILABLE, vm.link?.phase)

        vm.space(MailThreadSpaceAction.Unlink(MailSpaceProjectRef("s1", "gone")))
        runCurrent()

        assertEquals(1, writes.unlinks.count)
        assertNull(vm.link)
        vm.close()
    }

    @Test fun `spaces that cannot be read again stay offered`() = runTest(dispatcher) {
        val vm = open(unlinked)
        projects.step = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }

        vm.onAction(MailThreadAction.Refresh)
        runCurrent()

        assertTrue(vm.space.canLink)
        vm.close()
    }

    @Test fun `what the device learns of the spaces reaches the open thread`() = runTest(dispatcher) {
        val current = catalog.tree
        catalog.tree = RepositoryResult.Content(withoutGarden)
        catalog.open = RepositoryResult.Content(emptyList())
        val vm = open(linked)
        vm.space(MailThreadSpaceAction.OpenPicker)
        runCurrent()
        assertEquals(MailSpaceProjectPhase.UNAVAILABLE, vm.link?.phase)

        catalog.tree = current
        catalog.open = RepositoryResult.Content(listOf(GARDEN))
        changes.emit(Unit)
        runCurrent()

        assertEquals(MailSpaceProjectPhase.READY to "Zahrada", vm.link?.phase to vm.link?.projectName)
        assertEquals(MailSpacePicker(listOf(GARDEN), ChoicesPhase.READY), vm.space.picker)
        vm.close()
    }

    @Test fun `the offer leaves when the person may not edit the space any more`() = runTest(dispatcher) {
        val mail = mailOf(linked, unlinked)
        val vm = open(mail = mail)
        changes.emit(Unit)
        runCurrent()
        assertEquals(1, mail.thread.count, "the person still edits it")

        projects.listed = listOf(sharedProject(FAMILY.copy(role = SpaceRole.VIEWER), "p0"))
        changes.emit(Unit)
        runCurrent()

        assertEquals(MailThreadSpaceState(), vm.space)
        assertEquals(2, mail.thread.count)
        vm.close()
    }

    @Test fun `what a second read of the projects answers replaces the first`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        var reads = 0
        catalog.openStep = {
            reads += 1
            val read = reads
            if (read == 1) withContext(NonCancellable) { gate.await() }
            RepositoryResult.Content(listOf(GARDEN.copy(id = "read:$read")))
        }
        val vm = open(unlinked)
        vm.space(MailThreadSpaceAction.OpenPicker)
        runCurrent()
        vm.space(MailThreadSpaceAction.OpenPicker)
        runCurrent()
        gate.complete(Unit)
        runCurrent()

        assertEquals(listOf("read:2"), vm.space.picker?.projects?.map { it.id })
        vm.close()
    }

    @Test fun `what was read of a link stays when the project list cannot be read again`() = runTest(dispatcher) {
        val cases = listOf(
            GARDEN_LINK to (MailSpaceProjectPhase.READY to "Zahrada"),
            MailSpaceProject("s1", "gone") to (MailSpaceProjectPhase.UNAVAILABLE to null),
        )
        val tree = catalog.tree
        for ((link, shown) in cases) {
            catalog.tree = tree
            val vm = open(mailDetail(messages, spaceProjects = listOf(link)))
            assertEquals(shown.first, vm.link?.phase)
            catalog.tree = RepositoryResult.Failure(FailureKind.UNAVAILABLE)

            vm.onAction(MailThreadAction.Refresh)
            runCurrent()

            assertEquals(shown, vm.link?.phase to vm.link?.projectName)
            vm.close()
        }
    }

    @Test fun `a task starts with the subject is sent once and is offered to be opened in the space`() =
        runTest(dispatcher) {
            val writes = ScriptedMailSpaceRepository()
            val vm = open(linked, writes = writes)
            val effects = collectEffects(vm)
            vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))
            assertEquals<Pair<String, MailSpaceFailure?>?>("Re: Nabídka" to null, vm.form)

            vm.space(MailThreadSpaceAction.CreateTask("  ", null))
            vm.space(MailThreadSpaceAction.CreateTask(" Zavolat ", "2026-12-24"))
            vm.space(MailThreadSpaceAction.CreateTask(" Zavolat ", "2026-12-24"))
            assertTrue(vm.space.creatingTask)
            runCurrent()

            val (threadId, project, task) = writes.tasks.asked.single()
            assertEquals("t1" to GARDEN_LINK, threadId to project)
            assertEquals("Zavolat" to "2026-12-24", task.name to task.day)
            assertFalse(vm.space.creatingTask)
            assertNull(vm.space.taskForm)
            val item = MailSpaceItem(MailSpaceItemKind.TASK, "s1", "k1")
            assertEquals(MailSpaceMadeTask(item, "Zavolat", "Rodina"), vm.space.madeTask)

            vm.onAction(MailThreadAction.Open(MailThreadTarget.InSpace(item)))
            runCurrent()
            assertEquals(listOf<MailThreadEffect>(MailThreadEffect.OpenInSpace(item)), effects)
            vm.close()
        }

    @Test fun `a task made after the person became a viewer names the space as its link does`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val made = RepositoryResult.Content(MailSpaceOutcome.Done(MailSpaceItemRef("s1", "k1")))
            val writes = ScriptedMailSpaceRepository(tasks = MailCall(answersLate(gate, made)))
            val vm = open(linked, writes = writes)
            vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))
            vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
            projects.listed = listOf(sharedProject(FAMILY.copy(role = SpaceRole.VIEWER), "p0"))
            changes.emit(Unit)
            runCurrent()

            gate.complete(Unit)
            runCurrent()

            assertEquals("Rodina", vm.space.madeTask?.spaceName)
            vm.close()
        }

    @Test fun `the open form of a task follows a renamed project`() = runTest(dispatcher) {
        val vm = open(linked)
        vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))
        val renamed = ProjectNode("p1", "Sad", null, tenant = Tenant.Space("s1"))
        catalog.tree = RepositoryResult.Content(ProjectTree.of(listOf(renamed)))

        changes.emit(Unit)
        runCurrent()

        assertEquals("Sad", vm.space.taskForm?.project?.projectName)
        vm.close()
    }

    @Test fun `a task repeated after a lost answer carries the same key and another task a new one`() =
        runTest(dispatcher) {
            val lost = mailFailure<MailSpaceOutcome<MailSpaceItemRef>>(FailureKind.UNAVAILABLE)
            val made = spaceDone(MailSpaceItemRef("s1", "k1"))
            val writes = ScriptedMailSpaceRepository(tasks = MailCall(lost, lost, lost, made))
            val vm = open(linked, writes = writes)
            vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))
            fun send(name: String, day: String? = null) {
                vm.space(MailThreadSpaceAction.CreateTask(name, day))
                runCurrent()
            }

            send("Zavolat")
            assertEquals(MailSpaceFailure(FailureKind.UNAVAILABLE), vm.space.taskForm?.failure)
            assertNull(vm.space.madeTask)
            send("Zavolat")
            send("Zavolat", "2026-12-24")
            send("Zavolat", "2026-12-24")
            vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))
            send("Zavolat", "2026-12-24")

            val keys = writes.tasks.asked.map { it.third.submissionKey }
            assertEquals(keys[0], keys[1])
            assertNotEquals(keys[1], keys[2], "another day")
            assertEquals(keys[2], keys[3])
            assertNotEquals(keys[3], keys[4], "the task was made")
            vm.close()
        }

    @Test fun `a refused task names the reason in its form though the link is gone`() = runTest(dispatcher) {
        val refused = MailSpaceFailure(FailureKind.REJECTED, refusal = MailSpaceRefusal.NOT_LINKED)
        val writes = ScriptedMailSpaceRepository(tasks = MailCall(spaceRefused(MailSpaceRefusal.NOT_LINKED)))
        val vm = open(linked, unlinked, writes = writes)
        vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))
        vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
        runCurrent()

        assertNull(vm.link)
        assertNull(vm.space.madeTask)
        assertEquals("Re: Nabídka" to refused, vm.form)
        assertFalse(vm.state.value.actionFailed)
        vm.close()
    }

    @Test fun `a refused task is not sent again once its space does not have the project any more`() =
        runTest(dispatcher) {
            val refused = MailSpaceFailure(FailureKind.REJECTED, refusal = MailSpaceRefusal.NOT_FOUND)
            val writes = ScriptedMailSpaceRepository(tasks = MailCall(spaceRefused(MailSpaceRefusal.NOT_FOUND)))
            val vm = open(linked, writes = writes)
            vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))
            catalog.tree = RepositoryResult.Content(withoutGarden)
            vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
            runCurrent()
            assertEquals(MailSpaceProjectPhase.UNAVAILABLE, vm.link?.phase)

            vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
            runCurrent()

            assertEquals(1, writes.tasks.count)
            assertEquals("Re: Nabídka" to refused, vm.form)
            vm.close()
        }

    @Test fun `a task refused after its form was closed or its space was lost says why`() = runTest(dispatcher) {
        val refused = MailSpaceFailure(FailureKind.REJECTED, refusal = MailSpaceRefusal.NOT_FOUND)
        for (lost in listOf(false, true)) {
            val gate = CompletableDeferred<Unit>()
            val answer = RepositoryResult.Content(MailSpaceOutcome.Refused(MailSpaceRefusal.NOT_FOUND))
            val writes = ScriptedMailSpaceRepository(tasks = MailCall(answersLate(gate, answer)))
            val vm = open(linked, unlinked, writes = writes)
            vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))
            vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
            runCurrent()
            if (lost) lostSpaces.emit("s1") else vm.space(MailThreadSpaceAction.CloseTaskForm)
            gate.complete(Unit)
            runCurrent()

            assertNull(vm.link)
            assertEquals(refused, if (lost) vm.space.taskForm?.failure else vm.space.failure)
            assertEquals(!lost, vm.state.value.actionFailed)
            vm.close()
        }
    }

    @Test fun `the name of a task is trimmed no longer than the server takes and never blank`() = runTest(dispatcher) {
        val long = " " + "a".repeat(600)
        val writes = ScriptedMailSpaceRepository()
        val vm = open(linked.copy(subject = long), writes = writes)
        vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))
        assertEquals("a".repeat(500), vm.space.taskForm?.suggestedName)

        vm.space(MailThreadSpaceAction.CreateTask("  ", null))
        runCurrent()
        assertEquals(0, writes.tasks.count)

        vm.space(MailThreadSpaceAction.CreateTask(long, null))
        runCurrent()
        assertEquals(listOf("a".repeat(500)), writes.tasks.asked.map { it.third.name })
        vm.close()
    }

    @Test fun `a project its space does not have gets no task and no copy`() = runTest(dispatcher) {
        val writes = ScriptedMailSpaceRepository()
        val vm = open(mailDetail(messages, spaceProjects = listOf(MailSpaceProject("s1", "gone"))), writes = writes)

        val gone = MailSpaceProjectRef("s1", "gone")
        vm.space(MailThreadSpaceAction.OpenTaskForm(gone))
        vm.onAction(MailThreadAction.CopyAttachment("e3", "a1", gone))
        runCurrent()

        assertNull(vm.space.taskForm)
        assertEquals(0, writes.copies.count)
        vm.close()
    }

    @Test fun `a person who may edit no shared project gets no task and no copy`() = runTest(dispatcher) {
        projects.listed = listOf(sharedProject(FAMILY.copy(role = SpaceRole.VIEWER), "p0"))
        val writes = ScriptedMailSpaceRepository()
        val vm = open(linked, writes = writes)

        vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))
        vm.onAction(MailThreadAction.CopyAttachment("e3", "a1", GARDEN_REF))
        runCurrent()

        assertEquals(listOf(GARDEN_REF), vm.space.links.map { it.project })
        assertEquals(emptyList(), vm.space.targets)
        assertNull(vm.space.taskForm)
        assertEquals(0, writes.copies.count)
        vm.close()
    }

    @Test fun `a form left open after the last right to edit is lost sends no task`() = runTest(dispatcher) {
        val writes = ScriptedMailSpaceRepository()
        val vm = open(linked, writes = writes)
        vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))
        projects.listed = listOf(sharedProject(FAMILY.copy(role = SpaceRole.VIEWER), "p0"))
        changes.emit(Unit)
        runCurrent()

        vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
        runCurrent()

        assertEquals(0, writes.tasks.count)
        assertEquals(FailureKind.REJECTED, vm.space.taskForm?.failure?.kind)
        vm.close()
    }

    @Test fun `the form of a task leaves when its space does not have the project any more`() = runTest(dispatcher) {
        val vm = open(linked)
        vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))
        catalog.tree = RepositoryResult.Content(withoutGarden)

        changes.emit(Unit)
        runCurrent()

        assertEquals(MailSpaceProjectPhase.UNAVAILABLE, vm.link?.phase)
        assertNull(vm.space.taskForm)
        vm.close()
    }

    @Test fun `a refused copy says why though its row leaves with the link`() = runTest(dispatcher) {
        val writes = ScriptedMailSpaceRepository(copies = MailCall(spaceRefused(MailSpaceRefusal.NOT_LINKED)))
        val vm = open(linked, unlinked, writes = writes)

        vm.onAction(MailThreadAction.CopyAttachment("e3", "a1", GARDEN_REF))
        runCurrent()

        assertNull(vm.link)
        assertEquals(MailAttachmentCopy(), vm.copyOf("a1"))
        assertTrue(vm.state.value.actionFailed)
        assertEquals(MailSpaceRefusal.NOT_LINKED, vm.space.failure?.refusal)
        vm.close()
    }

    @Test fun `an unlinked thread makes no task and copies nothing`() = runTest(dispatcher) {
        val writes = ScriptedMailSpaceRepository()
        val vm = open(unlinked, writes = writes)

        vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))
        vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
        vm.space(MailThreadSpaceAction.Unlink(GARDEN_REF))
        vm.onAction(MailThreadAction.CopyAttachment("e3", "a1", GARDEN_REF))
        runCurrent()

        assertNull(vm.space.taskForm)
        assertEquals(listOf(0, 0, 0), listOf(writes.tasks.count, writes.unlinks.count, writes.copies.count))
        vm.close()
    }

    @Test fun `the save and the copy of an attachment have states of their own`() = runTest(dispatcher) {
        val writes = ScriptedMailSpaceRepository()
        val mail = ScriptedMailRepository(thread = MailCall(mailContent(linked)), saves = MailCall(neverAnswers()))
        val vm = open(writes = writes, mail = mail)

        vm.onAction(MailThreadAction.SaveAttachment("e3", "a1"))
        vm.onAction(MailThreadAction.CopyAttachment("e3", "a1", GARDEN_REF))
        vm.onAction(MailThreadAction.CopyAttachment("e3", "a1", GARDEN_REF))
        assertEquals(MailAttachmentSavePhase.SAVING, vm.copyOf("a1").phase)
        runCurrent()

        assertEquals(listOf(Triple("e3", "a1", GARDEN_LINK)), writes.copies.asked)
        val item = MailSpaceItem(MailSpaceItemKind.FILE, "s1", "f1")
        assertEquals(MailAttachmentCopy(MailAttachmentSavePhase.SAVED, item), vm.copyOf("a1"))
        assertEquals(MailAttachmentSavePhase.SAVING, vm.file("a1").savePhase)
        assertNull(vm.file("a1").fileItemId)
        assertEquals(MailAttachmentCopy(), vm.copyOf("a2"))
        vm.close()
    }

    @Test fun `a failed copy says why leaves the save alone and can be tried again`() = runTest(dispatcher) {
        val tooLarge = MailContentUnavailable.ATTACHMENT_TOO_LARGE
        val cases = listOf(
            spaceUnavailable<MailSpaceItemRef>(tooLarge) to
                MailSpaceFailure(FailureKind.UNAVAILABLE, unavailable = tooLarge),
            spaceRefused<MailSpaceItemRef>(MailSpaceRefusal.PROJECT_UNAVAILABLE) to
                MailSpaceFailure(FailureKind.REJECTED, refusal = MailSpaceRefusal.PROJECT_UNAVAILABLE),
            mailFailure<MailSpaceOutcome<MailSpaceItemRef>>(FailureKind.UNAVAILABLE) to
                MailSpaceFailure(FailureKind.UNAVAILABLE),
            crashes<MailSpaceOutcome<MailSpaceItemRef>>() to MailSpaceFailure(null),
        )
        for ((failing, failure) in cases) {
            val writes = ScriptedMailSpaceRepository(
                copies = MailCall(failing, spaceDone(MailSpaceItemRef("s1", "f1"))),
            )
            val vm = open(linked, writes = writes)
            vm.onAction(MailThreadAction.CopyAttachment("e3", "a1", GARDEN_REF))
            runCurrent()
            assertEquals(MailAttachmentCopy(MailAttachmentSavePhase.FAILED, failure = failure), vm.copyOf("a1"))
            assertEquals(MailAttachmentSavePhase.IDLE, vm.file("a1").savePhase)

            vm.onAction(MailThreadAction.CopyAttachment("e3", "a1", GARDEN_REF))
            runCurrent()
            assertEquals(MailAttachmentSavePhase.SAVED, vm.copyOf("a1").phase)
            vm.close()
        }
    }

    @Test fun `a lost space takes only its own links and what was made there off the open thread`() =
        runTest(dispatcher) {
            val hall = MailSpaceProject("s3", "c1")
            projects.listed = listOf(sharedProject(FAMILY, "p0"), sharedProject(CLUB, "c0"))
            val both = mailDetail(messages, spaceProjects = listOf(GARDEN_LINK, hall))
            val left = mailDetail(messages, spaceProjects = listOf(hall))
            val vm = open(both, both, both, left)
            vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))
            vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
            runCurrent()
            vm.onAction(MailThreadAction.CopyAttachment("e3", "a1", GARDEN_REF))
            runCurrent()
            vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))
            runCurrent()

            projects.listed = listOf(sharedProject(CLUB, "c0"))
            lostSpaces.emit("s1")
            runCurrent()

            assertEquals(listOf(hall.toRef()), vm.space.links.map { it.project })
            assertNull(vm.space.madeTask)
            assertNull(vm.space.taskForm)
            assertEquals(MailAttachmentCopy(), vm.copyOf("a1"))
            assertEquals(MailThreadPhase.CONTENT, vm.state.value.phase)
            vm.close()
        }

    @Test fun `a thread read again because its space was lost does not count as read`() = runTest(dispatcher) {
        val unread = mailDetail(unread = true)
        val mail = mailOf(linked, unread, unread)
        val vm = open(mail = mail)
        val marks = mail.read.count

        lostSpaces.emit("s1")
        runCurrent()

        assertNull(vm.link)
        assertEquals(2, mail.thread.count)
        assertEquals(marks, mail.read.count)
        vm.close()
    }

    @Test fun `a read on its way when the space is lost does not bring the link back`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val stale = RepositoryResult.Content(linked)
        val mail = ScriptedMailRepository(thread = MailCall(answersLate(gate, stale), mailContent(unlinked)))
        val vm = open(mail = mail)

        lostSpaces.emit("s1")
        gate.complete(Unit)
        runCurrent()

        assertEquals(MailThreadPhase.CONTENT, vm.state.value.phase)
        assertNull(vm.link)
        vm.close()
    }

    @Test fun `a list of projects read before one was lost does not offer it again`() = runTest(dispatcher) {
        val vm = open(unlinked)
        val gate = CompletableDeferred<Unit>()
        val before = listOf(sharedProject(FAMILY, "p0"))
        projects.step = {
            withContext(NonCancellable) { gate.await() }
            RepositoryResult.Content(before)
        }
        vm.space(MailThreadSpaceAction.OpenPicker)
        runCurrent()

        projects.step = null
        projects.listed = emptyList()
        lostSpaces.emit("s1")
        gate.complete(Unit)
        runCurrent()

        assertFalse(vm.space.canLink)
        vm.close()
    }

    @Test fun `closing ends a write in flight without a failure`() = runTest(dispatcher) {
        val writes = ScriptedMailSpaceRepository(tasks = MailCall(neverAnswers()))
        val vm = open(linked, writes = writes)
        vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))
        vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
        runCurrent()

        vm.close()
        runCurrent()

        assertEquals(1, writes.tasks.cancellations)
        assertFalse(vm.state.value.actionFailed)
    }
}
