package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Edits of an item made while another is being written, or before the item is read, are written in their turn. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemEditsWaitTest : MainDispatcherTest() {
    private val fake = FakeCollections()
    private val factory = CollectionViewModelFactory(fake, fake)

    /** The item as the server holds it; every write that goes through leaves a new version. */
    private var stored: CollectionItem =
        projectItem("p1", "Alpha", extra = mapOf("tags" to FieldValue.Choices(listOf("a"))))
    private var gate: CompletableDeferred<Unit>? = null
    private val refusals = ArrayDeque<FailureKind?>()

    private fun TestScope.open(read: CompletableDeferred<Unit>? = null): ItemViewModel {
        fake.itemAnswer = {
            read?.await()
            RepositoryResult.Content(stored)
        }
        fake.updateAnswer = {
            val change = fake.updates.last().third
            gate?.await()
            val refusal = refusals.removeFirstOrNull()
            if (refusal == null) {
                val set = change.mapNotNull { (key, value) -> value?.let { key to it } }
                stored = stored.copy(values = stored.values - change.keys + set, version = "v${fake.updates.size}")
            }
            refusal?.let { failure(it) } ?: RepositoryResult.Content(stored)
        }
        return factory.itemViewModel("p1", "projects").also { runCurrent() }
    }

    private val written get() = fake.updates.map { (_, version, change) -> version to change }

    private fun TestScope.letGo() {
        gate?.complete(Unit)
        gate = null
        runCurrent()
    }

    @Test fun `an edit made while another is written follows it on the version it left`() = runTest(dispatcher) {
        val vm = open()
        gate = CompletableDeferred()
        vm.onAction(ItemAction.Edit.SetFlag("pinned", true))
        runCurrent()
        vm.onAction(ItemAction.Edit.SetNumber("budget", 1.0))
        vm.onAction(ItemAction.Edit.SetText("note", "Draft"))
        vm.onAction(ItemAction.Edit.SetNumber("budget", 2.0))
        assertEquals(1, fake.updates.size)
        assertTrue(vm.state.value.saving)

        letGo()
        assertEquals(
            listOf<Pair<String, Map<String, FieldValue?>>>(
                "v-p1" to mapOf("pinned" to FieldValue.Flag(true)),
                "v1" to mapOf("note" to FieldValue.Text("Draft")),
                "v2" to mapOf("budget" to FieldValue.Number(2.0)),
            ),
            written,
        )
        assertFalse(vm.state.value.saving)
        vm.close()
    }

    @Test fun `a write of a choice waits for the write before it too`() = runTest(dispatcher) {
        val vm = open()
        gate = CompletableDeferred()
        vm.onAction(ItemAction.Edit.SetFlag("pinned", true))
        runCurrent()
        vm.onAction(ItemAction.Edit.RenameChoice("tags", "a", "Home"))
        runCurrent()
        assertTrue(fake.calls.none { it.startsWith("updateOption:") })
        letGo()
        assertEquals(1, fake.calls.count { it.startsWith("updateOption:") })
        assertFalse(vm.state.value.saving)
        vm.close()
    }

    @Test fun `saving never ends between two edits`() = runTest(dispatcher) {
        val vm = open()
        gate = CompletableDeferred()
        vm.onAction(ItemAction.Edit.SetFlag("pinned", true))
        vm.onAction(ItemAction.Edit.SetFlag("pinned", false))
        runCurrent()
        val read = CompletableDeferred<Unit>()
        fake.itemAnswer = {
            read.await()
            RepositoryResult.Content(stored)
        }
        letGo()
        assertTrue(vm.state.value.saving, "The item is not read again yet")
        // A read asked for meanwhile takes the place of the one after the write.
        vm.onAction(ItemAction.Refresh)
        gate = CompletableDeferred()
        read.complete(Unit)
        runCurrent()
        assertEquals(2, fake.updates.size)
        vm.onAction(ItemAction.Refresh)
        runCurrent()
        assertTrue(vm.state.value.saving, "A read in the middle of a write does not end it")
        letGo()
        assertFalse(vm.state.value.saving)
        vm.close()
    }

    @Test fun `an edit made before the item is read is written once it is`() = runTest(dispatcher) {
        fake.itemAnswer = { failure(FailureKind.UNAVAILABLE) }
        val vm = factory.itemViewModel("p1", "projects")
        vm.onAction(ItemAction.Edit.Rename("Beta"))
        assertTrue(vm.state.value.saving)
        runCurrent()
        assertEquals(ItemPhase.ERROR, vm.state.value.phase)
        assertFalse(vm.state.value.saving)
        // Another read that fails too does not drop it.
        vm.onAction(ItemAction.Refresh)
        runCurrent()
        assertEquals(ItemPhase.ERROR, vm.state.value.phase)
        assertNull(vm.state.value.writeFailure)

        fake.itemAnswer = { RepositoryResult.Content(stored) }
        vm.onAction(ItemAction.Retry)
        assertTrue(vm.state.value.saving)
        runCurrent()
        assertEquals(listOf(mapOf<String, FieldValue?>("name" to FieldValue.Text("Beta"))), written.map { it.second })
        assertFalse(vm.state.value.saving)
        vm.close()
    }

    @Test fun `two quick toggles both count and a refused one keeps the next going`() = runTest(dispatcher) {
        val vm = open()
        vm.onAction(ItemAction.Edit.ToggleChoice("tags", "b"))
        vm.onAction(ItemAction.Edit.ToggleChoice("tags", "a"))
        runCurrent()
        fun tags() = (stored.values["tags"] as? FieldValue.Choices)?.keys
        assertEquals(listOf("b"), tags())

        refusals += FailureKind.REJECTED
        vm.onAction(ItemAction.Edit.ToggleChoice("tags", "c"))
        vm.onAction(ItemAction.Edit.ToggleChoice("tags", "b"))
        runCurrent()
        assertNull(tags())
        assertEquals(ItemWriteFailure("tags", FailureKind.REJECTED), vm.state.value.writeFailure)

        vm.onAction(ItemAction.Edit.ToggleChoice("status", "done"))
        assertNull(vm.state.value.writeFailure, "The person's next edit clears the failure")
        runCurrent()
        assertEquals(FieldValue.Choices(listOf("done")), stored.values["status"])
        vm.close()
    }

    @Test fun `a typed value is written by the kind of its property and one that means none is not`() =
        runTest(dispatcher) {
            val vm = open()
            vm.onAction(ItemAction.Edit.SetText("budget", "1 200,5"))
            vm.onAction(ItemAction.Edit.SetText("budget", "a lot"))
            runCurrent()
            assertEquals(
                listOf(mapOf<String, FieldValue?>("budget" to FieldValue.Number(1200.5))),
                written.map { it.second },
            )
            assertFalse(vm.state.value.saving)
            vm.close()
        }

    @Test fun `an edit that means nothing does not take the place of one that waits`() = runTest(dispatcher) {
        val read = CompletableDeferred<Unit>()
        val vm = open(read)
        vm.onAction(ItemAction.Edit.SetText("budget", "1 200,5"))
        vm.onAction(ItemAction.Edit.SetText("budget", "a lot"))
        vm.onAction(ItemAction.Edit.Rename("Beta"))
        vm.onAction(ItemAction.Edit.Rename("Gamma"))
        vm.onAction(ItemAction.Edit.Rename(" "))
        read.complete(Unit)
        runCurrent()
        assertEquals(
            listOf<Map<String, FieldValue?>>(
                mapOf("budget" to FieldValue.Number(1200.5)),
                mapOf("name" to FieldValue.Text("Gamma")),
            ),
            written.map { it.second },
        )
        vm.close()
    }

    @Test fun `no edit is written over an item that could not be read after a write`() = runTest(dispatcher) {
        val vm = open()
        gate = CompletableDeferred()
        vm.onAction(ItemAction.Edit.ToggleChoice("tags", "b"))
        runCurrent()
        vm.onAction(ItemAction.Edit.ToggleChoice("tags", "a"))
        fake.itemAnswer = { failure(FailureKind.UNAVAILABLE) }
        letGo()
        assertEquals(1, fake.updates.size)
        assertEquals(ItemWriteFailure(null, FailureKind.UNAVAILABLE), vm.state.value.writeFailure)
        assertFalse(vm.state.value.saving)

        fake.itemAnswer = { RepositoryResult.Content(stored) }
        vm.onAction(ItemAction.Edit.ToggleChoice("tags", "a"))
        assertTrue(vm.state.value.saving)
        runCurrent()
        assertNull(vm.state.value.writeFailure, "The next edit clears the failure although it waits")
        assertEquals("v1", written.last().first, "The item is read again first")
        assertEquals(FieldValue.Choices(listOf("b")), stored.values["tags"])
        assertFalse(vm.state.value.saving)
        vm.close()
    }

    @Test fun `a relation is pointed at an item without its picker`() = runTest(dispatcher) {
        val vm = open()
        fake.calls.clear()
        vm.onAction(ItemAction.Edit.AddTarget("company", "c1"))
        vm.onAction(ItemAction.Edit.AddTarget("company", "c2"))
        runCurrent()
        val targets = fake.calls.filter { it.startsWith("set:") || it.startsWith("link:") }
        assertEquals(listOf("c1", "c2"), targets.map { it.substringAfterLast(':') })
        assertFalse(vm.state.value.saving)
        vm.close()
    }

    @Test fun `what waits goes with an item that is gone`() = runTest(dispatcher) {
        val vm = open()
        gate = CompletableDeferred()
        vm.onAction(ItemAction.Edit.SetFlag("pinned", true))
        runCurrent()
        vm.onAction(ItemAction.Edit.SetFlag("pinned", false))
        fake.itemAnswer = { failure(FailureKind.NOT_FOUND) }
        letGo()
        assertTrue(vm.state.value.deleted)
        assertFalse(vm.state.value.saving)
        assertEquals(1, fake.updates.size)
        vm.close()
    }
}
