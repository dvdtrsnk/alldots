package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

@OptIn(ExperimentalCoroutinesApi::class)
class UndoCenterTest : MainDispatcherTest() {
    private val center = UndoCenter()
    private val ran = mutableListOf<String>()

    private fun write(name: String, answer: RepositoryResult<Unit> = RepositoryResult.Content(Unit)): UndoWrite = {
        ran += name
        answer
    }

    @Test fun `a change stored while an undo runs ends the redo of that undo`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val held: UndoWrite = {
            gate.await()
            ran += "undo"
            RepositoryResult.Content(Unit)
        }
        center.record(UndoKind.EDIT_TASK, undo = held, redo = write("redo"))
        center.undo()
        runCurrent()

        center.record(UndoKind.EDIT_TASK, undo = write("newer undo"), redo = write("newer redo"))
        gate.complete(Unit)
        runCurrent()
        center.redo()
        runCurrent()

        assertEquals(listOf("undo"), ran)
    }

    @Test fun `only an undo or redo that wrote makes screens read again`() = runTest(dispatcher) {
        val refused = write("rejected", RepositoryResult.Failure(FailureKind.REJECTED))
        center.record(UndoKind.EDIT_TASK, undo = refused, redo = write("redo"))
        center.record(UndoKind.EDIT_TASK, undo = write("undo"), redo = write("redo"))

        center.undo()
        runCurrent()
        assertEquals(1L, center.replays.value)
        center.undo()
        runCurrent()

        assertEquals(1L, center.replays.value)
        assertEquals(listOf("undo", "rejected"), ran)
    }

    @Test fun `a cleared center takes back nothing even what was being taken back`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val held: UndoWrite = {
            gate.await()
            RepositoryResult.Content(Unit)
        }
        center.record(UndoKind.EDIT_TASK, undo = write("older"), redo = write("redo"))
        center.record(UndoKind.EDIT_TASK, undo = held, redo = write("redo"))
        center.undo()
        runCurrent()

        center.clear()
        gate.complete(Unit)
        runCurrent()
        center.undo()
        center.redo()
        runCurrent()

        assertEquals(emptyList(), ran)
    }
}
