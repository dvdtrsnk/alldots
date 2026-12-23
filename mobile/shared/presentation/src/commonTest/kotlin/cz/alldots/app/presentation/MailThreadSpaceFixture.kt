package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailSpaceOutcome
import cz.alldots.app.domain.MailThreadDetail
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent

/** An open thread whose mail can be linked to the projects of the spaces the person owns. */
@OptIn(ExperimentalCoroutinesApi::class)
abstract class MailThreadSpaceFixture : MainDispatcherTest() {
    internal val spaces = FakeSpaces()
    internal val catalogs = FakeSpaceCatalogs()
    internal val lostSpaces = MutableSharedFlow<String>()
    internal val changes = MutableSharedFlow<Unit>()

    internal val messages = listOf(mailMessage("e3", attachments = listOf(mailAttachment("a1"), mailAttachment("a2"))))
    internal val unlinked = mailDetail(messages)
    internal val linked = mailDetail(messages, spaceProject = GARDEN_LINK)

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
        mailSpaces(spaces, writes, catalogs),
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

    internal fun failedRemoval(vararg then: ScriptedStep<MailSpaceOutcome<Unit>>) = ScriptedMailSpaceRepository(
        unlinks = MailCall(mailFailure(FailureKind.UNAVAILABLE), *then),
    )
}
