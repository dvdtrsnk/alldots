package cz.alldots.app.presentation

import androidx.lifecycle.ViewModelStore
import cz.alldots.app.core.AppModuleKey
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** Counts actions in its state and echoes each action as an effect. */
private class EchoViewModel : ScreenViewModel<Int, String, String>(0) {
    override fun onAction(action: String) {
        update { it + 1 }
        emit(action)
    }
}

/** Shows [shown] as its state, and ends itself when [module] is switched off or when it is told to. */
private class FinishingViewModel(
    switchedOff: Flow<Set<AppModuleKey>>,
    module: AppModuleKey?,
) : ScreenViewModel<String, String, String>("shown") {
    init {
        finishWhenSwitchedOff(switchedOff, { module }, last = "gone", farewell = "bye")
    }

    override fun onAction(action: String) {
        if (isClosed) return
        finish(last = action, farewell = "bye")
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class ScreenViewModelTest : MainDispatcherTest() {
    @Test fun `state starts with the initial value and holds the latest update`() = runTest(dispatcher) {
        val vm = EchoViewModel()
        assertEquals(0, vm.state.value)
        vm.onAction("a")
        vm.onAction("b")
        assertEquals(2, vm.state.value)
        vm.close()
    }

    @Test fun `effects sent before collection are buffered and delivered once in order`() = runTest(dispatcher) {
        val vm = EchoViewModel()
        vm.onAction("a")
        vm.onAction("b")
        val first = mutableListOf<String>()
        val firstCollector = launch { vm.effects.collect { first += it } }
        runCurrent()
        firstCollector.cancel()
        val second = mutableListOf<String>()
        val secondCollector = launch { vm.effects.collect { second += it } }
        runCurrent()
        assertEquals(listOf("a", "b"), first)
        assertEquals(emptyList(), second)
        secondCollector.cancel()
        vm.close()
    }

    @Test fun `each effect reaches only one of several collectors`() = runTest(dispatcher) {
        val vm = EchoViewModel()
        val received = mutableListOf<String>()
        val collectors = List(2) { launch { vm.effects.collect { received += it } } }
        runCurrent()
        vm.onAction("a")
        vm.onAction("b")
        runCurrent()
        assertEquals(listOf("a", "b"), received.sorted())
        collectors.forEach { it.cancel() }
        vm.close()
    }

    @Test fun `close is idempotent and ends the effect stream but keeps the last state`() = runTest(dispatcher) {
        val vm = EchoViewModel()
        vm.onAction("a")
        val collected = mutableListOf<String>()
        val collector = launch { collected += vm.effects.toList() }
        runCurrent()
        assertFalse(vm.isClosed)
        vm.close()
        vm.close()
        runCurrent()
        assertTrue(vm.isClosed)
        assertTrue(collector.isCompleted)
        assertEquals(listOf("a"), collected)
        assertEquals(1, vm.state.value)
    }

    @Test fun `effects emitted before close are still delivered and later ones are dropped`() = runTest(dispatcher) {
        val vm = EchoViewModel()
        vm.onAction("early")
        vm.close()
        vm.onAction("late")
        assertEquals(listOf("early"), vm.effects.toList())
    }

    @Test fun `clearing the owning store ends the ViewModel as close does`() = runTest(dispatcher) {
        val store = ViewModelStore()
        val vm = store.provide { EchoViewModel() }
        vm.onAction("a")
        val collected = mutableListOf<String>()
        val collector = launch { collected += vm.effects.toList() }
        runCurrent()
        vm.onAction("b")
        assertFalse(vm.isClosed)
        store.clear()
        runCurrent()
        assertTrue(vm.isClosed)
        assertTrue(collector.isCompleted)
        assertEquals(listOf("a", "b"), collected)
        assertEquals(2, vm.state.value)
        vm.onAction("late")
        assertEquals(emptyList(), vm.effects.toList())
    }

    @Test fun `effects emitted before clearing are still delivered`() = runTest(dispatcher) {
        val store = ViewModelStore()
        val vm = store.provide { EchoViewModel() }
        vm.onAction("early")
        store.clear()
        assertEquals(listOf("early"), vm.effects.toList())
    }
    @Test fun `finishing shows the last state and hands the farewell to a later collector and closes`() =
        runTest(dispatcher) {
            val vm = FinishingViewModel(SwitchedOff().flow, AppModuleKey.BOOKS)
            vm.onAction("over")
            vm.onAction("again")
            assertTrue(vm.isClosed)
            assertEquals("over", vm.state.value)
            val received = mutableListOf<String>()
            val collector = launch { received += vm.effects.toList() }
            runCurrent()
            assertTrue(collector.isCompleted)
            assertEquals(listOf("bye"), received)
        }

    @Test fun `a screen finishes once when its app module is reported switched off and not for another`() =
        runTest(dispatcher) {
            val switched = SwitchedOff()
            val vm = FinishingViewModel(switched.flow, AppModuleKey.BOOKS)
            val unrelated = FinishingViewModel(switched.flow, null)
            runCurrent()
            switched.switchOff(AppModuleKey.MOVIES)
            runCurrent()
            assertFalse(vm.isClosed)
            switched.switchOff(AppModuleKey.BOOKS)
            runCurrent()
            switched.switchOn(AppModuleKey.BOOKS)
            switched.switchOff(AppModuleKey.BOOKS)
            runCurrent()
            assertEquals("gone", vm.state.value)
            assertEquals(listOf("bye"), vm.effects.toList())
            assertFalse(unrelated.isClosed)
            assertEquals("shown", unrelated.state.value)
            unrelated.close()
        }
}
