package cz.alldots.app.presentation

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.Runnable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.coroutines.CoroutineContext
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

    @Test fun `a read replaced on the immediate main dispatcher is waited for and no read is left behind`() {
        val main = ImmediateMain()
        val scope = CoroutineScope(SupervisorJob() + main)
        val reads = mutableListOf<Pair<Job, CompletableDeferred<Unit>>>()
        fun replace() {
            reading?.cancel()
            val gate = CompletableDeferred<Unit>()
            val job = scope.launch { gate.await() }
            reads += job to gate
            reading = job
        }
        scope.launch { changes.reloadAfterReads({ reading }, ::replace) }
        replace()
        scope.launch { changes.emit(Unit) }
        main.runTurns()
        assertEquals(1, reads.size)
        replace()
        main.runTurns()
        assertEquals(2, reads.size)
        assertEquals(listOf(reading), reads.map { it.first }.filter { it.isActive })
        reads[1].second.complete(Unit)
        main.runTurns()
        assertEquals(3, reads.size)
        assertEquals(listOf(reading), reads.map { it.first }.filter { it.isActive })
        scope.cancel()
    }

    /** `Dispatchers.Main.immediate` on the main thread: what resumes runs at once, and a yield waits for a turn. */
    private class ImmediateMain : CoroutineDispatcher() {
        private val turns = ArrayDeque<Runnable>()

        override fun isDispatchNeeded(context: CoroutineContext) = false

        override fun dispatch(context: CoroutineContext, block: Runnable) {
            turns += block
        }

        fun runTurns() {
            while (true) (turns.removeFirstOrNull() ?: return).run()
        }
    }
}
