package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailContentOutcome
import cz.alldots.app.domain.MailContentState
import cz.alldots.app.domain.MailMessage
import cz.alldots.app.domain.MailMessageContent
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

private const val HELD = "<p>Ahoj</p><img alt=\"Logo\" />"
private const val SHOWN = "<p>Ahoj</p><img src=\"https://x.cz/logo.png\" alt=\"Logo\" />"

/** The HTML of the messages, the images of other servers in it, and the drafts of a thread. */
@OptIn(ExperimentalCoroutinesApi::class)
class MailMessageHtmlTest : MainDispatcherTest() {
    private fun viewModel(
        mail: ScriptedMailRepository,
        drafts: ScriptedMailDraftRepository = ScriptedMailDraftRepository(),
        showsHtml: Boolean = true,
    ) = MailViewModelFactory(mail, mail, drafts, ScriptedMailboxRepository(), mail, mail, mailSpaces())
        .threadViewModel("t1", showsHtml)

    private fun repository(
        message: MailMessage,
        vararg contents: ScriptedStep<MailContentOutcome<MailMessageContent>>,
    ) = ScriptedMailRepository(
        thread = MailCall(mailContent(mailDetail(messages = listOf(message)))),
        contents = MailCall(*contents.ifEmpty { arrayOf(mailFetched(MailMessageContent("e1", "Ahoj", SHOWN))) }),
    )

    private val MailThreadViewModel.message get() = state.value.messages.single()

    @Test fun `only a body with markup is HTML and an image without an address is held back`() = runTest(dispatcher) {
        val cases = listOf(
            "" to (null to MailRemoteImages.NONE),
            "Ahoj &lt;petr@x.cz&gt; 1 &lt; 2" to (null to MailRemoteImages.NONE),
            "<p>Ahoj</p>" to ("<p>Ahoj</p>" to MailRemoteImages.NONE),
            "<img src=\"data:image/png;base64,AA\" />" to
                ("<img src=\"data:image/png;base64,AA\" />" to MailRemoteImages.NONE),
            HELD to (HELD to MailRemoteImages.BLOCKED),
        )
        for ((stored, expected) in cases) {
            val vm = viewModel(repository(mailMessage("e1").copy(bodyHtml = stored)))
            runCurrent()
            assertEquals(expected, vm.message.bodyHtml to vm.message.remoteImages, stored)
            vm.close()
        }
    }

    @Test fun `a screen that does not show HTML gets none of it`() = runTest(dispatcher) {
        val messages =
            listOf(mailMessage("e1").copy(bodyHtml = HELD), mailMessage("e1", state = MailContentState.REMOTE))
        for (message in messages) {
            val vm =
                viewModel(repository(message, mailFetched(MailMessageContent("e1", "Ahoj", HELD))), showsHtml = false)
            runCurrent()
            assertEquals(MailBodyPhase.READY, vm.message.bodyPhase)
            assertEquals(null to MailRemoteImages.NONE, vm.message.bodyHtml to vm.message.remoteImages)
            vm.close()
        }
    }

    @Test fun `a body fetched from the provider brings its HTML and none shows before`() = runTest(dispatcher) {
        val remote = mailMessage("e1", state = MailContentState.REMOTE)
        val mail = repository(remote, mailFetched(MailMessageContent("e1", "Ahoj", HELD)))
        val vm = viewModel(mail)
        assertEquals(emptyList(), vm.state.value.messages)
        runCurrent()
        assertEquals(HELD, vm.message.bodyHtml)
        assertEquals(MailRemoteImages.BLOCKED, vm.message.remoteImages)
        assertEquals(emptyList(), mail.withImages)
        vm.close()

        val waiting = viewModel(repository(remote, neverAnswers()))
        runCurrent()
        assertNull(waiting.message.bodyHtml)
        waiting.close()
    }

    @Test fun `the images are asked for once and stay through a reload`() = runTest(dispatcher) {
        val mail = repository(mailMessage("e1").copy(bodyHtml = HELD))
        val vm = viewModel(mail)
        runCurrent()
        vm.onAction(MailThreadAction.LoadBody("e1", remoteImages = true))
        assertEquals(MailRemoteImages.LOADING, vm.message.remoteImages)
        assertEquals(HELD, vm.message.bodyHtml)
        vm.onAction(MailThreadAction.LoadBody("e1", remoteImages = true))
        runCurrent()
        vm.onAction(MailThreadAction.LoadBody("e1", remoteImages = true))
        vm.onAction(MailThreadAction.Refresh)
        runCurrent()
        assertEquals(listOf("e1"), mail.withImages)
        assertEquals(SHOWN, vm.message.bodyHtml)
        assertEquals(MailRemoteImages.SHOWN, vm.message.remoteImages)
        vm.close()
    }

    @Test fun `images that could not be read can be asked for again`() = runTest(dispatcher) {
        val mail = repository(
            mailMessage("e1").copy(bodyHtml = HELD),
            mailFailure(FailureKind.UNAVAILABLE),
            mailFetched(MailMessageContent("e1", "Ahoj", SHOWN)),
        )
        val vm = viewModel(mail)
        runCurrent()
        vm.onAction(MailThreadAction.LoadBody("e1", remoteImages = true))
        runCurrent()
        assertEquals(HELD to MailRemoteImages.FAILED, vm.message.bodyHtml to vm.message.remoteImages)
        vm.onAction(MailThreadAction.LoadBody("e1", remoteImages = true))
        runCurrent()
        assertEquals(MailRemoteImages.SHOWN, vm.message.remoteImages)
        vm.close()
    }

    @Test fun `the drafts of the thread are listed without the one Semp prepared`() = runTest(dispatcher) {
        val mine = mailMessage("d1", own = true, purpose = "drafts")
        val last = mailMessage("d2", own = true, purpose = "drafts")
        val messages = listOf(mailMessage("e1"), mine, last)
        val cases = listOf(true to listOf("d1"), false to listOf("d1", "d2"))
        for ((agent, expected) in cases) {
            val vm = viewModel(
                ScriptedMailRepository(thread = MailCall(mailContent(mailDetail(messages = messages)))),
                ScriptedMailDraftRepository(read = MailCall(mailContent(mailDraft(agent = agent).copy(id = "d2")))),
            )
            runCurrent()
            assertEquals(expected, vm.state.value.otherDrafts.map { it.id }, "agent $agent")
            assertEquals("Ahoj d1", vm.state.value.otherDrafts.first().preview)
            vm.close()
        }
    }

    @Test fun `a reload shows what is new and leaves the thread unread`() = runTest(dispatcher) {
        val mail = ScriptedMailRepository(
            thread = MailCall(
                mailContent(mailDetail(listOf(mailMessage("e1")))),
                mailContent(mailDetail(listOf(mailMessage("e1"), mailMessage("e2")), unread = true)),
            ),
        )
        val vm = viewModel(mail)
        runCurrent()
        vm.onAction(MailThreadAction.Reload)
        runCurrent()
        assertEquals(2, vm.state.value.messages.size)
        assertEquals(0, mail.read.count)
        vm.onAction(MailThreadAction.Refresh)
        runCurrent()
        assertEquals(listOf("t1" to true), mail.read.asked)
        vm.close()
    }

    @Test fun `marking unread writes it and closes the screen and a refusal keeps it open`() = runTest(dispatcher) {
        val mail = ScriptedMailRepository(read = MailCall(mailDone(true)))
        val vm = viewModel(mail)
        val effects = collectEffects(vm)
        runCurrent()
        vm.onAction(MailThreadAction.MarkUnread)
        vm.onAction(MailThreadAction.MarkUnread)
        runCurrent()
        assertEquals(listOf("t1" to false), mail.read.asked)
        assertEquals(listOf<MailThreadEffect>(MailThreadEffect.Close), effects)
        vm.close()

        val refused = viewModel(ScriptedMailRepository(read = MailCall(mailFailure(FailureKind.UNAVAILABLE))))
        val none = collectEffects(refused)
        runCurrent()
        refused.onAction(MailThreadAction.MarkUnread)
        runCurrent()
        assertEquals(true, refused.state.value.actionFailed)
        assertEquals(false, refused.state.value.acting)
        assertEquals(emptyList(), none)
        refused.close()
    }
}
