package cz.alldots.app.presentation

import androidx.lifecycle.ViewModelStore
import cz.alldots.app.core.InMemoryServerEnvironmentStorage
import cz.alldots.app.core.ServerEnvironment
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

@OptIn(ExperimentalCoroutinesApi::class)
class ServerEnvironmentViewModelTest : MainDispatcherTest() {
    private val storage = InMemoryServerEnvironmentStorage()

    private fun menu(auth: FakeAuthRepository) =
        factory(FakeRepository(catalog), auth, storage).serverEnvironmentViewModel()

    @Test fun `opens on the stored deployment and on production while none is stored`() = runTest(dispatcher) {
        val fresh = menu(FakeAuthRepository())
        assertEquals(ServerEnvironmentState(selected = ServerEnvironment.PRODUCTION), fresh.state.value)
        fresh.close()
        storage.save("development")
        val chosen = menu(FakeAuthRepository())
        assertEquals(ServerEnvironmentState(selected = ServerEnvironment.DEVELOPMENT), chosen.state.value)
        chosen.close()
    }

    @Test fun `picking another deployment keeps the choice and signs out`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val auth = FakeAuthRepository(signOutGate = gate)
        val vm = menu(auth)

        vm.onAction(ServerEnvironmentAction.Select(ServerEnvironment.DEVELOPMENT))
        runCurrent()
        assertEquals(
            ServerEnvironmentState(ServerEnvironmentPhase.SWITCHING, ServerEnvironment.DEVELOPMENT),
            vm.state.value,
        )
        assertEquals("development", storage.load())

        gate.complete(Unit)
        runCurrent()
        assertEquals(1, auth.signOuts)
        assertEquals("development", storage.load())
        assertEquals(ServerEnvironmentState(selected = ServerEnvironment.DEVELOPMENT), vm.state.value)

        vm.onAction(ServerEnvironmentAction.Select(ServerEnvironment.PRODUCTION))
        runCurrent()
        assertEquals(2, auth.signOuts)
        assertEquals("production", storage.load())
        assertEquals(ServerEnvironmentState(selected = ServerEnvironment.PRODUCTION), vm.state.value)
        vm.close()
    }

    @Test fun `picking the current deployment changes nothing`() = runTest(dispatcher) {
        val auth = FakeAuthRepository()
        val vm = menu(auth)
        vm.onAction(ServerEnvironmentAction.Select(ServerEnvironment.PRODUCTION))
        runCurrent()
        assertEquals(0, auth.signOuts)
        assertNull(storage.load())
        assertEquals(ServerEnvironmentState(selected = ServerEnvironment.PRODUCTION), vm.state.value)
        vm.close()
    }

    @Test fun `picks while a switch runs are ignored`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val auth = FakeAuthRepository(signOutGate = gate)
        val vm = menu(auth)
        vm.onAction(ServerEnvironmentAction.Select(ServerEnvironment.DEVELOPMENT))
        runCurrent()
        vm.onAction(ServerEnvironmentAction.Select(ServerEnvironment.PRODUCTION))
        gate.complete(Unit)
        runCurrent()
        assertEquals(1, auth.signOuts)
        assertEquals("development", storage.load())
        assertEquals(ServerEnvironmentState(selected = ServerEnvironment.DEVELOPMENT), vm.state.value)
        vm.close()
    }

    @Test fun `a closed menu ignores picks and publishes nothing while a running switch still ends`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val auth = FakeAuthRepository(signOutGate = gate)
        val vm = menu(auth)
        vm.onAction(ServerEnvironmentAction.Select(ServerEnvironment.DEVELOPMENT))
        runCurrent()
        vm.close()
        vm.close()
        gate.complete(Unit)
        runCurrent()
        vm.onAction(ServerEnvironmentAction.Select(ServerEnvironment.PRODUCTION))
        runCurrent()
        assertEquals(1, auth.signOuts)
        assertEquals("development", storage.load())
        assertEquals(
            ServerEnvironmentState(ServerEnvironmentPhase.SWITCHING, ServerEnvironment.DEVELOPMENT),
            vm.state.value,
        )
    }

    @Test fun `clearing the owning store ends it as close does`() = runTest(dispatcher) {
        val auth = FakeAuthRepository()
        val store = ViewModelStore()
        val vm = store.provide { menu(auth) }
        store.clear()
        vm.onAction(ServerEnvironmentAction.Select(ServerEnvironment.DEVELOPMENT))
        runCurrent()
        assertEquals(0, auth.signOuts)
        assertNull(storage.load())
    }
}
