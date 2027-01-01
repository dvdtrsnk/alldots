package cz.alldots.app.presentation

import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempMessage
import cz.alldots.app.domain.SempRefInput
import cz.alldots.app.domain.SempStatusSummary
import cz.alldots.app.domain.SempThreadsPage
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val T1 = "2026-10-21T13:24:00.000000Z"

/** A chat that is still open when the sign-in it was opened in ends. */
@OptIn(ExperimentalCoroutinesApi::class)
class SempSessionTest : MainDispatcherTest() {
    private val session = sempSession()

    private fun chatWith(vararg messages: SempMessage) =
        FakeSempRepository(messageAnswers = mutableListOf(sempConversationPage(*messages)))

    private fun newChat(chats: FakeSempRepository, session: SempSession = this.session) =
        sempFactory(chats, session = session).threadViewModel(SempThreadStart.NEW, null, null, null, null)

    private val invoice = SempTarget(SempTargetKind.TASK, "Send invoice", null, "i1", "d1", null, null)

    @Test fun `an open chat shows no staged object and no closed notice once the session ended`() =
        runTest(dispatcher) {
            val ended = MutableSharedFlow<Unit>()
            val window = sempSession(ended)
            val banner = SempStatusSummary(1, "p1", "Semp is out of money", "")
            val chats = chatWith(sempUser("m1", "Hi", T1)).apply {
                threadsAnswer = RepositoryResult.Content(SempThreadsPage(listOf(sempThreadRow("t1")), null))
            }
            val factory = sempFactory(
                chats,
                status = FakeSempStatusRepository(summaryAnswer = RepositoryResult.Content(banner)),
                session = window,
            )
            fun chat() = factory.threadViewModel(SempThreadStart.LATEST, null, null, null, null)
            val former = chat()
            runCurrent()
            assertEquals("p1", former.state.value.notice?.id)
            window.opened().stage(invoice)
            former.onAction(SempThreadAction.Dismiss.Notice)
            runCurrent()
            assertEquals(listOf("Send invoice"), former.state.value.attachments.map { it.title })
            assertNull(former.state.value.notice)

            for (next in listOf(null, "me-again")) {
                TestDevice.signedIn = next
                ended.emit(Unit)
                runCurrent()
                assertEquals(emptyList(), former.state.value.attachments, "$next")
                assertEquals("p1", former.state.value.notice?.id, "$next")
            }
            val own = chat()
            runCurrent()
            assertEquals(emptyList(), own.state.value.attachments)
            assertEquals("p1", own.state.value.notice?.id)
            listOf(former, own).forEach { it.close() }
        }

    @Test fun `a chat that was not told of the end sends no reference staged before it`() = runTest(dispatcher) {
        val chats = chatWith(sempUser("m1", "Hi", T1))
        chats.sendAnswers += sempReceipt()
        val vm = newChat(chats)
        runCurrent()
        session.opened().stage(invoice)
        runCurrent()
        assertTrue(vm.state.value.hasSendables)

        TestDevice.signedIn = "other"
        vm.onAction(SempThreadAction.Send(""))
        vm.onAction(SempThreadAction.Send("Move it"))
        runCurrent()

        assertEquals(listOf("Move it" to emptyList<SempRefInput>()), chats.sent.map { it.text to it.context })
        assertEquals(emptyList(), vm.state.value.attachments)
        vm.close()
    }

    @Test fun `a message with a staged reference that met the end of the session is not sent for the next person`() =
        runTest(dispatcher) {
            val chats = chatWith(sempUser("m1", "Hi", T1))
            chats.sendAnswers += sempReceipt()
            var ends = false
            // The session ends between the press and the request.
            val signedIn = { TestDevice.signedIn.also { if (ends) TestDevice.signedIn = null } }
            val window = SempSession(signedIn, emptyFlow<Unit>())
            val vm = newChat(chats, window)
            runCurrent()
            window.opened().stage(invoice)
            runCurrent()
            ends = true
            vm.onAction(SempThreadAction.Send("Move it"))
            runCurrent()
            val failed = vm.state.value.entries.single()
            assertEquals(SempDelivery.FAILED, failed.delivery)
            assertEquals(listOf("Send invoice"), failed.chips.map { it.label })

            ends = false
            TestDevice.signedIn = "other"
            vm.onAction(SempThreadAction.ResolveUnsent(failed.id, retry = true))
            runCurrent()

            assertEquals(emptyList(), chats.sent)
            vm.close()
        }

    @Test fun `a message of the former person that arrives late leaves what the next one staged`() =
        runTest(dispatcher) {
            val chats = chatWith(sempUser("m1", "Hi", T1))
            chats.sendAnswers += sempReceipt()
            chats.sendGate = CompletableDeferred()
            val vm = newChat(chats)
            runCurrent()
            session.opened().stage(invoice)
            vm.onAction(SempThreadAction.Send("Move it"))
            runCurrent()

            TestDevice.signedIn = "other"
            session.opened().stage(invoice)
            chats.sendGate?.complete(Unit)
            runCurrent()

            assertEquals(listOf(sempRefItem()), session.refs())
            vm.close()
        }
}
