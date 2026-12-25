package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailSpaceRefusal
import cz.alldots.app.domain.MailSpaceItemRef
import cz.alldots.app.domain.MailSpaceProject
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Where the thread was linked from another device while it stayed open here. */
private val MOVED = MailSpaceProject("s3", "c1")

/** A task and a copy asked for through a link the server does not have any more. */
@OptIn(ExperimentalCoroutinesApi::class)
class MailThreadLinkChangedTest : MailThreadSpaceFixture() {
    @Test fun `a task whose link was changed elsewhere says so and goes to the new link only when it is sent again`() =
        runTest(dispatcher) {
            projects.listed = listOf(sharedProject(FAMILY, "p0"), sharedProject(CLUB, "c0"))
            val refused = MailSpaceFailure(FailureKind.REJECTED, refusal = MailSpaceRefusal.LINK_CHANGED)
            val writes = ScriptedMailSpaceRepository(
                tasks = MailCall(
                    spaceRefused(MailSpaceRefusal.LINK_CHANGED),
                    spaceDone(MailSpaceItemRef("s3", "k1")),
                ),
            )
            val mail = mailOf(linked, mailDetail(messages, spaceProjects = listOf(MOVED)))
            val vm = open(writes = writes, mail = mail)
            vm.space(MailThreadSpaceAction.OpenTaskForm(GARDEN_REF))

            vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
            runCurrent()

            assertEquals(listOf(GARDEN_LINK), writes.tasks.asked.map { it.second })
            assertEquals(2, mail.thread.count)
            assertEquals(MOVED.toRef() to "Klub", vm.link?.project to vm.link?.spaceName)
            assertEquals("Re: Nabídka" to refused, vm.form)
            vm.space(MailThreadSpaceAction.OpenTaskForm(MOVED.toRef()))
            assertNull(vm.space.madeTask)

            vm.space(MailThreadSpaceAction.CreateTask("Zavolat", null))
            runCurrent()

            assertEquals(listOf(GARDEN_LINK, MOVED), writes.tasks.asked.map { it.second })
            assertNotEquals(writes.tasks.asked[0].third.submissionKey, writes.tasks.asked[1].third.submissionKey)
            assertEquals("Klub", vm.space.madeTask?.spaceName)
            vm.close()
        }

    @Test fun `a copy whose link was changed elsewhere says so and leaves the attachment for the new link`() =
        runTest(dispatcher) {
            projects.listed = listOf(sharedProject(FAMILY, "p0"), sharedProject(CLUB, "c0"))
            val writes = ScriptedMailSpaceRepository(copies = MailCall(spaceRefused(MailSpaceRefusal.LINK_CHANGED)))
            val mail = mailOf(linked, mailDetail(messages, spaceProjects = listOf(MOVED)))
            val vm = open(writes = writes, mail = mail)

            vm.onAction(MailThreadAction.CopyAttachment("e3", "a1", GARDEN_REF))
            runCurrent()

            assertEquals(listOf(Triple("e3", "a1", GARDEN_LINK)), writes.copies.asked)
            assertEquals(2, mail.thread.count)
            assertEquals(MOVED.toRef(), vm.link?.project)
            assertEquals(MailAttachmentCopy(), vm.copyOf("a1"))
            assertTrue(vm.state.value.actionFailed)
            assertEquals(MailSpaceRefusal.LINK_CHANGED, vm.space.failure?.refusal)
            vm.close()
        }
}
