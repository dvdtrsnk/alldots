package cz.alldots.app.presentation

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

@OptIn(ExperimentalCoroutinesApi::class)
class ReloadOnChangesTest {
    private val changes = MutableSharedFlow<Unit>()
    private val gates = mutableListOf<CompletableDeferred<Unit>>()
    private val answered = mutableListOf<Int>()
    private var reading: Job? = null

    /** A load as the screens have it: it replaces the one under way. */
    private fun TestScope.load() {
        reading?.cancel()
        val gate = CompletableDeferred<Unit>()
        gates += gate
        val number = gates.size
        reading = backgroundScope.launch {
            gate.await()
            answered += number
        }
    }

    private fun TestScope.follow() {
        backgroundScope.launch { changes.reloadAfterReads({ reading }) { load() } }
        runCurrent()
    }

    private suspend fun TestScope.change() {
        changes.emit(Unit)
        runCurrent()
    }

    private fun TestScope.answer(number: Int) {
        gates[number - 1].complete(Unit)
        runCurrent()
    }

    @Test fun `a change reloads at once when nothing is read`() = runTest {
        follow()
        change()
        assertEquals(1, gates.size)
    }

    @Test fun `the changes during a read let it answer and are followed by one reload together`() = runTest {
        follow()
        load()
        repeat(5) { change() }
        assertEquals(1, gates.size)
        answer(1)
        assertEquals(listOf(1), answered)
        assertEquals(2, gates.size)
        answer(2)
        assertEquals(listOf(1, 2), answered)
        assertEquals(2, gates.size)
    }

    @Test fun `a change waits for the read that took the place of the one it waited for`() = runTest {
        follow()
        load()
        change()
        load()
        runCurrent()
        assertEquals(2, gates.size)
        answer(2)
        assertEquals(listOf(2), answered)
        assertEquals(3, gates.size)
    }
}
