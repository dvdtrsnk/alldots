package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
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
        auth: FakeAuthRepository
    ): LoginViewModel = factory(FakeRepository(catalog), auth).loginViewModel()

    private fun signIn(server: String = "alldots.example", email: String = "a@b.cz", password: String = "secret") =
        LoginAction.SignIn(server, email, password)

    @Test fun `starts editing`() = runTest(dispatcher) {
        val vm = login(FakeAuthRepository())
        assertEquals(LoginState(), vm.state.value)
        vm.close()
    }

    @Test fun `sign in sends the normalized server and trimmed address while it signs in`() = runTest(dispatcher) {
        val auth = FakeAuthRepository()
        val vm = login(auth)
        vm.onAction(signIn(email = " a@b.cz "))
        assertEquals(LoginPhase.SIGNING_IN, vm.state.value.phase)
        runCurrent()
        assertEquals(listOf(Triple("https://alldots.example", "a@b.cz", "secret")), auth.signIns)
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
        vm.onAction(LoginAction.ForgotPassword("alldots.example", "a@b.cz"))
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
        vm.onAction(LoginAction.ForgotPassword("alldots.example", " a@b.cz "))
        runCurrent()
        assertEquals(listOf("https://alldots.example" to "a@b.cz"), auth.resets)
        assertEquals(LoginState(resetRequested = true), vm.state.value)
        vm.onAction(LoginAction.Edited)
        assertEquals(LoginState(), vm.state.value)
        vm.close()
    }

    @Test fun `forgot password without an address fails as rejected`() = runTest(dispatcher) {
        val vm = login(FakeAuthRepository())
        vm.onAction(LoginAction.ForgotPassword("alldots.example", ""))
        runCurrent()
        assertEquals(LoginState(LoginPhase.FAILED, FailureKind.REJECTED), vm.state.value)
        vm.close()
    }

    @Test fun `an unreachable server fails a reset as unavailable`() = runTest(dispatcher) {
        val vm = login(FakeAuthRepository(resetAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)))
        vm.onAction(LoginAction.ForgotPassword("alldots.example", "a@b.cz"))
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

    @Test fun `a Google sign-in starts at the normalized server and asks to open the provider once`() =
        runTest(dispatcher) {
            val auth = FakeAuthRepository()
            val vm = login(auth)
            val effects = collectEffects(vm)
            vm.onAction(LoginAction.SignInWith("alldots.example", LoginProvider.GOOGLE))
            assertEquals(LoginState(LoginPhase.SIGNING_IN, provider = LoginProvider.GOOGLE), vm.state.value)
            runCurrent()
            assertEquals(listOf("https://alldots.example" to ExternalSignInProvider.GOOGLE), auth.externalStarts)
            assertEquals(listOf<LoginEffect>(LoginEffect.OpenBrowser("https://provider.example/authorize")), effects)
            assertEquals(LoginPhase.SIGNING_IN, vm.state.value.phase)
            vm.close()
        }

    @Test fun `a Microsoft sign-in starts with Microsoft`() = runTest(dispatcher) {
        val auth = FakeAuthRepository()
        val vm = login(auth)
        vm.onAction(LoginAction.SignInWith("alldots.example", LoginProvider.MICROSOFT))
        runCurrent()
        assertEquals(ExternalSignInProvider.MICROSOFT, auth.externalStarts.single().second)
        vm.close()
    }

    @Test fun `the returned browser finishes the waiting sign-in once and signs in`() = runTest(dispatcher) {
        val auth = FakeAuthRepository()
        val vm = login(auth)
        vm.onAction(LoginAction.SignInWith("alldots.example", LoginProvider.GOOGLE))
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
        vm.onAction(LoginAction.SignInWith("alldots.example", LoginProvider.APPLE))
        runCurrent()
        assertEquals(listOf("https://alldots.example"), auth.appleStarts)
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
        vm.onAction(LoginAction.SignInWith("alldots.example", LoginProvider.GOOGLE))
        runCurrent()
        vm.onAction(authorized)
        runCurrent()
        assertTrue(auth.appleFinishes.isEmpty())
        assertEquals(LoginPhase.SIGNING_IN, vm.state.value.phase)
        vm.close()
    }

    @Test fun `closing the provider returns to the form without a notice`() = runTest(dispatcher) {
        val vm = login(FakeAuthRepository())
        vm.onAction(LoginAction.SignInWith("alldots.example", LoginProvider.APPLE))
        runCurrent()
        vm.onAction(LoginAction.ProviderCancelled)
        assertEquals(LoginState(), vm.state.value)
        vm.close()
    }

    @Test fun `a provider that failed on its own is a failed sign-in with it`() = runTest(dispatcher) {
        val vm = login(FakeAuthRepository())
        vm.onAction(LoginAction.SignInWith("alldots.example", LoginProvider.MICROSOFT))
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
            vm.onAction(LoginAction.SignInWith("alldots.example", LoginProvider.GOOGLE))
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
                vm.onAction(LoginAction.SignInWith("alldots.example", LoginProvider.APPLE))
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
        vm.onAction(LoginAction.SignInWith("alldots.example", LoginProvider.GOOGLE))
        runCurrent()
        assertEquals(providerFailed(LoginProvider.GOOGLE, ProviderSignInFailure.UNAVAILABLE), vm.state.value)
        assertTrue(effects.isEmpty())
        vm.close()
    }

    @Test fun `a start without a server fails as no server before any request`() = runTest(dispatcher) {
        val auth = FakeAuthRepository()
        val vm = login(auth)
        vm.onAction(LoginAction.SignInWith(" ", LoginProvider.GOOGLE))
        runCurrent()
        assertEquals(providerFailed(LoginProvider.GOOGLE, ProviderSignInFailure.NO_SERVER), vm.state.value)
        assertTrue(auth.externalStarts.isEmpty())
        vm.close()
    }

    @Test fun `a start that throws is a failed sign-in`() = runTest(dispatcher) {
        val vm = login(FakeAuthRepository(startError = IllegalStateException("no random")))
        vm.onAction(LoginAction.SignInWith("alldots.example", LoginProvider.APPLE))
        runCurrent()
        assertEquals(providerFailed(LoginProvider.APPLE, ProviderSignInFailure.FAILED), vm.state.value)
        vm.close()
    }

    @Test fun `requests while a provider sign-in waits are ignored`() = runTest(dispatcher) {
        val auth = FakeAuthRepository()
        val vm = login(auth)
        vm.onAction(LoginAction.SignInWith("alldots.example", LoginProvider.GOOGLE))
        runCurrent()
        vm.onAction(LoginAction.SignInWith("alldots.example", LoginProvider.APPLE))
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
        vm.onAction(LoginAction.SignInWith("alldots.example", LoginProvider.GOOGLE))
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
        vm.onAction(LoginAction.SignInWith("alldots.example", LoginProvider.GOOGLE))
        runCurrent()
        vm.onAction(returned)
        runCurrent()
        vm.close()
        finishGate.complete(Unit)
        runCurrent()
        assertEquals(LoginState(LoginPhase.SIGNING_IN, provider = LoginProvider.GOOGLE), vm.state.value)
    }
}
