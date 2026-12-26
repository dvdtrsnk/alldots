package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.MailSpaceOutcome
import cz.alldots.app.domain.MailThreadDetail
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent

/** The link to [GARDEN] as the screen names it. */
internal val GARDEN_REF = MailSpaceProjectRef("s1", "p1")

/** An open thread whose mail can be linked to the shared projects the person may edit. */
@OptIn(ExperimentalCoroutinesApi::class)
abstract class MailThreadSpaceFixture : MainDispatcherTest() {
    internal val projects = FakeSharedProjects()
    internal val catalog = FakeSharedCatalog()
    internal val lostSpaces = MutableSharedFlow<String>()
    internal val changes = MutableSharedFlow<Unit>()

    internal val messages = listOf(mailMessage("e3", attachments = listOf(mailAttachment("a1"), mailAttachment("a2"))))
    internal val unlinked = mailDetail(messages)
    internal val linked = mailDetail(messages, spaceProjects = listOf(GARDEN_LINK))

    internal fun TestScope.open(
        vararg threads: MailThreadDetail,
        writes: ScriptedMailSpaceRepository = ScriptedMailSpaceRepository(),
        mail: ScriptedMailRepository = mailOf(*threads),
    ): MailThreadViewModel = MailViewModelFactory(
        mail,
        mail,
        ScriptedMailDraftRepository(),
        ScriptedMailboxRepository(),
        mail,
        mail,
        mailSpaces(projects, writes, catalog),
        changes,
        lostSpaces = lostSpaces,
    ).threadViewModel("t1").also { runCurrent() }

    internal fun mailOf(vararg threads: MailThreadDetail): ScriptedMailRepository {
        val steps: Array<ScriptedStep<MailThreadDetail>> = Array(threads.size) { mailContent(threads[it]) }
        return ScriptedMailRepository(thread = MailCall(*steps))
    }

    internal fun MailThreadViewModel.space(action: MailThreadSpaceAction) = onAction(MailThreadAction.Space(action))

    internal val MailThreadViewModel.space get() = state.value.space

    internal fun MailThreadViewModel.file(id: String) =
        state.value.messages.single().attachments.single { it.attachmentId == id }

    internal fun MailThreadViewModel.copyOf(id: String) = file(id).spaceCopies[GARDEN_REF] ?: MailAttachmentCopy()

    internal val MailThreadViewModel.link get() = space.links.singleOrNull()

    /** What the open form of a task says, apart from the link it is for. */
    internal val MailThreadViewModel.form get() = space.taskForm?.let { it.suggestedName to it.failure }

    /** Links the thread to [project] of the open choice and confirms the question. */
    internal fun TestScope.link(vm: MailThreadViewModel, project: ProjectRef = GARDEN) {
        vm.space(MailThreadSpaceAction.OpenPicker)
        runCurrent()
        vm.space(MailThreadSpaceAction.Link(checkNotNull(project.spaceId), project.id))
        vm.space(MailThreadSpaceAction.ConfirmLink)
        runCurrent()
    }

    internal fun failedRemoval(vararg then: ScriptedStep<MailSpaceOutcome<Unit>>) = ScriptedMailSpaceRepository(
        unlinks = MailCall(mailFailure(FailureKind.UNAVAILABLE), *then),
    )
}
