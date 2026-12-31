package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SEMP_MAX_CONTEXT
import cz.alldots.app.domain.SEMP_MAX_FILE_BYTES
import cz.alldots.app.domain.SempMentionHit
import cz.alldots.app.domain.SempRefInput
import cz.alldots.app.domain.SempRefKind
import cz.alldots.app.domain.SempRevertConflict
import cz.alldots.app.domain.SempRevertResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.datetime.Instant
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val AT = "2026-10-21T13:24:00.000000Z"
private const val ITEM = "0b6f3f0e-6f0a-4a39-9d55-0c7d7d0f5a11"

@OptIn(ExperimentalCoroutinesApi::class, ExperimentalEncodingApi::class)
class SempThreadComposeTest : MainDispatcherTest() {
    private val content = Base64.encode(byteArrayOf(1, 2, 3))

    private fun thread(chats: FakeSempRepository, start: SempThreadStart = SempThreadStart.NEW) =
        sempFactory(chats, session = SempSession(), now = { Instant.parse(AT) })
            .threadViewModel(start, "t1".takeIf { start == SempThreadStart.EXISTING }, null, null, null)

    private fun chats() = FakeSempRepository(
        messageAnswers = mutableListOf(sempConversationPage(sempUser("u1", "Hi", AT))),
        sendAnswers = mutableListOf(sempReceipt()),
    )

    private fun TestScope.effectsOf(vm: SempThreadViewModel): List<SempThreadEffect> {
        val list = mutableListOf<SempThreadEffect>()
        backgroundScope.launch { vm.effects.toList(list) }
        return list
    }

    private fun attach(name: String = "a.txt") = SempThreadAction.AttachFile(name, "text/plain", content)

    @Test fun `a file is uploaded when added and goes with a message without text`() = runTest(dispatcher) {
        val chats = chats().apply { uploadGate = CompletableDeferred() }
        val vm = thread(chats)
        runCurrent()
        vm.onAction(attach())
        runCurrent()
        assertEquals(SempFilePhase.UPLOADING, vm.state.value.files.single().phase)

        vm.onAction(SempThreadAction.Send(""))
        runCurrent()
        assertTrue(chats.sent.isEmpty())

        chats.uploadGate?.complete(Unit)
        runCurrent()
        assertEquals(SempFilePhase.READY, vm.state.value.files.single().phase)

        vm.onAction(SempThreadAction.Send(""))
        runCurrent()
        assertEquals(listOf(SempRefInput(SempRefKind.ITEM, "file-item-1", "files-db")), chats.sent.single().context)
        assertEquals(Triple("a.txt", "text/plain", 3), chats.uploads.single())
        assertTrue(vm.state.value.files.isEmpty())
        vm.close()
    }

    @Test fun `a failed upload stays with its problem until it is retried or removed`() = runTest(dispatcher) {
        val chats = chats().apply { uploadAnswers += RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        val vm = thread(chats)
        runCurrent()
        vm.onAction(attach())
        runCurrent()
        val failed = vm.state.value.files.single()
        assertEquals(SempFilePhase.FAILED to SempFileProblem.UPLOAD, failed.phase to failed.problem)
        assertEquals(true, vm.state.value.sendBlocked)

        vm.onAction(SempThreadAction.RetryFile(failed.key))
        runCurrent()
        assertEquals(SempFilePhase.READY, vm.state.value.files.single().phase)
        assertEquals(false, vm.state.value.sendBlocked)

        vm.onAction(SempThreadAction.Dismiss.File(failed.key))
        assertTrue(vm.state.value.files.isEmpty())
        vm.close()
    }

    @Test fun `a file that cannot go is refused without an upload`() = runTest(dispatcher) {
        val oversized = Base64.encode(ByteArray(SEMP_MAX_FILE_BYTES.toInt() + 1))
        val refused = listOf("not base64!" to SempFileProblem.UPLOAD, oversized to SempFileProblem.TOO_LARGE)
        for ((encoded, problem) in refused) {
            val chats = chats()
            val vm = thread(chats)
            runCurrent()

            vm.onAction(SempThreadAction.AttachFile("a.bin", "application/octet-stream", encoded))
            runCurrent()

            val file = vm.state.value.files.single()
            assertEquals(SempFilePhase.FAILED to problem, file.phase to file.problem)
            assertTrue(chats.uploads.isEmpty(), problem.name)
            vm.close()
        }
    }

    @Test fun `a file removed while it is uploaded does not come back`() = runTest(dispatcher) {
        val chats = chats().apply { uploadGate = CompletableDeferred() }
        val vm = thread(chats)
        runCurrent()
        vm.onAction(attach())
        runCurrent()

        vm.onAction(SempThreadAction.Dismiss.File(vm.state.value.files.single().key))
        chats.uploadGate?.complete(Unit)
        runCurrent()

        assertTrue(vm.state.value.files.isEmpty())
        vm.close()
    }

    @Test fun `a message takes no more files than it takes references`() = runTest(dispatcher) {
        val vm = thread(chats())
        runCurrent()
        repeat(SEMP_MAX_CONTEXT + 1) { vm.onAction(attach("$it.txt")) }
        runCurrent()

        assertEquals(SempFileProblem.TOO_MANY, vm.state.value.files.last().problem)
        assertEquals(SEMP_MAX_CONTEXT, vm.state.value.files.count { it.phase == SempFilePhase.READY })
        vm.close()
    }

    @Test fun `a mention is sent as a link and a reference and shows while sending`() = runTest(dispatcher) {
        val chats = chats().apply { sendGate = CompletableDeferred() }
        val vm = thread(chats)
        runCurrent()
        vm.onAction(SempThreadAction.Send("Fix @Plan now", listOf(SempDraftMention(4, 5, ITEM, "d1", "Plan"))))
        runCurrent()

        assertEquals("Fix [@Plan](alldots://items/$ITEM) now", chats.sent.single().text)
        assertEquals(listOf(SempRefInput(SempRefKind.ITEM, ITEM, "d1")), chats.sent.single().context)
        val entry = vm.state.value.entries.last()
        assertEquals("Fix @Plan now", entry.text)
        assertEquals(listOf(SempEntryMention(4, 5, ITEM, null)), entry.mentions)
        vm.close()
    }

    @Test fun `the list of mentions follows the at sign and stays closed once put away`() = runTest(dispatcher) {
        val chats = chats().apply {
            mentionAnswer = RepositoryResult.Content(listOf(SempMentionHit(ITEM, "d1", "tasks", "Plan", "Home")))
        }
        val vm = thread(chats)
        runCurrent()
        vm.onAction(SempThreadAction.Compose("@P", 2, emptyList()))
        vm.onAction(SempThreadAction.Compose("@Pl", 3, emptyList()))
        assertEquals(true, vm.state.value.mention?.loading)
        advanceTimeBy(500)
        runCurrent()

        assertEquals(listOf("Pl"), chats.mentionQueries)
        val suggestion = vm.state.value.mention?.suggestions?.single()
        assertEquals(SempTargetKind.TASK, suggestion?.kind)
        assertEquals("Home", suggestion?.projectTitle)

        vm.onAction(SempThreadAction.CloseMentions)
        vm.onAction(SempThreadAction.Compose("@Pla", 4, emptyList()))
        assertNull(vm.state.value.mention)
        vm.onAction(SempThreadAction.Compose("@Pla @", 6, emptyList()))
        assertNotNull(vm.state.value.mention)
        vm.onAction(SempThreadAction.Compose("plain", 5, emptyList()))
        assertNull(vm.state.value.mention)
        vm.close()
    }

    @Test fun `a reply with revertible changes offers undo once and reports conflicts`() = runTest(dispatcher) {
        val change = sempChange().copy(reviewable = true, revertible = true)
        val chats = FakeSempRepository(
            messageAnswers = mutableListOf(
                sempConversationPage(sempReply("a1", "u1", AT, changes = listOf(change)), sempUser("u1", "Do", AT)),
            ),
        ).apply {
            revertAnswer = RepositoryResult.Content(
                SempRevertResult(AT, emptyList(), listOf(SempRevertConflict("i1", changedSince = true))),
            )
        }
        val vm = thread(chats, SempThreadStart.EXISTING)
        val effects = effectsOf(vm)
        runCurrent()
        assertEquals(SempUndo(SempUndoPhase.AVAILABLE, 0), vm.state.value.entries.first { it.id == "a1" }.undo)

        vm.onAction(SempThreadAction.Open.Review("a1", "i1", "tasks", null))
        vm.onAction(SempThreadAction.Revert("a1"))
        vm.onAction(SempThreadAction.Revert("a1"))
        runCurrent()

        assertEquals(listOf<SempThreadEffect>(SempThreadEffect.ShowChanges("i1", "tasks", null)), effects)
        assertEquals(listOf("a1"), chats.reverts)
        assertEquals(SempUndo(SempUndoPhase.UNDONE, 1), vm.state.value.entries.first { it.id == "a1" }.undo)
        assertTrue(vm.state.value.entries.first { it.id == "a1" }.changes.single().reverted)
        vm.close()
    }

    @Test fun `a change the revert could not take back stays as it was`() = runTest(dispatcher) {
        val taken = sempChange().copy(reviewable = true, revertible = true)
        val left = taken.copy(itemId = "i2")
        val chats = FakeSempRepository(
            messageAnswers = mutableListOf(
                sempConversationPage(sempReply("a1", "u1", AT, changes = listOf(taken, left))),
                sempConversationPage(sempReply("a1", "u1", AT, changes = listOf(taken, left))),
            ),
        ).apply {
            revertAnswer = RepositoryResult.Content(
                SempRevertResult(AT, listOf("i1"), listOf(SempRevertConflict("i2", changedSince = false))),
            )
        }
        val vm = thread(chats, SempThreadStart.EXISTING)
        runCurrent()
        vm.onAction(SempThreadAction.Revert("a1"))
        runCurrent()

        val entry = vm.state.value.entries.single()
        assertEquals(listOf(true, false), entry.changes.map { it.reverted })
        assertEquals(SempUndo(SempUndoPhase.UNDONE, 1), entry.undo)
        vm.close()
    }

    @Test fun `a revert that wrote nothing keeps the undo and is told`() = runTest(dispatcher) {
        val change = sempChange().copy(revertible = true)
        val chats = FakeSempRepository(
            messageAnswers = mutableListOf(sempConversationPage(sempReply("a1", "u1", AT, changes = listOf(change)))),
        ).apply {
            revertAnswer = RepositoryResult.Content(
                SempRevertResult(AT, emptyList(), listOf(SempRevertConflict("i1", changedSince = false))),
            )
        }
        val vm = thread(chats, SempThreadStart.EXISTING)
        runCurrent()
        vm.onAction(SempThreadAction.Revert("a1"))
        runCurrent()

        assertEquals(SempUndoPhase.AVAILABLE, vm.state.value.entries.single().undo?.phase)
        assertTrue(vm.state.value.actionFailed)
        vm.close()
    }

    @Test fun `a search that failed says so and is asked again`() = runTest(dispatcher) {
        val chats = chats().apply { mentionAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        val vm = thread(chats)
        runCurrent()
        val compose = SempThreadAction.Compose("@Pl", 3, emptyList())
        vm.onAction(compose)
        advanceTimeBy(200)
        runCurrent()
        assertEquals(true, vm.state.value.mention?.failed)

        chats.mentionAnswer = RepositoryResult.Content(emptyList())
        vm.onAction(compose)
        advanceTimeBy(200)
        runCurrent()

        assertEquals(listOf("Pl", "Pl"), chats.mentionQueries)
        assertEquals(false, vm.state.value.mention?.failed)
        vm.close()
    }

    @Test fun `files and staged objects over the limit hold the message back instead of being dropped`() =
        runTest(dispatcher) {
            val chats = chats().apply { uploadAnswers += RepositoryResult.Failure(FailureKind.REJECTED) }
            val vm = thread(chats)
            runCurrent()
            vm.onAction(attach("failed.txt"))
            runCurrent()
            val failed = vm.state.value.files.single()
            assertEquals(SempFileProblem.UPLOAD, failed.problem)
            repeat(SEMP_MAX_CONTEXT) { vm.onAction(attach("$it.txt")) }
            runCurrent()

            vm.onAction(SempThreadAction.RetryFile(failed.key))
            runCurrent()

            assertEquals(SempFileProblem.TOO_MANY, vm.state.value.files.first().problem)
            assertEquals(true, vm.state.value.sendBlocked)
            vm.onAction(SempThreadAction.Dismiss.File(failed.key))
            assertEquals(false, vm.state.value.sendBlocked)
            assertEquals(true, vm.state.value.hasSendables)
        }

    @Test fun `a failed undo stays available and is told`() = runTest(dispatcher) {
        val change = sempChange().copy(revertible = true)
        val chats = FakeSempRepository(
            messageAnswers = mutableListOf(sempConversationPage(sempReply("a1", "u1", AT, changes = listOf(change)))),
        ).apply { revertAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        val vm = thread(chats, SempThreadStart.EXISTING)
        runCurrent()
        vm.onAction(SempThreadAction.Revert("a1"))
        runCurrent()

        assertEquals(SempUndoPhase.AVAILABLE, vm.state.value.entries.single().undo?.phase)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.actionFailure)
        vm.close()
    }

    @Test fun `a sent message hides the chip of an object its text already mentions`() = runTest(dispatcher) {
        val refs = listOf(sempChip().copy(id = ITEM))
        val chats = FakeSempRepository(
            messageAnswers = mutableListOf(
                sempConversationPage(sempUser("u1", "Fix [@Plan](alldots://items/$ITEM)", AT, refs)),
            ),
        )
        val vm = thread(chats, SempThreadStart.EXISTING)
        runCurrent()

        val entry = vm.state.value.entries.single()
        assertEquals("Fix @Plan", entry.text)
        assertEquals(listOf(SempEntryMention(4, 5, ITEM, "tasks")), entry.mentions)
        assertTrue(entry.chips.isEmpty())
        vm.close()
    }
}
