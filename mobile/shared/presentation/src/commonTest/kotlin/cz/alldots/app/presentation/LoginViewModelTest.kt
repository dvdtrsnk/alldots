package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemoryServerEnvironmentStorage
import cz.alldots.app.core.ServerEnvironmentStorage
import cz.alldots.app.domain.AppleSignInCredential
import cz.alldots.app.domain.ExternalSignInOutcome
import cz.alldots.app.domain.ExternalSignInProvider
import cz.alldots.app.domain.ExternalSignInRefusal
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SessionStatus
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class LoginViewModelTest : MainDispatcherTest() {
    private fun login(
        auth: FakeAuthRepository,
        environments: ServerEnvironmentStorage = InMemoryServerEnvironmentStorage(),
    ): LoginViewModel = factory(FakeRepository(catalog), auth, environments).loginViewModel()

    private fun signIn(email: String = "a@b.cz", password: String = "secret") = LoginAction.SignIn(email, password)

    private val debugCode = LoginAction.SignIn("0000", "")

    @Test fun `starts editing`() = runTest(dispatcher) {
        val vm = login(FakeAuthRepository())
        assertEquals(LoginState(), vm.state.value)
        vm.close()
    }

    @Test fun `sign in sends the production server and trimmed address while it signs in`() = runTest(dispatcher) {
        val auth = FakeAuthRepository()
        val vm = login(auth)
        vm.onAction(signIn(email = " a@b.cz "))
        assertEquals(LoginPhase.SIGNING_IN, vm.state.value.phase)
        runCurrent()
        assertEquals(listOf(Triple("https://api.alldots.app", "a@b.cz", "secret")), auth.signIns)
        assertEquals(LoginState(), vm.state.value)
        vm.close()
    }

    @Test fun `every request goes to the deployment chosen at that moment`() = runTest(dispatcher) {
        val auth = FakeAuthRepository()
        val environments = InMemoryServerEnvironmentStorage().apply { save("development") }
        val vm = login(auth, environments)
        vm.onAction(signIn())
        runCurrent()
        vm.onAction(LoginAction.ForgotPassword("a@b.cz"))
        runCurrent()
        vm.onAction(LoginAction.SignInWith(LoginProvider.GOOGLE))
        runCurrent()
        vm.onAction(LoginAction.ProviderCancelled)
        environments.save("production")
        vm.onAction(LoginAction.SignInWith(LoginProvider.APPLE))
        runCurrent()
        assertEquals("https://api-dev.alldots.app", auth.signIns.single().first)
        assertEquals("https://api-dev.alldots.app", auth.resets.single().first)
        assertEquals("https://api-dev.alldots.app", auth.externalStarts.single().first)
        assertEquals(listOf("https://api.alldots.app"), auth.appleStarts)
        vm.close()
    }

    @Test fun `the fifth sign-in in a row with the debug code opens the debug menu once and nothing before`() =
        runTest(dispatcher) {
            val auth = FakeAuthRepository()
            val vm = login(auth)
            val effects = collectEffects(vm)
            repeat(4) {
                vm.onAction(debugCode)
                runCurrent()
                assertEquals(LoginState(), vm.state.value)
                assertTrue(effects.isEmpty(), "press ${it + 1}")
            }
            vm.onAction(debugCode)
            runCurrent()
            assertEquals(listOf<LoginEffect>(LoginEffect.OpenDebugMenu), effects)
            assertEquals(LoginState(), vm.state.value)
            repeat(4) { vm.onAction(debugCode) }
            runCurrent()
            assertEquals(1, effects.size, "the count starts over once the menu opened")
            vm.onAction(debugCode)
            runCurrent()
            assertEquals(listOf<LoginEffect>(LoginEffect.OpenDebugMenu, LoginEffect.OpenDebugMenu), effects)
            assertTrue(auth.signIns.isEmpty())
            vm.close()
        }

    @Test fun `the debug code keeps a shown failure as it is also when it opens the debug menu`() =
        runTest(dispatcher) {
            val vm = login(FakeAuthRepository(signInAnswer = unauthorized))
            val effects = collectEffects(vm)
            vm.onAction(signIn())
            runCurrent()
            val failed = LoginState(LoginPhase.FAILED, FailureKind.UNAUTHORIZED)
            repeat(4) { vm.onAction(debugCode) }
            runCurrent()
            assertEquals(failed, vm.state.value)
            assertTrue(effects.isEmpty())
            vm.onAction(debugCode)
            runCurrent()
            assertEquals(listOf<LoginEffect>(LoginEffect.OpenDebugMenu), effects)
            assertEquals(failed, vm.state.value)
            vm.close()
        }

    @Test fun `another e-mail in between starts the count over`() = runTest(dispatcher) {
        val interruptions = listOf<(LoginViewModel) -> Unit>(
            { it.onAction(signIn()) },
            { it.onAction(signIn(email = " 0000")) },
            { it.onAction(LoginAction.EmailEdited("000")) },
            { it.onAction(LoginAction.EmailEdited("")) },
        )
        for ((index, interrupt) in interruptions.withIndex()) {
            val vm = login(FakeAuthRepository())
            val effects = collectEffects(vm)
            repeat(4) { vm.onAction(debugCode) }
            interrupt(vm)
            runCurrent()
            repeat(4) { vm.onAction(debugCode) }
            runCurrent()
            assertTrue(effects.isEmpty(), "interruption $index")
            vm.onAction(debugCode)
            runCurrent()
            assertEquals(listOf<LoginEffect>(LoginEffect.OpenDebugMenu), effects, "interruption $index")
            vm.close()
        }
    }

    @Test fun `the e-mail edited to the debug code and a password edit keep the count`() = runTest(dispatcher) {
        val vm = login(FakeAuthRepository())
        val effects = collectEffects(vm)
        repeat(2) { vm.onAction(debugCode) }
        vm.onAction(LoginAction.EmailEdited("0000"))
        repeat(1) { vm.onAction(debugCode) }
        vm.onAction(LoginAction.Edited)
        vm.onAction(LoginAction.SignIn("0000", "anything"))
        vm.onAction(debugCode)
        runCurrent()
        assertEquals(listOf<LoginEffect>(LoginEffect.OpenDebugMenu), effects)
        vm.close()
    }

    @Test fun `an e-mail edit clears a failure as an edit does`() = runTest(dispatcher) {
        val vm = login(FakeAuthRepository(signInAnswer = unauthorized))
        vm.onAction(signIn())
        runCurrent()
        vm.onAction(LoginAction.EmailEdited("b@c.cz"))
        assertEquals(LoginState(), vm.state.value)
        vm.close()
    }

    @Test fun `an incomplete form is rejected without a request`() = runTest(dispatcher) {
        val auth = FakeAuthRepository()
        val vm = login(auth)
        vm.onAction(signIn(password = ""))
        runCurrent()
        assertEquals(LoginState(LoginPhase.FAILED, FailureKind.REJECTED), vm.state.value)
        assertTrue(auth.signIns.isEmpty())
        vm.close()
    }

    @Test fun `refused credentials fail as unauthorized and an edit clears the failure`() = runTest(dispatcher) {
        val vm = login(FakeAuthRepository(signInAnswer = unauthorized))
        vm.onAction(signIn())
        runCurrent()
        assertEquals(LoginState(LoginPhase.FAILED, FailureKind.UNAUTHORIZED), vm.state.value)
        vm.onAction(LoginAction.Edited)
        assertEquals(LoginState(), vm.state.value)
        vm.close()
    }

    @Test fun `requests while one runs are ignored and an edit does not clear the wait`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val auth = FakeAuthRepository(gate = gate)
        val vm = login(auth)
        vm.onAction(signIn())
        runCurrent()
        vm.onAction(signIn())
        vm.onAction(LoginAction.ForgotPassword("a@b.cz"))
        vm.onAction(LoginAction.Edited)
        assertEquals(LoginPhase.SIGNING_IN, vm.state.value.phase)
        gate.complete(Unit)
        runCurrent()
        assertEquals(1, auth.signIns.size)
        assertTrue(auth.resets.isEmpty())
        vm.close()
    }

    @Test fun `forgot password asks for a link and an edit withdraws the notice`() = runTest(dispatcher) {
        val auth = FakeAuthRepository()
        val vm = login(auth)
        vm.onAction(LoginAction.ForgotPassword(" a@b.cz "))
        runCurrent()
        assertEquals(listOf("https://api.alldots.app" to "a@b.cz"), auth.resets)
        assertEquals(LoginState(resetRequested = true), vm.state.value)
        vm.onAction(LoginAction.Edited)
        assertEquals(LoginState(), vm.state.value)
        vm.close()
    }

    @Test fun `forgot password without an address fails as rejected`() = runTest(dispatcher) {
        val vm = login(FakeAuthRepository())
        vm.onAction(LoginAction.ForgotPassword(""))
        runCurrent()
        assertEquals(LoginState(LoginPhase.FAILED, FailureKind.REJECTED), vm.state.value)
        vm.close()
    }

    @Test fun `an unreachable server fails a reset as unavailable`() = runTest(dispatcher) {
        val vm = login(FakeAuthRepository(resetAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)))
        vm.onAction(LoginAction.ForgotPassword("a@b.cz"))
        runCurrent()
        assertEquals(LoginState(LoginPhase.FAILED, FailureKind.UNAVAILABLE), vm.state.value)
        vm.close()
    }

    @Test fun `close cancels a running sign in and later actions are ignored`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val auth = FakeAuthRepository(gate = gate)
        val vm = login(auth)
        vm.onAction(signIn())
        runCurrent()
        vm.close()
        vm.close()
        gate.complete(Unit)
        runCurrent()
        vm.onAction(LoginAction.Edited)
        assertEquals(LoginPhase.SIGNING_IN, vm.state.value.phase)
    }

    private fun providerFailed(provider: LoginProvider, failure: ProviderSignInFailure) =
        LoginState(LoginPhase.FAILED, provider = provider, providerFailure = failure)

    private val returned = LoginAction.BrowserReturned("alldots://sign-in?handoff=code")
    private val authorized = LoginAction.AppleAuthorized("token", "code", "Jan", null)

    @Test fun `a Google sign-in starts at the production server and asks to open the provider once`() =
        runTest(dispatcher) {
            val auth = FakeAuthRepository()
            val vm = login(auth)
            val effects = collectEffects(vm)
            vm.onAction(LoginAction.SignInWith(LoginProvider.GOOGLE))
            assertEquals(LoginState(LoginPhase.SIGNING_IN, provider = LoginProvider.GOOGLE), vm.state.value)
            runCurrent()
            assertEquals(listOf("https://api.alldots.app" to ExternalSignInProvider.GOOGLE), auth.externalStarts)
            assertEquals(listOf<LoginEffect>(LoginEffect.OpenBrowser("https://provider.example/authorize")), effects)
            assertEquals(LoginPhase.SIGNING_IN, vm.state.value.phase)
            vm.close()
        }

    @Test fun `a Microsoft sign-in starts with Microsoft`() = runTest(dispatcher) {
        val auth = FakeAuthRepository()
        val vm = login(auth)
        vm.onAction(LoginAction.SignInWith(LoginProvider.MICROSOFT))
        runCurrent()
        assertEquals(ExternalSignInProvider.MICROSOFT, auth.externalStarts.single().second)
        vm.close()
    }

    @Test fun `the returned browser finishes the waiting sign-in once and signs in`() = runTest(dispatcher) {
        val auth = FakeAuthRepository()
        val vm = login(auth)
        vm.onAction(LoginAction.SignInWith(LoginProvider.GOOGLE))
        runCurrent()
        vm.onAction(returned)
        vm.onAction(returned)
        runCurrent()
        assertEquals(listOf(returned.callbackUrl), auth.externalFinishes.map { it.second })
        assertEquals(LoginState(), vm.state.value)
        assertIs<SessionStatus.SignedIn>(auth.status.value)
        vm.close()
    }

    @Test fun `a report without a waiting sign-in is ignored`() = runTest(dispatcher) {
        val auth = FakeAuthRepository()
        val vm = login(auth)
        vm.onAction(returned)
        vm.onAction(authorized)
        vm.onAction(LoginAction.ProviderFailed)
        runCurrent()
        assertTrue(auth.externalFinishes.isEmpty())
        assertTrue(auth.appleFinishes.isEmpty())
        assertEquals(LoginState(), vm.state.value)
        vm.close()
    }

    @Test fun `an Apple sign-in asks for the sheet with the nonce and sends what it answered`() = runTest(dispatcher) {
        val auth = FakeAuthRepository()
        val vm = login(auth)
        val effects = collectEffects(vm)
        vm.onAction(LoginAction.SignInWith(LoginProvider.APPLE))
        runCurrent()
        assertEquals(listOf("https://api.alldots.app"), auth.appleStarts)
        assertTrue(auth.externalStarts.isEmpty())
        assertEquals(listOf<LoginEffect>(LoginEffect.AskApple("nonce")), effects)
        vm.onAction(returned)
        vm.onAction(authorized)
        runCurrent()
        assertTrue(auth.externalFinishes.isEmpty())
        val (start, credential) = auth.appleFinishes.single()
        assertEquals("state", start.state)
        assertEquals(AppleSignInCredential("token", "code", "Jan", null), credential)
        assertEquals(LoginState(), vm.state.value)
        vm.close()
    }

    @Test fun `a browser answer does not finish an Apple sign-in nor the reverse`() = runTest(dispatcher) {
        val auth = FakeAuthRepository()
        val vm = login(auth)
        vm.onAction(LoginAction.SignInWith(LoginProvider.GOOGLE))
        runCurrent()
        vm.onAction(authorized)
        runCurrent()
        assertTrue(auth.appleFinishes.isEmpty())
        assertEquals(LoginPhase.SIGNING_IN, vm.state.value.phase)
        vm.close()
    }

    @Test fun `closing the provider returns to the form without a notice`() = runTest(dispatcher) {
        val vm = login(FakeAuthRepository())
        vm.onAction(LoginAction.SignInWith(LoginProvider.APPLE))
        runCurrent()
        vm.onAction(LoginAction.ProviderCancelled)
        assertEquals(LoginState(), vm.state.value)
        vm.close()
    }

    @Test fun `a provider that failed on its own is a failed sign-in with it`() = runTest(dispatcher) {
        val vm = login(FakeAuthRepository())
        vm.onAction(LoginAction.SignInWith(LoginProvider.MICROSOFT))
        runCurrent()
        vm.onAction(LoginAction.ProviderFailed)
        assertEquals(providerFailed(LoginProvider.MICROSOFT, ProviderSignInFailure.FAILED), vm.state.value)
        vm.close()
    }

    @Test fun `each refusal of the server is its own state`() = runTest(dispatcher) {
        val expected = mapOf(
            ExternalSignInRefusal.CANCELLED to LoginState(),
            ExternalSignInRefusal.NOT_LINKED to providerFailed(LoginProvider.GOOGLE, ProviderSignInFailure.NOT_LINKED),
            ExternalSignInRefusal.FAILED to providerFailed(LoginProvider.GOOGLE, ProviderSignInFailure.FAILED),
        )
        for ((refusal, state) in expected) {
            val vm = login(
                FakeAuthRepository(
                    finishAnswer = RepositoryResult.Content(ExternalSignInOutcome.Refused(refusal)),
                ),
            )
            vm.onAction(LoginAction.SignInWith(LoginProvider.GOOGLE))
            runCurrent()
            vm.onAction(returned)
            runCurrent()
            assertEquals(state, vm.state.value, refusal.name)
            vm.close()
        }
    }

    @Test fun `a finish that could not reach the server is unavailable and another failure failed`() =
        runTest(dispatcher) {
            val expected = mapOf(
                FailureKind.UNAVAILABLE to ProviderSignInFailure.UNAVAILABLE,
                FailureKind.INVALID_DATA to ProviderSignInFailure.FAILED,
            )
            for ((kind, failure) in expected) {
                val vm = login(FakeAuthRepository(finishAnswer = RepositoryResult.Failure(kind)))
                vm.onAction(LoginAction.SignInWith(LoginProvider.APPLE))
                runCurrent()
                vm.onAction(authorized)
                runCurrent()
                assertEquals(providerFailed(LoginProvider.APPLE, failure), vm.state.value, kind.name)
                vm.close()
            }
        }

    @Test fun `a start the server cannot serve is unavailable and opens nothing`() = runTest(dispatcher) {
        val vm = login(FakeAuthRepository(externalStartAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)))
        val effects = collectEffects(vm)
        vm.onAction(LoginAction.SignInWith(LoginProvider.GOOGLE))
        runCurrent()
        assertEquals(providerFailed(LoginProvider.GOOGLE, ProviderSignInFailure.UNAVAILABLE), vm.state.value)
        assertTrue(effects.isEmpty())
        vm.close()
    }

    @Test fun `a start that throws is a failed sign-in`() = runTest(dispatcher) {
        val vm = login(FakeAuthRepository(startError = IllegalStateException("no random")))
        vm.onAction(LoginAction.SignInWith(LoginProvider.APPLE))
        runCurrent()
        assertEquals(providerFailed(LoginProvider.APPLE, ProviderSignInFailure.FAILED), vm.state.value)
        vm.close()
    }

    @Test fun `requests while a provider sign-in waits are ignored`() = runTest(dispatcher) {
        val auth = FakeAuthRepository()
        val vm = login(auth)
        vm.onAction(LoginAction.SignInWith(LoginProvider.GOOGLE))
        runCurrent()
        vm.onAction(LoginAction.SignInWith(LoginProvider.APPLE))
        vm.onAction(signIn())
        vm.onAction(LoginAction.Edited)
        runCurrent()
        assertTrue(auth.appleStarts.isEmpty())
        assertTrue(auth.signIns.isEmpty())
        assertEquals(LoginState(LoginPhase.SIGNING_IN, provider = LoginProvider.GOOGLE), vm.state.value)
        vm.close()
    }

    @Test fun `close during a provider start emits nothing and ignores the report`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val auth = FakeAuthRepository(gate = gate)
        val vm = login(auth)
        val effects = collectEffects(vm)
        vm.onAction(LoginAction.SignInWith(LoginProvider.GOOGLE))
        runCurrent()
        vm.close()
        gate.complete(Unit)
        runCurrent()
        vm.onAction(returned)
        runCurrent()
        assertTrue(effects.isEmpty())
        assertTrue(auth.externalFinishes.isEmpty())
    }

    @Test fun `close during a finish publishes nothing`() = runTest(dispatcher) {
        val finishGate = CompletableDeferred<Unit>()
        val vm = login(
            FakeAuthRepository(
                finishGate = finishGate,
                finishAnswer = RepositoryResult.Content(ExternalSignInOutcome.Refused(ExternalSignInRefusal.FAILED)),
            ),
        )
        vm.onAction(LoginAction.SignInWith(LoginProvider.GOOGLE))
        runCurrent()
        vm.onAction(returned)
        runCurrent()
        vm.close()
        finishGate.complete(Unit)
        runCurrent()
        assertEquals(LoginState(LoginPhase.SIGNING_IN, provider = LoginProvider.GOOGLE), vm.state.value)
    }
}
