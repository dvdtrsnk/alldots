package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailContentUnavailable
import cz.alldots.app.core.MailRefusal
import cz.alldots.app.core.MailSpaceRefusal
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.MailSpaceItemRef
import cz.alldots.app.domain.MailSpaceOutcome
import cz.alldots.app.domain.MailSpaceProject
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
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

private val GARDEN_REF = MailSpaceProjectRef("s1", "p1")

/** The link of a thread to a project of a space, and the task and the copies made through it. */
@OptIn(ExperimentalCoroutinesApi::class)
class MailThreadSpaceTest : MailThreadSpaceFixture() {
    @Test fun `the choice offers the spaces the person owns and the open projects of the chosen one`() =
        runTest(dispatcher) {
            spaces.spaces = listOf(FAMILY, TEAM, CLUB, FAMILY.copy(id = "s4", role = SpaceRole.EDITOR))
            val vm = open(unlinked)
            assertEquals(listOf(ShareSpace("s3", "Klub"), ShareSpace("s1", "Rodina")), vm.space.spaces)

            vm.space(MailThreadSpaceAction.OpenPicker)
            runCurrent()
            assertEquals(MailSpacePicker(), vm.space.picker)
            vm.space(MailThreadSpaceAction.ChooseSpace("s2"))
            runCurrent()
            assertEquals(MailSpacePicker(), vm.space.picker, "a space the person does not own")
            vm.space(MailThreadSpaceAction.ChooseSpace("s1"))
            assertEquals(ChoicesPhase.LOADING, vm.space.picker?.projectsPhase)
            runCurrent()

            assertEquals(MailSpacePicker("s1", listOf(GARDEN), ChoicesPhase.READY), vm.space.picker)
            assertEquals(listOf("projects:s1"), catalogs.asked)
            vm.close()
        }

    @Test fun `a person who owns no space is offered nothing`() = runTest(dispatcher) {
        spaces.spaces = listOf(TEAM, FAMILY.copy(role = SpaceRole.EDITOR))
        val vm = open(unlinked)

        vm.space(MailThreadSpaceAction.OpenPicker)
        runCurrent()

        assertEquals(MailThreadSpaceState(), vm.space)
        vm.close()
    }

    @Test fun `the choice starts at the linked space or at the only one`() = runTest(dispatcher) {
        val only = open(unlinked)
        only.space(MailThreadSpaceAction.OpenPicker)
        assertEquals("s1", only.space.picker?.spaceId)
        only.close()

        spaces.spaces = listOf(FAMILY, CLUB)
        val changing = open(linked)
        changing.space(MailThreadSpaceAction.OpenPicker)
        assertEquals("s1", changing.space.picker?.spaceId)
        changing.close()
    }

    @Test fun `projects that cannot be read are an error of the choice that choosing the space again repeats`() =
        runTest(dispatcher) {
            catalogs.open = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            val vm = open(unlinked)
            vm.space(MailThreadSpaceAction.OpenPicker)
            runCurrent()
            assertEquals(ChoicesPhase.ERROR, vm.space.picker?.projectsPhase)

            catalogs.open = RepositoryResult.Content(listOf(GARDEN))
            vm.space(MailThreadSpaceAction.ChooseSpace("s1"))
            runCurrent()

            assertEquals(ChoicesPhase.READY, vm.space.picker?.projectsPhase)
            vm.close()
        }

    @Test fun `a link is sent once shows its names and reads the thread again`() = runTest(dispatcher) {
        val writes = ScriptedMailSpaceRepository()
        val mail = mailOf(unlinked, linked)
        val vm = open(writes = writes, mail = mail)
        assertNull(vm.space.link)
        vm.space(MailThreadSpaceAction.OpenPicker)
        runCurrent()

        vm.space(MailThreadSpaceAction.Link("unknown"))
        vm.space(MailThreadSpaceAction.Link("p1"))
        vm.space(MailThreadSpaceAction.Link("p1"))
        assertTrue(vm.space.writingLink)
        runCurrent()

        assertEquals(listOf("t1" to GARDEN_LINK), writes.links.asked)
        val expected = MailSpaceProjectView(GARDEN_REF, MailSpaceProjectPhase.READY, "Zahrada", "Rodina")
        assertEquals(MailThreadSpaceState(vm.space.spaces, expected), vm.space)
        assertEquals(2, mail.thread.count)
        vm.close()
    }

    @Test fun `a linked thread is linked to another project and unlinked`() = runTest(dispatcher) {
        spaces.spaces = listOf(FAMILY, CLUB)
        val writes = ScriptedMailSpaceRepository()
        val moved = MailSpaceProject("s3", "p1")
        val vm = open(linked, mailDetail(messages, spaceProject = moved), unlinked, writes = writes)

        vm.space(MailThreadSpaceAction.OpenPicker)
        vm.space(MailThreadSpaceAction.ChooseSpace("s3"))
        runCurrent()
        vm.space(MailThreadSpaceAction.Link("p1"))
        runCurrent()
        assertEquals(listOf("t1" to moved), writes.links.asked)
        assertEquals("Klub", vm.space.link?.spaceName)

        vm.space(MailThreadSpaceAction.Unlink)
        vm.space(MailThreadSpaceAction.Unlink)
        runCurrent()
        assertEquals(listOf("t1"), writes.unlinks.asked)
        assertNull(vm.space.link)
        assertFalse(vm.space.writingLink)
        vm.close()
    }

    @Test fun `a link that did not go through says why in the open choice and in the thread once it is closed`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val failure = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            val writes = ScriptedMailSpaceRepository(links = MailCall({ failure }, answersLate(gate, failure)))
            val mail = mailOf(unlinked)
            val vm = open(writes = writes, mail = mail)
            vm.space(MailThreadSpaceAction.OpenPicker)
            runCurrent()

            vm.space(MailThreadSpaceAction.Link("p1"))
            runCurrent()
            assertEquals(MailSpaceFailure(FailureKind.UNAVAILABLE), vm.space.picker?.failure)
            assertFalse(vm.state.value.actionFailed)
            assertEquals(2, mail.thread.count, "the server may have written the link all the same")

            vm.space(MailThreadSpaceAction.Link("p1"))
            assertNull(vm.space.picker?.failure)
            vm.space(MailThreadSpaceAction.ClosePicker)
            gate.complete(Unit)
            runCurrent()
            assertNull(vm.space.picker)
            assertTrue(vm.state.value.actionFailed)
            assertEquals(MailSpaceFailure(FailureKind.UNAVAILABLE), vm.space.failure)
            assertNull(vm.space.link)

            vm.onAction(MailThreadAction.DismissFailure)
            assertNull(vm.space.failure)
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
            vm.space(MailThreadSpaceAction.Unlink)
            runCurrent()

            assertEquals(GARDEN_REF, vm.space.link?.project)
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
            vm.space(MailThreadSpaceAction.Unlink)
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

    @Test fun `a refused link names the reason and reads the spaces and the thread again`() = runTest(dispatcher) {
        val writes = ScriptedMailSpaceRepository(links = MailCall(spaceRefused(MailSpaceRefusal.NOT_OWNER)))
        val mail = mailOf(unlinked)
        val vm = open(writes = writes, mail = mail)
        vm.space(MailThreadSpaceAction.OpenPicker)
        runCurrent()
        spaces.spaces = listOf(FAMILY.copy(role = SpaceRole.EDITOR))

        vm.space(MailThreadSpaceAction.Link("p1"))
        runCurrent()

        assertEquals(MailSpaceRefusal.NOT_OWNER, vm.space.picker?.failure?.refusal)
        assertEquals(emptyList(), vm.space.spaces)
        assertEquals(2, mail.thread.count)
        vm.close()
    }

    @Test fun `the names of a link come from the project list of the space`() = runTest(dispatcher) {
        val unreadable = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val cases = listOf(
            Triple("p1", catalogs.tree, MailSpaceProjectPhase.READY to "Zahrada"),
            Triple("p2", catalogs.tree, MailSpaceProjectPhase.READY to "Hotovo"),
            Triple("gone", catalogs.tree, MailSpaceProjectPhase.UNAVAILABLE to null),
            Triple("p1", unreadable, MailSpaceProjectPhase.ERROR to null),
        )
        for ((projectId, tree, shown) in cases) {
            catalogs.tree = tree
            catalogs.asked.clear()
            val vm = open(mailDetail(messages, spaceProject = MailSpaceProject("s1", projectId)))

            val link = vm.space.link
            assertEquals(shown, link?.phase to link?.projectName, projectId)
            assertEquals("Rodina", link?.spaceName, projectId)
            assertEquals(listOf("tree:s1"), catalogs.asked, projectId)
            vm.close()
        }
    }

    @Test fun `an unavailable project can still be unlinked`() = runTest(dispatcher) {
        val writes = ScriptedMailSpaceRepository()
        val gone = mailDetail(messages, spaceProject = MailSpaceProject("s1", "gone"))
        val vm = open(gone, unlinked, writes = writes)
        assertEquals(MailSpaceProjectPhase.UNAVAILABLE, vm.space.link?.phase)

        vm.space(MailThreadSpaceAction.Unlink)
        runCurrent()

        assertEquals(1, writes.unlinks.count)
        assertNull(vm.space.link)
        vm.close()
    }

    @Test fun `spaces that cannot be read again stay offered`() = runTest(dispatcher) {
        val vm = open(unlinked)
        spaces.spacesStep = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }

        vm.onAction(MailThreadAction.Refresh)
        runCurrent()

        assertEquals(listOf(ShareSpace("s1", "Rodina")), vm.space.spaces)
        vm.close()
    }

    @Test fun `what the device learns of the spaces reaches the open thread`() = runTest(dispatcher) {
        val current = catalogs.tree
        catalogs.tree = RepositoryResult.Content(ProjectTree.of(emptyList()))
        catalogs.open = RepositoryResult.Content(emptyList())
        val vm = open(linked)
        vm.space(MailThreadSpaceAction.OpenPicker)
        runCurrent()
        assertEquals(MailSpaceProjectPhase.UNAVAILABLE, vm.space.link?.phase)

        catalogs.tree = current
        catalogs.open = RepositoryResult.Content(listOf(GARDEN))
        spaces.spaces = listOf(FAMILY, CLUB)
        changes.emit(Unit)
        runCurrent()

        assertEquals(MailSpaceProjectPhase.READY to "Zahrada", vm.space.link?.phase to vm.space.link?.projectName)
        assertEquals(MailSpacePicker("s1", listOf(GARDEN), ChoicesPhase.READY), vm.space.picker)
        assertEquals(listOf("s3", "s1"), vm.space.spaces.map { it.id })
        vm.close()
    }

    @Test fun `the link leaves when the person stops owning its space`() = runTest(dispatcher) {
        val mail = mailOf(linked, unlinked)
        val vm = open(mail = mail)
        changes.emit(Unit)
        runCurrent()
        assertEquals(1, mail.thread.count, "the person still owns it")

        spaces.spaces = listOf(FAMILY.copy(role = SpaceRole.EDITOR))
        changes.emit(Unit)
        runCurrent()

        assertEquals(MailThreadSpaceState(), vm.space)
        assertEquals(2, mail.thread.count)
        vm.close()
    }

    @Test fun `projects of a space chosen before do not replace those of the one chosen last`() = runTest(dispatcher) {
        spaces.spaces = listOf(FAMILY, CLUB)
        val gate = CompletableDeferred<Unit>()
        catalogs.openStep = { spaceId ->
            if (spaceId == "s1") withContext(NonCancellable) { gate.await() }
            RepositoryResult.Content(listOf(GARDEN.copy(id = "of:$spaceId")))
        }
        val vm = open(unlinked)
        vm.space(MailThreadSpaceAction.OpenPicker)
        vm.space(MailThreadSpaceAction.ChooseSpace("s1"))
        runCurrent()
        vm.space(MailThreadSpaceAction.ChooseSpace("s3"))
        runCurrent()
        gate.complete(Unit)
        runCurrent()

        assertEquals("s3", vm.space.picker?.spaceId)
        assertEquals(listOf("of:s3"), vm.space.picker?.projects?.map { it.id })
        vm.close()
    }

    @Test fun `what was read of a link stays when the project list cannot be read again`() = runTest(dispatcher) {
        val cases = listOf(
            GARDEN_LINK to (MailSpaceProjectPhase.READY to "Zahrada"),
            MailSpaceProject("s1", "gone") to (MailSpaceProjectPhase.UNAVAILABLE to null),
        )
        val tree = catalogs.tree
        for ((link, shown) in cases) {
            catalogs.tree = tree
            val vm = open(mailDetail(messages, spaceProject = link))
            assertEquals(shown.first, vm.space.link?.phase)
            catalogs.tree = RepositoryResult.Failure(FailureKind.UNAVAILABLE)

            vm.onAction(MailThreadAction.Refresh)
            runCurrent()

            assertEquals(shown, vm.space.link?.phase to vm.space.link?.projectName)
            vm.close()
        }
    }

    @Test fun `a task starts with the subject is sent once and is offered to be opened in the space`() =
        runTest(dispatcher) {
            val writes = ScriptedMailSpaceRepository()
            val vm = open(linked, writes = writes)
            val effects = collectEffects(vm)
            vm.space(MailThreadSpaceAction.OpenTaskForm)
            assertEquals(MailSpaceTaskForm("Re: Nabídka"), vm.space.taskForm)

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

    @Test fun `a task repeated after a lost answer carries the same key and another task a new one`() =
        runTest(dispatcher) {
            val lost = mailFailure<MailSpaceOutcome<MailSpaceItemRef>>(FailureKind.UNAVAILABLE)
            val made = spaceDone(MailSpaceItemRef("s1", "k1"))
            val writes = ScriptedMailSpaceRepository(tasks = MailCall(lost, lost, lost, made))
            val vm = open(linked, writes = writes)
            vm.space(MailThreadSpaceAction.OpenTaskForm)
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
        vm.space(MailThreadSpaceAction.OpenTaskForm)
        vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
        runCurrent()

        assertNull(vm.space.link)
        assertNull(vm.space.madeTask)
        assertEquals(MailSpaceTaskForm("Re: Nabídka", refused), vm.space.taskForm)
        assertFalse(vm.state.value.actionFailed)
        vm.close()
    }

    @Test fun `a refused task is not sent again once its space does not have the project any more`() =
        runTest(dispatcher) {
            val refused = MailSpaceFailure(FailureKind.REJECTED, refusal = MailSpaceRefusal.NOT_FOUND)
            val writes = ScriptedMailSpaceRepository(tasks = MailCall(spaceRefused(MailSpaceRefusal.NOT_FOUND)))
            val vm = open(linked, writes = writes)
            vm.space(MailThreadSpaceAction.OpenTaskForm)
            catalogs.tree = RepositoryResult.Content(ProjectTree.of(emptyList()))
            vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
            runCurrent()
            assertEquals(MailSpaceProjectPhase.UNAVAILABLE, vm.space.link?.phase)

            vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
            runCurrent()

            assertEquals(1, writes.tasks.count)
            assertEquals(MailSpaceTaskForm("Re: Nabídka", refused), vm.space.taskForm)
            vm.close()
        }

    @Test fun `a task refused after its form was closed or its space was lost says why`() = runTest(dispatcher) {
        val refused = MailSpaceFailure(FailureKind.REJECTED, refusal = MailSpaceRefusal.NOT_FOUND)
        for (lost in listOf(false, true)) {
            val gate = CompletableDeferred<Unit>()
            val answer = RepositoryResult.Content(MailSpaceOutcome.Refused(MailSpaceRefusal.NOT_FOUND))
            val writes = ScriptedMailSpaceRepository(tasks = MailCall(answersLate(gate, answer)))
            val vm = open(linked, unlinked, writes = writes)
            vm.space(MailThreadSpaceAction.OpenTaskForm)
            vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
            runCurrent()
            if (lost) lostSpaces.emit("s1") else vm.space(MailThreadSpaceAction.CloseTaskForm)
            gate.complete(Unit)
            runCurrent()

            assertNull(vm.space.link)
            assertEquals(refused, if (lost) vm.space.taskForm?.failure else vm.space.failure)
            assertEquals(!lost, vm.state.value.actionFailed)
            vm.close()
        }
    }

    @Test fun `the name of a task is trimmed no longer than the server takes and never blank`() = runTest(dispatcher) {
        val long = " " + "a".repeat(600)
        val writes = ScriptedMailSpaceRepository()
        val vm = open(linked.copy(subject = long), writes = writes)
        vm.space(MailThreadSpaceAction.OpenTaskForm)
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
        val vm = open(mailDetail(messages, spaceProject = MailSpaceProject("s1", "gone")), writes = writes)

        vm.space(MailThreadSpaceAction.OpenTaskForm)
        vm.onAction(MailThreadAction.CopyAttachment("e3", "a1"))
        runCurrent()

        assertNull(vm.space.taskForm)
        assertEquals(0, writes.copies.count)
        vm.close()
    }

    @Test fun `the form of a task leaves when its space does not have the project any more`() = runTest(dispatcher) {
        val vm = open(linked)
        vm.space(MailThreadSpaceAction.OpenTaskForm)
        catalogs.tree = RepositoryResult.Content(ProjectTree.of(emptyList()))

        changes.emit(Unit)
        runCurrent()

        assertEquals(MailSpaceProjectPhase.UNAVAILABLE, vm.space.link?.phase)
        assertNull(vm.space.taskForm)
        vm.close()
    }

    @Test fun `a refused copy says why though its row leaves with the link`() = runTest(dispatcher) {
        val writes = ScriptedMailSpaceRepository(copies = MailCall(spaceRefused(MailSpaceRefusal.NOT_LINKED)))
        val vm = open(linked, unlinked, writes = writes)

        vm.onAction(MailThreadAction.CopyAttachment("e3", "a1"))
        runCurrent()

        assertNull(vm.space.link)
        assertEquals(MailAttachmentCopy(), vm.file("a1").spaceCopy)
        assertTrue(vm.state.value.actionFailed)
        assertEquals(MailSpaceRefusal.NOT_LINKED, vm.space.failure?.refusal)
        vm.close()
    }

    @Test fun `an unlinked thread makes no task and copies nothing`() = runTest(dispatcher) {
        val writes = ScriptedMailSpaceRepository()
        val vm = open(unlinked, writes = writes)

        vm.space(MailThreadSpaceAction.OpenTaskForm)
        vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
        vm.space(MailThreadSpaceAction.Unlink)
        vm.onAction(MailThreadAction.CopyAttachment("e3", "a1"))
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
        vm.onAction(MailThreadAction.CopyAttachment("e3", "a1"))
        vm.onAction(MailThreadAction.CopyAttachment("e3", "a1"))
        assertEquals(MailAttachmentSavePhase.SAVING, vm.file("a1").spaceCopy.phase)
        runCurrent()

        assertEquals(listOf(Triple("e3", "a1", GARDEN_LINK)), writes.copies.asked)
        val item = MailSpaceItem(MailSpaceItemKind.FILE, "s1", "f1")
        assertEquals(MailAttachmentCopy(MailAttachmentSavePhase.SAVED, item), vm.file("a1").spaceCopy)
        assertEquals(MailAttachmentSavePhase.SAVING, vm.file("a1").savePhase)
        assertNull(vm.file("a1").fileItemId)
        assertEquals(MailAttachmentCopy(), vm.file("a2").spaceCopy)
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
            vm.onAction(MailThreadAction.CopyAttachment("e3", "a1"))
            runCurrent()
            assertEquals(MailAttachmentCopy(MailAttachmentSavePhase.FAILED, failure = failure), vm.file("a1").spaceCopy)
            assertEquals(MailAttachmentSavePhase.IDLE, vm.file("a1").savePhase)

            vm.onAction(MailThreadAction.CopyAttachment("e3", "a1"))
            runCurrent()
            assertEquals(MailAttachmentSavePhase.SAVED, vm.file("a1").spaceCopy.phase)
            vm.close()
        }
    }

    @Test fun `a thread linked to another project is copied from again`() = runTest(dispatcher) {
        spaces.spaces = listOf(FAMILY, CLUB)
        val club = mailDetail(messages, spaceProject = MailSpaceProject("s3", "p1"))
        val vm = open(linked, linked, club)
        vm.onAction(MailThreadAction.CopyAttachment("e3", "a1"))
        runCurrent()
        assertEquals(MailAttachmentSavePhase.SAVED, vm.file("a1").spaceCopy.phase)

        vm.space(MailThreadSpaceAction.OpenPicker)
        vm.space(MailThreadSpaceAction.ChooseSpace("s3"))
        runCurrent()
        vm.space(MailThreadSpaceAction.Link("p1"))
        runCurrent()

        assertEquals(MailAttachmentCopy(), vm.file("a1").spaceCopy)
        vm.close()
    }

    @Test fun `a lost space takes the link and what was made there off the open thread`() = runTest(dispatcher) {
        spaces.spaces = listOf(FAMILY, CLUB)
        val vm = open(linked, linked, linked, unlinked)
        vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
        runCurrent()
        vm.onAction(MailThreadAction.CopyAttachment("e3", "a1"))
        runCurrent()
        vm.space(MailThreadSpaceAction.OpenPicker)
        vm.space(MailThreadSpaceAction.OpenTaskForm)
        runCurrent()

        lostSpaces.emit("s3")
        runCurrent()
        assertEquals(GARDEN_REF, vm.space.link?.project, "another space")

        spaces.spaces = listOf(CLUB)
        lostSpaces.emit("s1")
        runCurrent()

        assertEquals(MailThreadSpaceState(listOf(ShareSpace("s3", "Klub")), picker = MailSpacePicker()), vm.space)
        assertEquals(MailAttachmentCopy(), vm.file("a1").spaceCopy)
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

        assertNull(vm.space.link)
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
        assertNull(vm.space.link)
        vm.close()
    }

    @Test fun `a list of spaces read before one was lost does not offer it again`() = runTest(dispatcher) {
        spaces.spaces = listOf(FAMILY, CLUB)
        val vm = open(unlinked)
        val gate = CompletableDeferred<Unit>()
        val before = listOf(CLUB, FAMILY)
        spaces.spacesStep = {
            withContext(NonCancellable) { gate.await() }
            RepositoryResult.Content(before)
        }
        vm.space(MailThreadSpaceAction.OpenPicker)
        runCurrent()

        spaces.spacesStep = null
        spaces.spaces = listOf(CLUB)
        lostSpaces.emit("s1")
        gate.complete(Unit)
        runCurrent()

        assertEquals(listOf("s3"), vm.space.spaces.map { it.id })
        vm.close()
    }

    @Test fun `closing ends a write in flight without a failure`() = runTest(dispatcher) {
        val writes = ScriptedMailSpaceRepository(tasks = MailCall(neverAnswers()))
        val vm = open(linked, writes = writes)
        vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
        runCurrent()

        vm.close()
        runCurrent()

        assertEquals(1, writes.tasks.cancellations)
        assertFalse(vm.state.value.actionFailed)
    }
}
