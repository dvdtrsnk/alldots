package cz.alldots.app.presentation

import androidx.lifecycle.ViewModelStore
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.AccountDevice
import cz.alldots.app.domain.AccountRepository
import cz.alldots.app.domain.AccountSummary
import cz.alldots.app.domain.AccountTrashRepository
import cz.alldots.app.domain.OfflineStatus
import cz.alldots.app.domain.OfflineStatusSource
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SessionStatus
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val SUMMARY = AccountSummary(4, 2, 1, 7, 2, 3, 24.12)
private val FIGURES = ProfileFigures(4, 2, 1, 9, 3, 24.12)

/** The account calls of the profile; each call takes its next scripted step. */
private class ScriptedProfileAccount(
    summary: List<ScriptedStep<AccountSummary>> = listOf({ RepositoryResult.Content(SUMMARY) }),
    locale: List<ScriptedStep<Unit>> = listOf({ RepositoryResult.Content(Unit) }),
) : AccountRepository {
    val summaries = CallScript(summary)
    val locales = CallScript(locale)
    val asked = mutableListOf<String>()

    override suspend fun summary() = summaries.next()

    override suspend fun devices(): RepositoryResult<List<AccountDevice>> = error("not used")

    override suspend fun revokeDevice(deviceId: String): RepositoryResult<Unit> = error("not used")

    override suspend fun revokeOtherDevices(): RepositoryResult<Unit> = error("not used")

    override suspend fun changeLocale(locale: String): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        asked += locale
        return locales.next()
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class ProfileViewModelTest : MainDispatcherTest() {
    private val signedIn = SessionStatus.SignedIn(testSession)

    private fun viewModel(
        account: ScriptedProfileAccount,
        auth: FakeAuthRepository = FakeAuthRepository(initial = signedIn),
        changes: Flow<Unit> = emptyFlow(),
    ) = accountFactory(account, auth, changes).profileViewModel()

    @Test fun `starts with who is signed in and publishes the figures of the summary`() = runTest(dispatcher) {
        val vm = viewModel(ScriptedProfileAccount())
        assertEquals(
            ProfileState(
                email = "a@b.cz",
                serverUrl = "https://s.example",
                locale = "cs",
                locales = listOf("cs", "en"),
            ),
            vm.state.value,
        )
        runCurrent()
        assertEquals(ProfilePhase.CONTENT, vm.state.value.phase)
        assertEquals(FIGURES, vm.state.value.figures)
        vm.close()
    }

    @Test fun `the changes a sign-out would delete are counted and the captures are not`() = runTest(dispatcher) {
        val status = MutableStateFlow(OfflineStatus(offline = true, waiting = 1, failed = 0, lostOnSignOut = 2))
        val source = object : OfflineStatusSource {
            override val status = status
            override suspend fun forgetFailures() = Unit
            override suspend fun retry(id: String) = Unit
            override suspend fun discard(id: String) = Unit
        }
        val vm = accountFactory(ScriptedProfileAccount(), FakeAuthRepository(initial = signedIn), offline = source)
            .profileViewModel()
        runCurrent()
        assertEquals(2, vm.state.value.unsentChanges)
        // A capture waits, which stays on the device.
        status.value = status.value.copy(waiting = 2)
        runCurrent()
        assertEquals(2, vm.state.value.unsentChanges)
        status.value = OfflineStatus(offline = false, waiting = 1, failed = 0)
        runCurrent()
        assertEquals(0, vm.state.value.unsentChanges)
        vm.close()
    }

    @Test fun `the identity names the account by its display name when it has one`() = runTest(dispatcher) {
        val named = testSession.copy(user = testSession.user.copy(displayName = "Jana Dvořák"))
        val vm = viewModel(ScriptedProfileAccount(), FakeAuthRepository(initial = SessionStatus.SignedIn(named)))
        assertEquals("Jana Dvořák", vm.state.value.name)
        assertEquals("a@b.cz", vm.state.value.email)
        vm.close()
    }

    @Test fun `without a session there is no identity and nothing to send`() = runTest(dispatcher) {
        val auth = FakeAuthRepository()
        val vm = viewModel(ScriptedProfileAccount(), auth)
        runCurrent()
        assertNull(vm.state.value.email)
        vm.onAction(ProfileAction.RequestPasswordReset)
        runCurrent()
        assertEquals(ProfileResetPhase.IDLE, vm.state.value.resetPhase)
        assertTrue(auth.resets.isEmpty())
        vm.close()
    }

    @Test fun `a failed summary keeps the identity and retry recovers`() = runTest(dispatcher) {
        val account = ScriptedProfileAccount(
            summary = listOf(
                { RepositoryResult.Failure(FailureKind.UNAVAILABLE) },
                { RepositoryResult.Content(SUMMARY) },
            ),
        )
        val vm = viewModel(account)
        runCurrent()
        assertEquals(ProfilePhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)
        assertEquals("a@b.cz", vm.state.value.email)
        vm.onAction(ProfileAction.Retry)
        assertEquals(ProfilePhase.LOADING, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        runCurrent()
        assertEquals(FIGURES, vm.state.value.figures)
        assertEquals(2, account.summaries.calls)
        vm.close()
    }

    @Test fun `an unexpected exception is an error without a kind`() = runTest(dispatcher) {
        val vm = viewModel(ScriptedProfileAccount(summary = listOf(crashes())))
        runCurrent()
        assertEquals(ProfilePhase.ERROR, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `a newer load cancels the one before and an answer that comes late is not published`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val account = ScriptedProfileAccount(
                summary = listOf(
                    answersLate(gate, RepositoryResult.Content(SUMMARY.copy(problemCount = 99))),
                    { RepositoryResult.Content(SUMMARY) },
                ),
            )
            val vm = viewModel(account)
            runCurrent()
            vm.onAction(ProfileAction.Retry)
            runCurrent()
            gate.complete(Unit)
            runCurrent()
            assertEquals(3, vm.state.value.figures?.problemCount)
            vm.close()
        }

    @Test fun `the number of deleted things adds what the shared projects hold`() = runTest(dispatcher) {
        val trash = object : AccountTrashRepository by AccountUnusedTrash {
            override suspend fun sharedCount() = 7
        }
        val vm = accountFactory(ScriptedProfileAccount(), FakeAuthRepository(initial = signedIn), trash = trash)
            .profileViewModel()
        runCurrent()

        assertEquals(FIGURES.trashCount + 7, vm.state.value.figures?.trashCount)
        vm.close()
    }

    @Test fun `a change of a shared tenant counts the deleted things again`() = runTest(dispatcher) {
        val sharedChanges = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        var deleted = 7
        val trash = object : AccountTrashRepository by AccountUnusedTrash {
            override suspend fun sharedCount() = deleted
        }
        val auth = FakeAuthRepository(initial = signedIn)
        val vm = accountFactory(ScriptedProfileAccount(), auth, trash = trash, sharedChanges = sharedChanges)
            .profileViewModel()
        runCurrent()
        deleted = 3

        sharedChanges.emit(Unit)
        runCurrent()

        assertEquals(FIGURES.trashCount + 3, vm.state.value.figures?.trashCount)
        vm.close()
    }

    @Test fun `a change of the window reads the figures again and the new trash count replaces the old`() =
        runTest(dispatcher) {
            val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
            val account = ScriptedProfileAccount(
                summary = listOf(
                    { RepositoryResult.Content(SUMMARY) },
                    { RepositoryResult.Content(SUMMARY.copy(trashItems = 3)) },
                    { RepositoryResult.Content(SUMMARY) },
                ),
            )
            val vm = viewModel(account, changes = changes)
            runCurrent()
            assertEquals(FIGURES, vm.state.value.figures)
            val shown = mutableListOf<ProfileState>()
            val collector = launch { vm.state.collect { shown += it } }
            changes.emit(Unit)
            runCurrent()
            assertEquals(5, vm.state.value.figures?.trashCount)
            changes.emit(Unit)
            runCurrent()
            assertEquals(FIGURES, vm.state.value.figures)
            collector.cancel()
            assertEquals(3, account.summaries.calls)
            assertTrue(shown.all { it.phase == ProfilePhase.CONTENT }, "the figures stayed while they were read again")
            vm.close()
        }

    @Test fun `changes during a read leave it running and one read follows them`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
            val account = ScriptedProfileAccount(
                summary = listOf(
                    { RepositoryResult.Content(SUMMARY) },
                    answersLate(gate, RepositoryResult.Content(SUMMARY.copy(trashItems = 97))),
                    { RepositoryResult.Content(SUMMARY.copy(trashItems = 3)) },
                ),
            )
            val vm = viewModel(account, changes = changes)
            runCurrent()
            repeat(4) {
                changes.emit(Unit)
                runCurrent()
            }
            assertEquals(2, account.summaries.calls)
            gate.complete(Unit)
            runCurrent()
            assertEquals(3, account.summaries.calls)
            assertEquals(0, account.summaries.cancellations)
            assertEquals(5, vm.state.value.figures?.trashCount)
            vm.close()
        }

    @Test fun `a read of a change that fails keeps the figures and a later change recovers`() =
        runTest(dispatcher) {
            val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
            val account = ScriptedProfileAccount(
                summary = listOf(
                    { RepositoryResult.Content(SUMMARY) },
                    { RepositoryResult.Failure(FailureKind.UNAVAILABLE) },
                    { RepositoryResult.Content(SUMMARY.copy(trashItems = 3)) },
                ),
            )
            val vm = viewModel(account, changes = changes)
            runCurrent()
            changes.emit(Unit)
            runCurrent()
            assertEquals(ProfilePhase.CONTENT, vm.state.value.phase)
            assertNull(vm.state.value.failure)
            assertEquals(FIGURES, vm.state.value.figures)
            changes.emit(Unit)
            runCurrent()
            assertEquals(5, vm.state.value.figures?.trashCount)
            vm.close()
        }

    @Test fun `a change while the first read has not answered shows no figures until it answers`() =
        runTest(dispatcher) {
            val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
            val gate = CompletableDeferred<Unit>()
            val account =
                ScriptedProfileAccount(summary = listOf(answersLate(gate, RepositoryResult.Content(SUMMARY))))
            val vm = viewModel(account, changes = changes)
            runCurrent()
            changes.emit(Unit)
            runCurrent()
            assertEquals(ProfilePhase.LOADING, vm.state.value.phase)
            gate.complete(Unit)
            runCurrent()
            assertEquals(ProfilePhase.CONTENT, vm.state.value.phase)
            assertEquals(FIGURES, vm.state.value.figures)
            assertEquals(0, account.summaries.cancellations)
            vm.close()
        }

    @Test fun `a closed profile reads nothing on a change`() = runTest(dispatcher) {
        val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        val account = ScriptedProfileAccount()
        val vm = viewModel(account, changes = changes)
        runCurrent()
        vm.close()
        changes.emit(Unit)
        runCurrent()
        assertEquals(1, account.summaries.calls)
    }

    @Test fun `opening a row raises its page exactly once`() = runTest(dispatcher) {
        val vm = viewModel(ScriptedProfileAccount())
        AccountPage.entries.forEach { vm.onAction(ProfileAction.Open(it)) }
        val first = mutableListOf<ProfileEffect>()
        val collector = launch { vm.effects.collect { first += it } }
        runCurrent()
        collector.cancel()
        val again = mutableListOf<ProfileEffect>()
        val second = launch { vm.effects.collect { again += it } }
        runCurrent()
        second.cancel()
        assertEquals(AccountPage.entries.map<AccountPage, ProfileEffect> { ProfileEffect.Open(it) }, first)
        assertTrue(again.isEmpty())
        vm.close()
    }

    @Test fun `a language the server offers is saved and shown`() = runTest(dispatcher) {
        val account = ScriptedProfileAccount()
        val vm = viewModel(account)
        runCurrent()
        vm.onAction(ProfileAction.ChangeLocale("en"))
        assertTrue(vm.state.value.localeSaving)
        runCurrent()
        assertEquals("en", vm.state.value.locale)
        assertEquals(false, vm.state.value.localeSaving)
        assertEquals(listOf("en"), account.asked)
        vm.close()
    }

    @Test fun `the current language an unknown one and a second change while saving are ignored`() =
        runTest(dispatcher) {
            val account = ScriptedProfileAccount(locale = listOf(neverAnswers()))
            val vm = viewModel(account)
            runCurrent()
            vm.onAction(ProfileAction.ChangeLocale("cs"))
            vm.onAction(ProfileAction.ChangeLocale("de"))
            runCurrent()
            assertTrue(account.asked.isEmpty())
            vm.onAction(ProfileAction.ChangeLocale("en"))
            runCurrent()
            vm.onAction(ProfileAction.ChangeLocale("en"))
            runCurrent()
            assertEquals(listOf("en"), account.asked)
            vm.close()
        }

    @Test fun `a refused language keeps the old one and says why until dismissed`() = runTest(dispatcher) {
        val account = ScriptedProfileAccount(locale = listOf({ RepositoryResult.Failure(FailureKind.REJECTED) }))
        val vm = viewModel(account)
        runCurrent()
        vm.onAction(ProfileAction.ChangeLocale("en"))
        runCurrent()
        assertEquals("cs", vm.state.value.locale)
        assertEquals(Failed(FailureKind.REJECTED), vm.state.value.writeFailure)
        vm.onAction(ProfileAction.DismissFailure)
        assertNull(vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `the reset link is sent to the address of the session and the result is shown`() =
        runTest(dispatcher) {
            val auth = FakeAuthRepository(initial = signedIn)
            val vm = viewModel(ScriptedProfileAccount(), auth)
            runCurrent()
            vm.onAction(ProfileAction.RequestPasswordReset)
            assertEquals(ProfileResetPhase.SENDING, vm.state.value.resetPhase)
            runCurrent()
            assertEquals(ProfileResetPhase.SENT, vm.state.value.resetPhase)
            assertEquals(listOf("https://s.example" to "a@b.cz"), auth.resets)
            vm.close()
        }

    @Test fun `a refused reset link is shown as failed and a second tap while sending does nothing`() =
        runTest(dispatcher) {
            val auth =
                FakeAuthRepository(initial = signedIn, resetAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE))
            val vm = viewModel(ScriptedProfileAccount(), auth)
            runCurrent()
            vm.onAction(ProfileAction.RequestPasswordReset)
            vm.onAction(ProfileAction.RequestPasswordReset)
            runCurrent()
            assertEquals(ProfileResetPhase.FAILED, vm.state.value.resetPhase)
            assertEquals(1, auth.resets.size)
            vm.close()
        }

    @Test fun `signing out ends the session of this device`() = runTest(dispatcher) {
        val auth = FakeAuthRepository(initial = signedIn)
        val vm = viewModel(ScriptedProfileAccount(), auth)
        runCurrent()
        vm.onAction(ProfileAction.SignOut)
        runCurrent()
        assertEquals(1, auth.signOuts)
        vm.close()
    }

    @Test fun `closing ignores every action and cancels the work in flight`() = runTest(dispatcher) {
        val account = ScriptedProfileAccount(summary = listOf(neverAnswers()))
        val auth = FakeAuthRepository(initial = signedIn)
        val vm = viewModel(account, auth)
        runCurrent()
        vm.close()
        runCurrent()
        assertEquals(1, account.summaries.cancellations)
        val before = vm.state.value
        vm.onAction(ProfileAction.Retry)
        vm.onAction(ProfileAction.ChangeLocale("en"))
        vm.onAction(ProfileAction.SignOut)
        runCurrent()
        assertEquals(before, vm.state.value)
        assertEquals(1, account.summaries.calls)
        assertEquals(0, auth.signOuts)
        assertTrue(vm.effects.toList().isEmpty())
    }

    @Test fun `clearing the store ends the work like close does`() = runTest(dispatcher) {
        val account = ScriptedProfileAccount(summary = listOf(neverAnswers()))
        val store = ViewModelStore()
        val vm = store.provide {
            accountFactory(account, FakeAuthRepository()).profileViewModel()
        }
        runCurrent()
        store.clear()
        runCurrent()
        assertTrue(vm.isClosed)
        assertEquals(1, account.summaries.cancellations)
    }
}
