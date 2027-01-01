package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InboxItemRefusal
import cz.alldots.app.domain.InboxCapture
import cz.alldots.app.domain.InboxCaptureRepository
import cz.alldots.app.domain.InboxCaptureSource
import cz.alldots.app.domain.InboxItemEdit
import cz.alldots.app.domain.InboxItemOutcome
import cz.alldots.app.domain.InboxItemRepository
import cz.alldots.app.domain.InboxType
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** "abc" as Base64. */
private const val CAPTURE_BYTES = "YWJj"

/** Captures and type reads whose answers a test replaces; every call is recorded. */
private class ScriptedCaptureRepository : InboxCaptureRepository {
    val captures = mutableListOf<InboxCapture>()
    var typeReads = 0
    var onTypes: suspend () -> RepositoryResult<List<InboxType>> = {
        RepositoryResult.Content(listOf(InboxType("t1", "Task", "T", "Tasks"), InboxType("t2", "Thought", "S", null)))
    }
    var onCapture: suspend (InboxCapture) -> RepositoryResult<Unit> = { RepositoryResult.Content(Unit) }

    override suspend fun types(): RepositoryResult<List<InboxType>> {
        heldBack()?.let { return it }
        typeReads += 1
        return onTypes()
    }

    override suspend fun capture(capture: InboxCapture): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        captures += capture
        return onCapture(capture)
    }
}

/** Changes and deletions of captured items whose answers a test replaces; every call is recorded. */
private class ScriptedItemRepository : InboxItemRepository {
    val edits = mutableListOf<Pair<String, InboxItemEdit>>()
    val deletions = mutableListOf<String>()
    var onWrite: suspend () -> RepositoryResult<InboxItemOutcome> =
        { RepositoryResult.Content(InboxItemOutcome.Done) }

    override suspend fun edit(itemId: String, edit: InboxItemEdit): RepositoryResult<InboxItemOutcome> {
        heldBack()?.let { return it }
        edits += itemId to edit
        return onWrite()
    }

    override suspend fun delete(itemId: String): RepositoryResult<InboxItemOutcome> {
        heldBack()?.let { return it }
        deletions += itemId
        return onWrite()
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class InboxCaptureViewModelTest : MainDispatcherTest() {
    private val repository = ScriptedCaptureRepository()
    private val items = ScriptedItemRepository()

    private fun viewModel() = InboxCaptureViewModel(repository, items)

    private fun attach(filename: String, mimeType: String, source: InboxCaptureAttachmentSource) =
        InboxCaptureAction.Attach(filename, mimeType, CAPTURE_BYTES, source)

    private fun TestScope.effects(vm: InboxCaptureViewModel): MutableList<InboxCaptureEffect> {
        val seen = mutableListOf<InboxCaptureEffect>()
        backgroundScope.launch { vm.effects.collect { seen += it } }
        runCurrent()
        return seen
    }

    @Test fun `the types load once when asked for`() = runTest(dispatcher) {
        val vm = viewModel()
        assertEquals(InboxCapturePhase.IDLE, vm.state.value.typesPhase)
        vm.onAction(InboxCaptureAction.LoadTypes)
        assertEquals(InboxCapturePhase.LOADING, vm.state.value.typesPhase)
        vm.onAction(InboxCaptureAction.LoadTypes)
        runCurrent()
        vm.onAction(InboxCaptureAction.LoadTypes)
        runCurrent()
        assertEquals(1, repository.typeReads)
        assertEquals(InboxCapturePhase.READY, vm.state.value.typesPhase)
        assertEquals(
            listOf(InboxCaptureTypeState("t1", "Task", "T"), InboxCaptureTypeState("t2", "Thought", "S")),
            vm.state.value.types,
        )
        vm.close()
    }

    @Test fun `types that fail to load can be asked for again`() = runTest(dispatcher) {
        repository.onTypes = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        val vm = viewModel()
        vm.onAction(InboxCaptureAction.LoadTypes)
        runCurrent()
        assertEquals(InboxCapturePhase.FAILED, vm.state.value.typesPhase)
        repository.onTypes = { RepositoryResult.Content(emptyList()) }
        vm.onAction(InboxCaptureAction.LoadTypes)
        runCurrent()
        assertEquals(InboxCapturePhase.READY, vm.state.value.typesPhase)
        assertEquals(2, repository.typeReads)
        vm.close()
    }

    @Test fun `only a loaded type or none can be picked`() = runTest(dispatcher) {
        val vm = viewModel()
        vm.onAction(InboxCaptureAction.PickType("t1"))
        assertNull(vm.state.value.typeId, "No type is known before the types load")
        vm.onAction(InboxCaptureAction.LoadTypes)
        runCurrent()
        vm.onAction(InboxCaptureAction.PickType("t2"))
        assertEquals("t2", vm.state.value.typeId)
        vm.onAction(InboxCaptureAction.PickType("unknown"))
        assertEquals("t2", vm.state.value.typeId)
        vm.onAction(InboxCaptureAction.PickType(null))
        assertNull(vm.state.value.typeId)
        vm.close()
    }

    @Test fun `a file is attached with its size and can be removed`() = runTest(dispatcher) {
        val vm = viewModel()
        vm.onAction(attach("a.png", "image/png", InboxCaptureAttachmentSource.CAMERA))
        assertEquals(InboxCaptureAttachmentState("a.png", "image/png", 3), vm.state.value.attachment)
        vm.onAction(InboxCaptureAction.RemoveAttachment)
        assertNull(vm.state.value.attachment)
        vm.onAction(InboxCaptureAction.Submit("", "2026-11-16", "08:00"))
        runCurrent()
        assertTrue(repository.captures.isEmpty(), "A removed file is not sent")
        vm.close()
    }

    @Test fun `a file that is not Base64 is invalid data and nothing is attached`() = runTest(dispatcher) {
        val vm = viewModel()
        vm.onAction(InboxCaptureAction.Attach("a.png", "image/png", "%%%", InboxCaptureAttachmentSource.FILES))
        assertNull(vm.state.value.attachment)
        assertEquals(Failed(FailureKind.INVALID_DATA), vm.state.value.failure)
        vm.onAction(InboxCaptureAction.DismissFailure)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `a capture is sent with its text type and file and then cleared`() = runTest(dispatcher) {
        val vm = viewModel()
        val seen = effects(vm)
        vm.onAction(InboxCaptureAction.LoadTypes)
        runCurrent()
        vm.onAction(InboxCaptureAction.PickType("t1"))
        vm.onAction(attach("a.png", "image/png", InboxCaptureAttachmentSource.PHOTO_LIBRARY))
        vm.onAction(InboxCaptureAction.Submit("  Buy tiles  ", "2026-11-16", "08:15"))
        assertTrue(vm.state.value.sending)
        runCurrent()
        val sent = repository.captures.single()
        assertEquals("Buy tiles", sent.text)
        assertEquals("2026-11-16", sent.day.toString())
        assertEquals("08:15", sent.time)
        assertEquals("t1", sent.typeId)
        assertEquals(InboxCaptureSource.PHOTO_LIBRARY, sent.file?.source)
        assertEquals("abc", sent.file?.bytes?.decodeToString())
        assertEquals(listOf<InboxCaptureEffect>(InboxCaptureEffect.Captured), seen)
        val after = vm.state.value
        assertFalse(after.sending)
        assertNull(after.attachment)
        assertNull(after.typeId)
        vm.close()
    }

    @Test fun `a blank text without a file or a day that is no day is not sent`() = runTest(dispatcher) {
        val vm = viewModel()
        vm.onAction(InboxCaptureAction.Submit("   ", "2026-11-16", "08:00"))
        vm.onAction(InboxCaptureAction.Submit("Note", "someday", "08:00"))
        runCurrent()
        assertTrue(repository.captures.isEmpty())
        assertFalse(vm.state.value.sending)
        vm.close()
    }

    @Test fun `a file alone is a capture`() = runTest(dispatcher) {
        val vm = viewModel()
        vm.onAction(attach("a.pdf", "application/pdf", InboxCaptureAttachmentSource.FILES))
        vm.onAction(InboxCaptureAction.Submit("", "2026-11-16", "08:00"))
        runCurrent()
        assertEquals("", repository.captures.single().text)
        vm.close()
    }

    @Test fun `a refused capture keeps the file and says why and a second send waits`() = runTest(dispatcher) {
        val gate = CompletableDeferred<RepositoryResult<Unit>>()
        repository.onCapture = { gate.await() }
        val vm = viewModel()
        val seen = effects(vm)
        vm.onAction(attach("a.png", "image/png", InboxCaptureAttachmentSource.CAMERA))
        vm.onAction(InboxCaptureAction.Submit("Note", "2026-11-16", "08:00"))
        runCurrent()
        vm.onAction(InboxCaptureAction.Submit("Note", "2026-11-16", "08:00"))
        runCurrent()
        assertEquals(1, repository.captures.size, "Nothing is sent twice at once")
        gate.complete(RepositoryResult.Failure(FailureKind.REJECTED))
        runCurrent()
        assertEquals(Failed(FailureKind.REJECTED), vm.state.value.failure)
        assertFalse(vm.state.value.sending)
        assertEquals("a.png", vm.state.value.attachment?.filename)
        assertTrue(seen.isEmpty())
        vm.close()
    }

    @Test fun `an unexpected exception is a failure without a kind`() = runTest(dispatcher) {
        repository.onCapture = { error("boom") }
        val vm = viewModel()
        vm.onAction(InboxCaptureAction.Submit("Note", "2026-11-16", "08:00"))
        runCurrent()
        assertEquals(Failed(null), vm.state.value.failure)
        vm.close()
    }

    @Test fun `closing ignores every action and an answer that comes late is not shown`() = runTest(dispatcher) {
        val gate = CompletableDeferred<RepositoryResult<Unit>>()
        repository.onCapture = { gate.await() }
        val vm = viewModel()
        vm.onAction(InboxCaptureAction.Submit("Note", "2026-11-16", "08:00"))
        runCurrent()
        vm.close()
        gate.complete(RepositoryResult.Content(Unit))
        runCurrent()
        assertTrue(vm.state.value.sending, "The cancelled send publishes nothing")
        vm.onAction(InboxCaptureAction.LoadTypes)
        runCurrent()
        assertEquals(0, repository.typeReads)
    }

    @Test fun `a captured item's text time attachments and deletion are written and announced`() = runTest(dispatcher) {
        val vm = viewModel()
        val seen = effects(vm)
        vm.onAction(InboxCaptureAction.EditText("i1", "  New text  ", "Old text"))
        assertEquals(setOf("i1"), vm.state.value.changing)
        runCurrent()
        vm.onAction(InboxCaptureAction.ChangeTime("i1", "09:30"))
        runCurrent()
        vm.onAction(
            InboxCaptureAction.AttachToItem(
                "i1",
                "a.png",
                "image/png",
                CAPTURE_BYTES,
                InboxCaptureAttachmentSource.FILES,
            ),
        )
        runCurrent()
        vm.onAction(InboxCaptureAction.RemoveItemAttachment("i1", "att1"))
        runCurrent()
        vm.onAction(InboxCaptureAction.DeleteItem("i2"))
        runCurrent()
        assertEquals(listOf("i1", "i1", "i1", "i1"), items.edits.map { it.first })
        val (text, time, attached, removed) = items.edits.map { it.second }
        assertEquals("New text", text.text)
        assertEquals("09:30", time.time)
        assertNull(time.text)
        assertEquals("a.png", attached.file?.filename)
        assertEquals(InboxCaptureSource.FILES, attached.file?.source)
        assertEquals(listOf("att1"), removed.removeAttachmentIds)
        assertEquals(listOf("i2"), items.deletions)
        assertEquals(List<InboxCaptureEffect>(5) { InboxCaptureEffect.Changed }, seen)
        assertTrue(vm.state.value.changing.isEmpty())
        vm.close()
    }

    @Test fun `a type change takes only a loaded type`() = runTest(dispatcher) {
        val vm = viewModel()
        vm.onAction(InboxCaptureAction.ChangeType("i1", "t1"))
        runCurrent()
        assertTrue(items.edits.isEmpty(), "No type is known before the types load")
        vm.onAction(InboxCaptureAction.LoadTypes)
        runCurrent()
        vm.onAction(InboxCaptureAction.ChangeType("i1", "unknown"))
        vm.onAction(InboxCaptureAction.ChangeType("i1", "t2"))
        runCurrent()
        assertEquals(listOf("t2"), items.edits.map { it.second.typeId })
        vm.close()
    }

    @Test fun `a text the item already has is not written and one that empties it is`() = runTest(dispatcher) {
        val vm = viewModel()
        for ((typed, stored) in listOf("" to null, " \n" to null, "Milk" to "Milk", "Milk " to " Milk\n")) {
            vm.onAction(InboxCaptureAction.EditText("i1", typed, stored))
            runCurrent()
        }
        assertTrue(items.edits.isEmpty(), "${items.edits}")

        vm.onAction(InboxCaptureAction.EditText("i1", " ", "Milk"))
        runCurrent()
        assertEquals(listOf<String?>(""), items.edits.map { it.second.text })

        items.onWrite = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        vm.onAction(InboxCaptureAction.EditText("i1", "Bread", "Milk"))
        runCurrent()
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.changeFailure?.kind)
        vm.onAction(InboxCaptureAction.EditText("i1", "Milk", "Milk"))
        assertNull(vm.state.value.changeFailure, "It is the failure of an earlier change")
        vm.close()
    }

    @Test fun `a refused change shows its failure and a second change of the same item waits for none`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<RepositoryResult<InboxItemOutcome>>()
            items.onWrite = { gate.await() }
            val vm = viewModel()
            val seen = effects(vm)
            vm.onAction(InboxCaptureAction.DeleteItem("i1"))
            vm.onAction(InboxCaptureAction.EditText("i1", "Ignored", null))
            runCurrent()
            assertTrue(items.edits.isEmpty(), "A change asked for while one is written is ignored")
            gate.complete(RepositoryResult.Failure(FailureKind.UNAVAILABLE))
            runCurrent()
            assertEquals(InboxItemChangeFailure(FailureKind.UNAVAILABLE), vm.state.value.changeFailure)
            assertNull(vm.state.value.failure, "A change's failure is not a capture's")
            assertTrue(vm.state.value.changing.isEmpty())
            assertTrue(seen.isEmpty())
            vm.onAction(InboxCaptureAction.DismissFailure)
            assertNull(vm.state.value.changeFailure)
            vm.close()
        }

    @Test fun `a change refused over a card in a space says so and the next change forgets it`() =
        runTest(dispatcher) {
            val refusals = listOf(
                InboxCaptureAction.EditText("i1", "New", "Old") to InboxItemRefusal.CARD_IN_SPACE,
                InboxCaptureAction.DeleteItem("i1") to InboxItemRefusal.CARD_ENTERING_SPACE,
            )
            for ((change, refusal) in refusals) {
                items.onWrite = { RepositoryResult.Content(InboxItemOutcome.Refused(refusal)) }
                val vm = viewModel()
                val seen = effects(vm)
                vm.onAction(change)
                runCurrent()
                assertEquals(InboxItemChangeFailure(FailureKind.REJECTED, refusal), vm.state.value.changeFailure)
                assertTrue(vm.state.value.changing.isEmpty())
                assertTrue(seen.isEmpty())

                items.onWrite = { RepositoryResult.Content(InboxItemOutcome.Done) }
                vm.onAction(change)
                runCurrent()
                assertNull(vm.state.value.changeFailure)
                assertEquals(listOf<InboxCaptureEffect>(InboxCaptureEffect.Changed), seen)
                vm.close()
            }
        }

    @Test fun `a file for a captured item that is not Base64 is invalid data and nothing is written`() =
        runTest(dispatcher) {
            val vm = viewModel()
            vm.onAction(
                InboxCaptureAction.AttachToItem("i1", "a.png", "image/png", "%%%", InboxCaptureAttachmentSource.FILES),
            )
            runCurrent()
            assertEquals(InboxItemChangeFailure(FailureKind.INVALID_DATA), vm.state.value.changeFailure)
            assertTrue(vm.state.value.changing.isEmpty())
            assertTrue(items.edits.isEmpty())
            vm.close()
        }

    @Test fun `a file for an item whose change is being written is ignored even an unreadable one`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<RepositoryResult<InboxItemOutcome>>()
            items.onWrite = { gate.await() }
            val vm = viewModel()
            val seen = effects(vm)
            vm.onAction(InboxCaptureAction.DeleteItem("i1"))
            vm.onAction(
                InboxCaptureAction.AttachToItem("i1", "a.png", "image/png", "%%%", InboxCaptureAttachmentSource.FILES),
            )
            assertNull(vm.state.value.changeFailure)
            gate.complete(RepositoryResult.Content(InboxItemOutcome.Done))
            runCurrent()
            assertNull(vm.state.value.changeFailure)
            assertEquals(listOf<InboxCaptureEffect>(InboxCaptureEffect.Changed), seen)
            assertTrue(items.edits.isEmpty())
            vm.close()
        }

    @Test fun `a change that answers after the ViewModel closed shows nothing and announces nothing`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<RepositoryResult<InboxItemOutcome>>()
            items.onWrite = { gate.await() }
            val vm = viewModel()
            val seen = effects(vm)
            vm.onAction(InboxCaptureAction.DeleteItem("i1"))
            runCurrent()
            vm.close()
            gate.complete(RepositoryResult.Content(InboxItemOutcome.Done))
            runCurrent()
            assertEquals(setOf("i1"), vm.state.value.changing)
            assertNull(vm.state.value.changeFailure)
            assertTrue(seen.isEmpty())
        }
}
