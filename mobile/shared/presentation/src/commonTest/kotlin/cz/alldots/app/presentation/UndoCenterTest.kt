package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.FollowsMovedItemsKey
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

@OptIn(ExperimentalCoroutinesApi::class)
class UndoCenterTest : MainDispatcherTest() {
    private val center = UndoCenter { TestDevice.signedIn }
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

    @Test fun `each step runs in a coroutine that follows moved items`() = runTest(dispatcher) {
        val followed = mutableListOf<Boolean>()
        val step: UndoWrite = {
            followed += currentCoroutineContext()[FollowsMovedItemsKey] != null
            RepositoryResult.Content(Unit)
        }
        center.record(UndoKind.EDIT_TASK, undo = step, redo = step)

        center.undo()
        runCurrent()
        center.redo()
        runCurrent()

        assertEquals(listOf(true, true), followed)
    }

    @Test fun `a step whose item is gone is dropped and one without a connection is kept`() = runTest(dispatcher) {
        val failures = mutableListOf<FailureKind>()
        backgroundScope.launch { center.failed.collect { failures += it } }
        for (kind in listOf(FailureKind.NOT_FOUND, FailureKind.UNAVAILABLE)) {
            ran.clear()
            center.clear()
            val failing = write("$kind", RepositoryResult.Failure(kind))
            center.record(UndoKind.EDIT_TASK, undo = failing, redo = write("redo"))
            center.undo()
            runCurrent()
            center.undo()
            runCurrent()
            assertEquals(if (kind == FailureKind.NOT_FOUND) 1 else 2, ran.size, "$kind")
        }
        assertEquals(listOf(FailureKind.NOT_FOUND, FailureKind.UNAVAILABLE, FailureKind.UNAVAILABLE), failures)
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

    @Test fun `only the steps of the account signed in are made wherever they lie`() = runTest(dispatcher) {
        val failures = mutableListOf<FailureKind>()
        backgroundScope.launch { center.failed.collect { failures += it } }
        for (account in listOf("me", "other", "me", "other", "me")) {
            TestDevice.signedIn = account
            center.record(UndoKind.EDIT_TASK, undo = write("undo of $account"), redo = write("redo of $account"))
        }
        TestDevice.signedIn = "other"
        repeat(3) { center.undo() }
        runCurrent()
        assertEquals(List(2) { "undo of other" }, ran)

        ran.clear()
        repeat(3) { center.redo() }
        runCurrent()
        assertEquals(List(2) { "redo of other" }, ran)
        assertEquals(emptyList(), failures)
    }

    @Test fun `a step under way as the account changes is dropped unsaid and nobody gets it again`() =
        runTest(dispatcher) {
            val told = mutableListOf<FailureKind>()
            backgroundScope.launch { center.failed.collect { told += it } }
            val answers: List<RepositoryResult<Unit>> = listOf(
                RepositoryResult.Content(Unit),
                RepositoryResult.Failure(FailureKind.UNAUTHORIZED),
                RepositoryResult.Failure(FailureKind.UNAVAILABLE),
            )
            for (answer in answers) {
                TestDevice.signedIn = "me"
                val gate = CompletableDeferred<Unit>()
                val held: UndoWrite = {
                    ran += "held"
                    gate.await()
                    answer
                }
                center.record(UndoKind.EDIT_TASK, undo = held, redo = held)
                center.undo()
                runCurrent()
                TestDevice.signedIn = "other"
                gate.complete(Unit)
                runCurrent()
                for (account in listOf("other", "me")) {
                    TestDevice.signedIn = account
                    center.undo()
                    center.redo()
                    runCurrent()
                }
                assertEquals(listOf("held"), ran, "$answer")
                ran.clear()
            }
            assertEquals(emptyList(), told)
            assertEquals(0L, center.replays.value)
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
