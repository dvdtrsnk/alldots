package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailRefusal
import cz.alldots.app.domain.MailOutcome
import cz.alldots.app.domain.MailThreadChanges
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** Changes of several threads of the list at once. */
@OptIn(ExperimentalCoroutinesApi::class)
class MailBatchTest : MainDispatcherTest() {
    private val undo = UndoCenter { TestDevice.signedIn }
    private val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 10)

    private fun viewModel(mail: ScriptedMailRepository, start: MailListStart = MailListStart()) = MailViewModelFactory(
        mail,
        mail,
        ScriptedMailDraftRepository(),
        ScriptedMailboxRepository(),
        mail,
        mail,
        mailSpaces(),
        changes,
        undo = undo,
    ).threadsViewModel(start)

    private fun repository(
        read: MailCall<Pair<String, Boolean>, MailOutcome<Boolean>> = MailCall(mailDone(false)),
        flag: MailCall<Pair<String, Boolean>, MailOutcome<Boolean>> = MailCall(mailDone(true)),
        moves: MailCall<String, MailOutcome<Unit>> = MailCall(mailDone(Unit)),
    ) = ScriptedMailRepository(
        threads = MailCall(
            mailContent(
                mailPage(
                    mailThread("c", unread = true),
                    mailThread("b", unread = false),
                    mailThread("a", unread = true),
                    changesCursor = "c1",
                ),
            ),
        ),
        read = read,
        flag = flag,
        moves = moves,
    )

    private fun MailThreadsViewModel.ids() = state.value.threads.map { it.threadId }

    private fun MailThreadsViewModel.unread() = state.value.threads.filter { it.unread }.map { it.threadId }

    private fun TestScope.kinds(): List<UndoKind> {
        val kinds = mutableListOf<UndoKind>()
        backgroundScope.launch { undo.recorded.collect { kinds += it } }
        return kinds
    }

    @Test fun `only the threads that change are written as one undo step`() = runTest(dispatcher) {
        val mail = repository()
        val vm = viewModel(mail)
        val kinds = kinds()
        runCurrent()

        vm.onAction(MailThreadsAction.SetRead(listOf("a", "b", "c"), read = true))
        assertEquals(emptyList(), vm.unread())
        runCurrent()
        vm.onAction(MailThreadsAction.SetFlagged(listOf("a", "b"), flagged = true))
        assertEquals(listOf("b", "a"), vm.state.value.threads.filter { it.flagged }.map { it.threadId })
        runCurrent()
        undo.undo()
        runCurrent()
        undo.undo()
        runCurrent()

        assertEquals(listOf(UndoKind.MARK_MAIL, UndoKind.FLAG_MAIL), kinds)
        assertEquals(listOf("a" to true, "c" to true, "a" to false, "c" to false), mail.read.asked)
        assertEquals(listOf("a" to true, "b" to true, "a" to false, "b" to false), mail.flag.asked)
        vm.close()
    }

    @Test fun `a batch answered after another account signed in leaves no step`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val mail = repository(
            read = MailCall(
                {
                    gate.await()
                    mailDone(false)()
                },
            ),
        )
        val vm = viewModel(mail)
        val kinds = kinds()
        runCurrent()
        vm.onAction(MailThreadsAction.SetRead(listOf("a", "c"), read = true))
        runCurrent()
        TestDevice.signedIn = "other"
        gate.complete(Unit)
        runCurrent()
        undo.undo()
        runCurrent()
        // The server saw the first thread alone, and nothing of an undo.
        assertEquals(1, mail.read.count)
        assertEquals(emptyList(), kinds)
        vm.close()
    }

    @Test fun `a batch that changes nothing writes nothing`() = runTest(dispatcher) {
        val mail = repository()
        val vm = viewModel(mail)
        runCurrent()
        vm.onAction(MailThreadsAction.SetRead(listOf("b"), read = true))
        vm.onAction(MailThreadsAction.SetFlagged(listOf("a"), flagged = false))
        vm.onAction(MailThreadsAction.Move(emptyList(), MailThreadMove.TRASH))
        runCurrent()
        assertEquals(0, mail.read.count + mail.flag.count + mail.moves.count)
        vm.close()
    }

    @Test fun `a thread that is not in the list is changed as well`() = runTest(dispatcher) {
        val mail = repository()
        val vm = viewModel(mail)
        runCurrent()
        vm.onAction(MailThreadsAction.SetRead(listOf("gone"), read = false))
        vm.onAction(MailThreadsAction.SetFlagged(listOf("gone"), flagged = false))
        runCurrent()
        assertEquals(listOf("gone" to false), mail.read.asked)
        assertEquals(listOf("gone" to false), mail.flag.asked)
        vm.close()
    }

    @Test fun `the thread the server refused shows as it was with the reason`() = runTest(dispatcher) {
        val mail = repository(read = MailCall(mailDone(false), mailRefused(MailRefusal.NO_RECEIVED_MESSAGE)))
        val vm = viewModel(mail)
        val kinds = kinds()
        runCurrent()

        vm.onAction(MailThreadsAction.SetRead(listOf("a", "c"), read = true))
        runCurrent()

        assertEquals(listOf("c"), vm.unread())
        assertTrue(vm.state.value.actionFailed)
        assertEquals(MailRefusal.NO_RECEIVED_MESSAGE, vm.state.value.actionRefusal)
        assertEquals(listOf(UndoKind.MARK_MAIL), kinds)
        undo.undo()
        runCurrent()
        assertEquals("a" to false, mail.read.asked.last())
        vm.close()
    }

    @Test fun `moved threads leave the inbox at once and a failed one comes back in its place`() = runTest(dispatcher) {
        val mail = repository(moves = MailCall(mailDone(Unit), mailFailure(FailureKind.UNAVAILABLE)))
        val vm = viewModel(mail)
        val kinds = kinds()
        runCurrent()

        vm.onAction(MailThreadsAction.Move(listOf("a", "b"), MailThreadMove.ARCHIVE))
        assertEquals(listOf("c"), vm.ids())
        runCurrent()

        assertEquals(listOf("c", "b"), vm.ids())
        assertEquals(listOf("archive:a", "archive:b"), mail.moved)
        assertTrue(vm.state.value.actionFailed)
        assertEquals(listOf(UndoKind.ARCHIVE_MAIL), kinds)
        vm.close()
    }

    @Test fun `a move that fails after another filter was picked leaves the list of that filter alone`() =
        runTest(dispatcher) {
            val answer = CompletableDeferred<RepositoryResult<MailOutcome<Unit>>>()
            val rows = arrayOf(mailThread("c", unread = true), mailThread("b", unread = false))
            val mail = ScriptedMailRepository(
                threads = MailCall(
                    mailContent(mailPage(*rows, changesCursor = "c1")),
                    mailContent(mailPage(rows.first(), changesCursor = "c2")),
                ),
                moves = MailCall({ answer.await() }),
            )
            val vm = viewModel(mail)
            runCurrent()
            vm.onAction(MailThreadsAction.Move(listOf("b"), MailThreadMove.ARCHIVE))
            vm.onAction(MailThreadsAction.SelectFilter(MailListFilter.UNREAD))
            runCurrent()
            assertEquals(listOf("c"), vm.ids())
            answer.complete(RepositoryResult.Failure(FailureKind.UNAVAILABLE))
            runCurrent()
            assertEquals(listOf("c"), vm.ids())
            assertTrue(vm.state.value.actionFailed)
            vm.close()
        }

    @Test fun `only a list that loses the threads hides them before the answer`() = runTest(dispatcher) {
        val all = listOf("c", "b", "a")
        val cases = listOf(
            Triple(MailListStart(), MailThreadMove.ARCHIVE, listOf("c", "b")),
            Triple(MailListStart(folderId = "f1"), MailThreadMove.ARCHIVE, all),
            Triple(MailListStart(box = MailListBox.FLAGGED), MailThreadMove.ARCHIVE, all),
            Triple(MailListStart(folderId = "f1"), MailThreadMove.TRASH, listOf("c", "b")),
            Triple(MailListStart(box = MailListBox.FLAGGED), MailThreadMove.TRASH, listOf("c", "b")),
            Triple(MailListStart(folderId = "f1"), MailThreadMove.RESTORE, all),
        )
        for ((start, move, expected) in cases) {
            val vm = viewModel(repository(moves = MailCall(neverAnswers())), start)
            runCurrent()
            vm.onAction(MailThreadsAction.Move(listOf("a"), move))
            assertEquals(expected, vm.ids(), "$start $move")
            vm.close()
        }
    }

    @Test fun `the list waits for the batch before it reads itself again`() = runTest(dispatcher) {
        val answer = CompletableDeferred<RepositoryResult<MailOutcome<Unit>>>()
        val mail = repository(moves = MailCall({ answer.await() }))
        val vm = viewModel(mail)
        runCurrent()
        vm.onAction(MailThreadsAction.Move(listOf("a"), MailThreadMove.TRASH))
        changes.tryEmit(Unit)
        runCurrent()
        assertEquals(0, mail.changes.count)
        answer.complete(RepositoryResult.Content(MailOutcome.Done(Unit)))
        runCurrent()
        assertEquals(1, mail.changes.count)
        assertEquals(listOf("c", "b"), vm.ids())
        assertFalse(vm.state.value.actionFailed)
        vm.close()
    }

    @Test fun `an answer under way does not bring a moved row back`() = runTest(dispatcher) {
        val late = CompletableDeferred<RepositoryResult<MailThreadChanges>>()
        val rows = listOf(mailThread("c"), mailThread("b"), mailThread("a"))
        val mail = ScriptedMailRepository(
            threads = MailCall(mailContent(mailPage(*rows.toTypedArray(), changesCursor = "c1"))),
            changes = MailCall({ late.await() }, neverAnswers()),
            moves = MailCall(mailFailure(FailureKind.UNAVAILABLE)),
        )
        val vm = viewModel(mail)
        runCurrent()
        vm.onAction(MailThreadsAction.Refresh)
        runCurrent()
        vm.onAction(MailThreadsAction.Move(listOf("a"), MailThreadMove.TRASH))
        late.complete(RepositoryResult.Content(MailThreadChanges("c2", rows, emptyList(), reset = false)))
        runCurrent()
        assertEquals(listOf("c", "b", "a"), vm.ids())
        vm.close()
    }

    @Test fun `every thread of a batch is written also when the list closes meanwhile`() = runTest(dispatcher) {
        val first = CompletableDeferred<RepositoryResult<MailOutcome<Unit>>>()
        val mail = repository(moves = MailCall({ first.await() }, mailDone(Unit)))
        val vm = viewModel(mail)
        val kinds = kinds()
        runCurrent()
        vm.onAction(MailThreadsAction.Move(listOf("a", "b"), MailThreadMove.TRASH))
        runCurrent()
        vm.close()
        first.complete(RepositoryResult.Content(MailOutcome.Done(Unit)))
        runCurrent()
        assertEquals(listOf("trash:a", "trash:b"), mail.moved)
        assertEquals(listOf(UndoKind.TRASH_MAIL), kinds)
    }
}
