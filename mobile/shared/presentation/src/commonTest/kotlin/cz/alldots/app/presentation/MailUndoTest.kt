package cz.alldots.app.presentation

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** What the mail writes of a thread leave in the undo center. */
@OptIn(ExperimentalCoroutinesApi::class)
class MailUndoTest : MainDispatcherTest() {
    private val undo = UndoCenter { TestDevice.signedIn }

    private fun factory(mail: ScriptedMailRepository) = MailViewModelFactory(
        mail,
        mail,
        ScriptedMailDraftRepository(),
        ScriptedMailboxRepository(),
        mail,
        mail,
        mailSpaces(),
        undo = undo,
    )

    private fun TestScope.kinds(): List<UndoKind> {
        val kinds = mutableListOf<UndoKind>()
        backgroundScope.launch { undo.recorded.collect { kinds += it } }
        return kinds
    }

    @Test fun `a flag is written and taken back also when its thread was closed right after`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val mail = ScriptedMailRepository(
            flag = MailCall(
                {
                    gate.await()
                    mailDone(true)()
                },
                mailDone(false),
            ),
        )
        val vm = factory(mail).threadViewModel("t1")
        val kinds = kinds()
        runCurrent()
        vm.onAction(MailThreadAction.ToggleFlag)
        runCurrent()
        vm.close()
        gate.complete(Unit)
        runCurrent()
        assertEquals(0, mail.flag.cancellations)
        assertEquals(1, kinds.size)
        undo.undo()
        runCurrent()
        assertEquals(listOf("t1" to true, "t1" to false), mail.flag.asked)
    }

    @Test fun `a flag answered after another account signed in leaves no step`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val mail = ScriptedMailRepository(
            flag = MailCall(
                {
                    gate.await()
                    mailDone(true)()
                },
            ),
        )
        val vm = factory(mail).threadViewModel("t1")
        val kinds = kinds()
        runCurrent()
        vm.onAction(MailThreadAction.ToggleFlag)
        runCurrent()
        TestDevice.signedIn = "other"
        gate.complete(Unit)
        runCurrent()
        undo.undo()
        runCurrent()
        assertEquals(emptyList(), kinds)
        assertEquals(1, mail.flag.count)
        vm.close()
    }

    @Test fun `marking a thread read is taken back and repeated`() = runTest(dispatcher) {
        val mail = ScriptedMailRepository(
            threads = MailCall(mailContent(mailPage(mailThread("a", unread = true)))),
            read = MailCall(mailDone(false), mailDone(true), mailDone(false)),
        )
        val vm = factory(mail).threadsViewModel(MailListStart())
        val kinds = kinds()
        runCurrent()

        vm.onAction(MailThreadsAction.ToggleRead("a"))
        runCurrent()
        undo.undo()
        runCurrent()
        undo.redo()
        runCurrent()

        assertEquals(listOf(UndoKind.MARK_MAIL), kinds)
        assertEquals(listOf("a" to true, "a" to false, "a" to true), mail.read.asked)
        vm.close()
    }

    @Test fun `a flag and a move are taken back by their inverse`() = runTest(dispatcher) {
        val mail = ScriptedMailRepository()
        val vm = factory(mail).threadViewModel("t1")
        val kinds = kinds()
        runCurrent()

        vm.onAction(MailThreadAction.ToggleFlag)
        runCurrent()
        undo.undo()
        runCurrent()
        vm.onAction(MailThreadAction.Move(MailThreadMove.ARCHIVE))
        runCurrent()
        undo.undo()
        runCurrent()

        assertEquals(listOf(UndoKind.FLAG_MAIL, UndoKind.ARCHIVE_MAIL), kinds)
        assertEquals(listOf("t1" to true, "t1" to false), mail.flag.asked)
        assertEquals(listOf("archive:t1", "restore:t1"), mail.moved)
        vm.close()
    }

    @Test fun `a trash is restored and a restore stores nothing`() = runTest(dispatcher) {
        val mail = ScriptedMailRepository()
        val vm = factory(mail).threadViewModel("t1")
        val kinds = kinds()
        runCurrent()

        vm.onAction(MailThreadAction.Move(MailThreadMove.RESTORE))
        runCurrent()
        assertTrue(kinds.isEmpty())
        vm.onAction(MailThreadAction.Move(MailThreadMove.TRASH))
        runCurrent()
        undo.undo()
        runCurrent()

        assertEquals(listOf(UndoKind.TRASH_MAIL), kinds)
        assertEquals(listOf("restore:t1", "trash:t1", "restore:t1"), mail.moved)
        vm.close()
    }
}
