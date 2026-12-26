package cz.alldots.app.presentation

import androidx.lifecycle.ViewModelStore
import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.LoadOverview
import cz.alldots.app.domain.OverviewProject
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SessionStatus
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpaceProject
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private val CONTENT = RepositoryResult.Content(overviewData)
private val SIGNED_IN = FakeAuthRepository(initial = SessionStatus.SignedIn(testSession))

/** An app module whose switch the overview follows, and [shownOn]: the state with the flag that carries it set. */
private class FollowedApp(val key: AppModuleKey, val shownOn: (OverviewState) -> OverviewState)

private val FOLLOWED_APPS = listOf(
    FollowedApp(AppModuleKey.TRANSCRIPTS) { it.copy(transcriptsEnabled = true) },
    FollowedApp(AppModuleKey.FINANCE) { it.copy(financeEnabled = true) },
    FollowedApp(AppModuleKey.HABITS) { it.copy(habitsEnabled = true) },
    FollowedApp(AppModuleKey.APP_BLOCKING) { it.copy(appBlockingEnabled = true) },
)

@OptIn(ExperimentalCoroutinesApi::class)
class OverviewViewModelTest : MainDispatcherTest() {
    private fun viewModel(
        repository: ScriptedOverviewRepository,
        auth: FakeAuthRepository = SIGNED_IN,
    ) = overviewFactory(overview = repository, auth = auth).overviewViewModel()

    private fun withApps(repository: ScriptedOverviewRepository, enabled: Flow<Set<AppModuleKey>>) =
        OverviewViewModel(LoadOverview(repository), SIGNED_IN, emptyFlow(), enabled)

    private val loaded = OverviewState(
        phase = OverviewPhase.CONTENT,
        accountEmail = "a@b.cz",
        inboxPending = 9,
        mailUnread = 5,
        problemCount = 2,
        projects = listOf(
            OverviewProjectItem("p1", "Alldots iOS", "#007AFF", "inProgress", closed = false),
            OverviewProjectItem("p2", "Půlmaraton", "#FF3B30", "done", closed = true),
        ),
        collections = listOf(
            OverviewCollectionItem("d1", "events", "Events", "calendar", "#FF3B30"),
            OverviewCollectionItem("d2", "people", "People", "person", "#30B0C7"),
        ),
    )

    @Test fun `starts loading with the account and publishes the arranged content`() = runTest(dispatcher) {
        val vm = viewModel(ScriptedOverviewRepository({ CONTENT }))
        assertEquals(OverviewState(accountEmail = "a@b.cz"), vm.state.value)
        runCurrent()
        assertEquals(loaded, vm.state.value)
        vm.close()
    }

    @Test fun `the account carries its display name while loading and with content`() = runTest(dispatcher) {
        val named = testSession.copy(user = testSession.user.copy(displayName = "Jana Dvořák"))
        val vm = viewModel(ScriptedOverviewRepository({ CONTENT }), FakeAuthRepository(SessionStatus.SignedIn(named)))
        assertEquals("Jana Dvořák", vm.state.value.accountName)
        runCurrent()
        assertEquals(loaded.copy(accountName = "Jana Dvořák"), vm.state.value)
        vm.close()
    }

    @Test fun `without a signed in session there is no account`() = runTest(dispatcher) {
        val vm = viewModel(ScriptedOverviewRepository({ CONTENT }), FakeAuthRepository())
        runCurrent()
        assertEquals(null, vm.state.value.accountEmail)
        assertEquals(OverviewPhase.CONTENT, vm.state.value.phase)
        vm.close()
    }

    @Test fun `an expected failure is an error with its kind and retry recovers`() = runTest(dispatcher) {
        val repository = ScriptedOverviewRepository({ RepositoryResult.Failure(FailureKind.UNAUTHORIZED) }, { CONTENT })
        val vm = viewModel(repository)
        runCurrent()
        assertEquals(OverviewState(OverviewPhase.ERROR, FailureKind.UNAUTHORIZED), vm.state.value)
        vm.onAction(OverviewAction.Retry)
        assertEquals(OverviewState(accountEmail = "a@b.cz"), vm.state.value)
        runCurrent()
        assertEquals(loaded, vm.state.value)
        assertEquals(2, repository.calls)
        vm.close()
    }

    @Test fun `an unexpected exception is an error without a failure kind`() = runTest(dispatcher) {
        val vm = viewModel(ScriptedOverviewRepository(crashes()))
        runCurrent()
        assertEquals(OverviewState(OverviewPhase.ERROR), vm.state.value)
        vm.close()
    }

    @Test fun `a refresh keeps the content on screen while it reloads`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val fresh = RepositoryResult.Content(overviewData.copy(summary = overviewSummary.copy(inboxPending = 1)))
        val vm = viewModel(ScriptedOverviewRepository({ CONTENT }, answersLate(gate, fresh)))
        runCurrent()
        vm.onAction(OverviewAction.Refresh)
        assertEquals(loaded.copy(refreshing = true), vm.state.value)
        gate.complete(Unit)
        runCurrent()
        assertEquals(loaded.copy(inboxPending = 1), vm.state.value)
        vm.close()
    }

    @Test fun `a refresh that fails leaves the content as it was`() = runTest(dispatcher) {
        val failure = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val vm = viewModel(ScriptedOverviewRepository({ CONTENT }, { failure }))
        runCurrent()
        vm.onAction(OverviewAction.Refresh)
        runCurrent()
        assertEquals(loaded, vm.state.value)
        vm.close()
    }

    @Test fun `a refresh without content is a retry`() = runTest(dispatcher) {
        val repository = ScriptedOverviewRepository({ RepositoryResult.Failure(FailureKind.UNAVAILABLE) }, { CONTENT })
        val vm = viewModel(repository)
        runCurrent()
        vm.onAction(OverviewAction.Refresh)
        assertEquals(OverviewPhase.LOADING, vm.state.value.phase)
        runCurrent()
        assertEquals(loaded, vm.state.value)
        vm.close()
    }

    @Test fun `opening a row raises its target exactly once`() = runTest(dispatcher) {
        val vm = viewModel(ScriptedOverviewRepository({ CONTENT }))
        val targets = listOf(
            OverviewTarget.Inbox,
            OverviewTarget.Mail,
            OverviewTarget.Recordings,
            OverviewTarget.Tasks,
            OverviewTarget.Finance,
            OverviewTarget.Profile,
            OverviewTarget.AllProjects,
            OverviewTarget.Project("p1"),
            OverviewTarget.Collection("events", "d1"),
        )
        targets.forEach { vm.onAction(OverviewAction.Open(it)) }
        val received = mutableListOf<OverviewTarget>()
        val collector = launch { vm.effects.collect { received += it } }
        runCurrent()
        collector.cancel()
        val again = mutableListOf<OverviewTarget>()
        val second = launch { vm.effects.collect { again += it } }
        runCurrent()
        assertEquals(targets, received)
        assertEquals(emptyList(), again)
        second.cancel()
        vm.close()
    }

    @Test fun `retry cancels the running load and publishes the new result`() = runTest(dispatcher) {
        val repository = ScriptedOverviewRepository(neverAnswers(), { CONTENT })
        val vm = viewModel(repository)
        runCurrent()
        vm.onAction(OverviewAction.Retry)
        runCurrent()
        assertEquals(1, repository.cancellations)
        assertEquals(2, repository.calls)
        assertEquals(loaded, vm.state.value)
        vm.close()
    }

    @Test fun `a superseded load that completes late never overwrites the newer result`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val failure = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val vm = viewModel(ScriptedOverviewRepository(answersLate(gate, failure), { CONTENT }))
        runCurrent()
        vm.onAction(OverviewAction.Retry)
        runCurrent()
        assertEquals(loaded, vm.state.value)
        gate.complete(Unit)
        runCurrent()
        assertEquals(loaded, vm.state.value)
        vm.close()
    }

    @Test fun `close cancels in-flight work without a failure state and is idempotent`() = runTest(dispatcher) {
        val repository = ScriptedOverviewRepository(neverAnswers())
        val vm = viewModel(repository)
        runCurrent()
        vm.close()
        vm.close()
        runCurrent()
        assertTrue(vm.isClosed)
        assertEquals(1, repository.cancellations)
        assertEquals(OverviewState(accountEmail = "a@b.cz"), vm.state.value)
    }

    @Test fun `a closed ViewModel ignores actions`() = runTest(dispatcher) {
        val repository = ScriptedOverviewRepository({ CONTENT })
        val vm = viewModel(repository)
        runCurrent()
        vm.close()
        vm.onAction(OverviewAction.Retry)
        vm.onAction(OverviewAction.Refresh)
        vm.onAction(OverviewAction.Open(OverviewTarget.Inbox))
        runCurrent()
        assertEquals(loaded, vm.state.value)
        assertEquals(1, repository.calls)
        assertEquals(emptyList(), vm.effects.toList())
    }

    @Test fun `a load that completes late after close never publishes`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val vm = viewModel(ScriptedOverviewRepository(answersLate(gate, CONTENT)))
        runCurrent()
        vm.close()
        gate.complete(Unit)
        runCurrent()
        assertEquals(OverviewPhase.LOADING, vm.state.value.phase)
    }

    @Test fun `clearing the owning store ends it like close without calling close`() = runTest(dispatcher) {
        val store = ViewModelStore()
        val repository = ScriptedOverviewRepository(neverAnswers())
        val vm = store.provide { viewModel(repository) }
        runCurrent()
        store.clear()
        runCurrent()
        assertTrue(vm.isClosed)
        assertEquals(1, repository.cancellations)
        vm.onAction(OverviewAction.Retry)
        assertEquals(1, repository.calls)
    }

    @Test fun `a write elsewhere in the window reloads the overview`() = runTest(dispatcher) {
        val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        val repository = ScriptedOverviewRepository(
            { CONTENT },
            { RepositoryResult.Content(overviewData.copy(summary = overviewSummary.copy(mailUnread = 7))) },
        )
        val vm = OverviewViewModel(LoadOverview(repository), SIGNED_IN, changes)
        runCurrent()
        assertEquals(1, repository.calls)
        changes.emit(Unit)
        runCurrent()
        assertEquals(2, repository.calls)
        assertEquals(7, vm.state.value.mailUnread)
        vm.close()
    }

    @Test fun `the overview of a lasting window follows the mail once a burst of its changes is over`() =
        runTest(dispatcher) {
            val mail = MutableSharedFlow<Unit>(extraBufferCapacity = 5)
            val repository = ScriptedOverviewRepository({ CONTENT }, { CONTENT })
            val factory = overviewFactory(overview = repository, auth = SIGNED_IN, mailChanges = mail)
            val lasting = factory.lastingOverviewViewModel()
            val passing = factory.overviewViewModel()
            runCurrent()
            assertEquals(2, repository.calls)
            repeat(5) { mail.emit(Unit) }
            advanceUntilIdle()
            assertEquals(3, repository.calls)
            lasting.close()
            passing.close()
        }

    @Test fun `an app module counts as off until the window reports it on and follows every switch after that`() =
        runTest(dispatcher) {
            for (app in FOLLOWED_APPS) {
                val enabled = MutableStateFlow(emptySet<AppModuleKey>())
                val vm = withApps(ScriptedOverviewRepository({ CONTENT }), enabled)
                runCurrent()
                assertEquals(loaded, vm.state.value, "${app.key} before it is reported")

                enabled.value = setOf(AppModuleKey.BOOKS, app.key)
                runCurrent()
                assertEquals(app.shownOn(loaded), vm.state.value, "${app.key} reported on")

                enabled.value = setOf(AppModuleKey.BOOKS)
                runCurrent()
                assertEquals(loaded, vm.state.value, "${app.key} reported off")
                vm.close()
            }
        }

    @Test fun `the switches of the app modules the overview follows are independent of each other`() =
        runTest(dispatcher) {
            val enabled = MutableStateFlow(emptySet<AppModuleKey>())
            val vm = withApps(ScriptedOverviewRepository({ CONTENT }), enabled)
            runCurrent()

            listOf(
                setOf(AppModuleKey.TRANSCRIPTS) to loaded.copy(transcriptsEnabled = true),
                setOf(AppModuleKey.FINANCE) to loaded.copy(financeEnabled = true),
                setOf(AppModuleKey.TRANSCRIPTS, AppModuleKey.FINANCE) to
                    loaded.copy(transcriptsEnabled = true, financeEnabled = true),
                setOf(AppModuleKey.FINANCE, AppModuleKey.BOOKS) to loaded.copy(financeEnabled = true),
                emptySet<AppModuleKey>() to loaded,
            ).forEach { (reported, shown) ->
                enabled.value = reported
                runCurrent()
                assertEquals(shown, vm.state.value, "reported on: $reported")
            }
            vm.close()
        }

    @Test fun `the switch of an app module survives a failed load a retry and a refresh`() = runTest(dispatcher) {
        for (app in FOLLOWED_APPS) {
            val enabled = MutableStateFlow(setOf(app.key))
            val repository = ScriptedOverviewRepository(
                { RepositoryResult.Failure(FailureKind.UNAVAILABLE) },
                { CONTENT },
                { CONTENT },
            )
            val vm = withApps(repository, enabled)
            runCurrent()
            assertEquals(
                app.shownOn(OverviewState(OverviewPhase.ERROR, FailureKind.UNAVAILABLE)),
                vm.state.value,
                "${app.key} after a failed load",
            )

            vm.onAction(OverviewAction.Retry)
            assertEquals(
                app.shownOn(OverviewState(accountEmail = "a@b.cz")),
                vm.state.value,
                "${app.key} while it is read again",
            )
            runCurrent()
            assertEquals(app.shownOn(loaded), vm.state.value, "${app.key} after a retry")

            vm.onAction(OverviewAction.Refresh)
            runCurrent()
            assertEquals(app.shownOn(loaded), vm.state.value, "${app.key} after a refresh")
            vm.close()
        }
    }
}

/** The overview over projects of several tenants. */
@OptIn(ExperimentalCoroutinesApi::class)
class OverviewSharedProjectsTest : MainDispatcherTest() {
    private val overview = overviewData.copy(
        projects = listOf(
            OverviewProject("s1", "Garden", null, null, true, 1.0, Tenant.Space("space-a"), shared = true),
            OverviewProject("p1", "Own", null, null, true, 2.0),
        ),
        unavailableProjects = listOf("Club"),
    )

    private fun viewModel(spaces: List<Space> = emptyList()) = overviewFactory(
        overview = ScriptedOverviewRepository({ RepositoryResult.Content(overview) }),
        auth = FakeAuthRepository(SessionStatus.SignedIn(testSession)),
        spaces = FakeSpaces(spaces),
    ).overviewViewModel()

    @Test fun `a shared project is marked, opens in its tenant and an unread one is named`() = runTest(dispatcher) {
        val vm = viewModel()
        val opened = mutableListOf<OverviewTarget>()
        val collecting = launch { vm.effects.collect { opened += it } }
        runCurrent()

        assertEquals(listOf("s1" to true, "p1" to false), vm.state.value.projects.map { it.id to it.isShared })
        assertEquals(listOf("Club"), vm.state.value.unavailableProjects)

        listOf("s1", "p1", "gone").forEach { vm.onAction(OverviewAction.Open(OverviewTarget.Project(it))) }
        runCurrent()

        assertEquals(
            listOf("space-a", null, null),
            opened.map { (it as OverviewTarget.Project).spaceId },
        )
        collecting.cancel()
        vm.close()
    }

    @Test fun `a space that shares a project is not listed as a space`() = runTest(dispatcher) {
        val shared = Space("s2", SpaceRole.EDITOR, "Europe/Prague", "Garden", "en", SpaceProject("p", "Garden"))
        val plain = Space("s3", SpaceRole.EDITOR, "Europe/Prague", "Family", "en")
        val vm = viewModel(listOf(shared, plain))
        runCurrent()

        assertEquals(listOf("s3"), vm.state.value.spaces.map { it.id })
        vm.close()
    }
}
