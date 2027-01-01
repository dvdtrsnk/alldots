package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempProblem
import cz.alldots.app.domain.SempProblemAction
import cz.alldots.app.domain.SempProblemSeverity
import cz.alldots.app.domain.SempResolvedProblem
import cz.alldots.app.domain.SempService
import cz.alldots.app.domain.SempStatusReport
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private fun problem(id: String, vararg actions: SempProblemAction) = SempProblem(
    id = id,
    category = "agents",
    severity = SempProblemSeverity.CRITICAL,
    title = "Semp did not finish",
    text = "Timed out.",
    shortText = "Timed out",
    since = "2026-10-21T09:05:00.000Z",
    mergedCount = 2,
    projectName = "Alldots iOS",
    actions = actions.toList(),
)

private fun report(vararg problems: SempProblem) = SempStatusReport(
    activeCount = problems.size,
    services = listOf(SempService("agents", "Semp and agents", "2026-10-21T09:05:00.000Z", null)),
    problems = problems.toList(),
    resolved = listOf(SempResolvedProblem("x", "Queue is empty", "2026-10-20T16:40:00.000Z")),
)

private const val TRANSCRIPTION_SINCE = "2026-10-21T09:10:00.000Z"

private val TRANSCRIPTION_PROBLEM = SempProblem(
    id = "t1",
    category = "transcription",
    severity = SempProblemSeverity.CRITICAL,
    title = "Transcription failed",
    text = "Transcription of Client meeting needs attention.",
    shortText = "Needs attention",
    since = TRANSCRIPTION_SINCE,
    mergedCount = 1,
    projectName = null,
    actions = emptyList(),
)

private fun transcriptionService(failingSince: String?) =
    SempService("transcription", "Transcription", failingSince, null)

/** The report of the server while Transcripts is on: a problem of the agents and a failing transcription. */
private val REPORT_WITH_TRANSCRIPTS = SempStatusReport(
    activeCount = 2,
    services = listOf(
        SempService("agents", "Semp and agents", null, null),
        transcriptionService(TRANSCRIPTION_SINCE),
    ),
    problems = listOf(problem("p1"), TRANSCRIPTION_PROBLEM),
    resolved = listOf(
        SempResolvedProblem("x", "Queue is empty", "2026-10-20T16:40:00.000Z"),
        SempResolvedProblem("r1", "Transcription of Client meeting needs attention.", "2026-10-20T17:00:00.000Z"),
    ),
)

/** The report of the server once Transcripts is off: what belongs to a closed database is left out. */
private val REPORT_WITHOUT_TRANSCRIPTS = SempStatusReport(
    activeCount = 1,
    services = listOf(SempService("agents", "Semp and agents", null, null), transcriptionService(null)),
    problems = listOf(problem("p1")),
    resolved = listOf(SempResolvedProblem("x", "Queue is empty", "2026-10-20T16:40:00.000Z")),
)

@OptIn(ExperimentalCoroutinesApi::class)
class SempStatusViewModelTest : MainDispatcherTest() {

    private fun status(
        fake: FakeSempStatusRepository,
        runs: FakeSempRunRepository = FakeSempRunRepository(),
        chats: FakeSempRepository = FakeSempRepository(),
        agent: FakeSempProjectAgentRepository = FakeSempProjectAgentRepository(),
        enabledAppModules: Flow<Set<AppModuleKey>> = emptyFlow(),
        changes: Flow<Unit> = emptyFlow(),
        tenants: ItemTenants = ItemTenants(),
    ) = sempFactory(
        chats = chats,
        status = fake,
        runs = runs,
        agent = agent,
        enabledAppModules = enabledAppModules,
        changes = changes,
        tenants = tenants,
    ).statusViewModel()

    private fun TestScope.effectsOf(vm: SempStatusViewModel): List<SempStatusEffect> {
        val list = mutableListOf<SempStatusEffect>()
        backgroundScope.launch { vm.effects.toList(list) }
        return list
    }

    @Test fun `shows the problems with the one fix and the one link each has and the services`() = runTest(dispatcher) {
        val fake = FakeSempStatusRepository(
            reportAnswer = RepositoryResult.Content(
                report(
                    problem("p1", SempProblemAction.RetryRun("r1"), SempProblemAction.OpenThread("t1")),
                    problem("p2", SempProblemAction.DisableHeartbeat("h1"), SempProblemAction.OpenProject("pr1")),
                    problem("p3"),
                ),
            ),
        )
        val vm = status(fake)
        assertEquals(SempStatusPhase.LOADING, vm.state.value.phase)
        runCurrent()

        val issues = vm.state.value.issues
        assertEquals(SempStatusPhase.READY, vm.state.value.phase)
        assertEquals(SempIssueFix.RETRY, issues[0].fix)
        assertEquals(SempIssueLink.THREAD, issues[0].link)
        assertEquals(SempIssueFix.DISABLE_AUTOMATION, issues[1].fix)
        assertEquals(SempIssueLink.PROJECT, issues[1].link)
        assertNull(issues[2].fix)
        assertNull(issues[2].link)
        assertTrue(issues[0].critical)
        assertEquals(2, issues[0].mergedCount)
        assertEquals("Semp and agents", vm.state.value.services.single().name)
        assertEquals("Queue is empty", vm.state.value.resolved.single().title)
        vm.close()
    }

    @Test fun `no problem is a report with only services`() = runTest(dispatcher) {
        val vm = status(FakeSempStatusRepository(reportAnswer = RepositoryResult.Content(report())))
        runCurrent()

        assertTrue(vm.state.value.issues.isEmpty())
        assertEquals(SempStatusPhase.READY, vm.state.value.phase)
        vm.close()
    }

    @Test fun `a failure keeps its reason and retry reads the report again`() = runTest(dispatcher) {
        val fake = FakeSempStatusRepository(reportAnswer = sempFailure(FailureKind.UNAVAILABLE))
        val vm = status(fake)
        runCurrent()
        assertEquals(SempStatusPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)

        fake.reportAnswer = RepositoryResult.Content(report())
        vm.onAction(SempStatusAction.Retry)
        assertEquals(SempStatusPhase.LOADING, vm.state.value.phase)
        runCurrent()

        assertEquals(SempStatusPhase.READY, vm.state.value.phase)
        assertEquals(2, fake.reportCalls)
        vm.close()
    }

    @Test fun `fixing a failed run retries it and reads the report again without a loading state`() =
        runTest(dispatcher) {
            val fake = FakeSempStatusRepository(
                reportAnswer = RepositoryResult.Content(report(problem("p1", SempProblemAction.RetryRun("r1")))),
            )
            val runs = FakeSempRunRepository()
            val vm = status(fake, runs)
            runCurrent()

            fake.reportAnswer = RepositoryResult.Content(report())
            vm.onAction(SempStatusAction.Fix("p1"))
            assertTrue(vm.state.value.issues.single().busy)
            runCurrent()

            assertEquals(listOf("r1"), runs.retried)
            assertTrue(vm.state.value.issues.isEmpty())
            vm.close()
        }

    @Test fun `a fix is not started twice while it runs`() = runTest(dispatcher) {
        val fake = FakeSempStatusRepository(
            reportAnswer = RepositoryResult.Content(report(problem("p1", SempProblemAction.RetryRun("r1")))),
        )
        val runs = FakeSempRunRepository()
        val vm = status(fake, runs)
        runCurrent()

        vm.onAction(SempStatusAction.Fix("p1"))
        vm.onAction(SempStatusAction.Fix("p1"))
        runCurrent()

        assertEquals(listOf("r1"), runs.retried)
        vm.close()
    }

    @Test fun `a fix the server refused is marked on its problem and can be tried again`() = runTest(dispatcher) {
        val fake = FakeSempStatusRepository(
            reportAnswer = RepositoryResult.Content(report(problem("p1", SempProblemAction.RetryRun("r1")))),
        )
        val runs = FakeSempRunRepository()
        runs.retryAnswer = sempFailure(FailureKind.REJECTED)
        val vm = status(fake, runs)
        runCurrent()

        vm.onAction(SempStatusAction.Fix("p1"))
        runCurrent()
        assertTrue(vm.state.value.issues.single().fixFailed)
        assertFalse(vm.state.value.issues.single().busy)

        runs.retryAnswer = sempContent()
        vm.onAction(SempStatusAction.Fix("p1"))
        runCurrent()
        assertEquals(2, runs.retried.size)
        vm.close()
    }

    @Test fun `a fix is over also when the report cannot be read after it`() = runTest(dispatcher) {
        val fake = FakeSempStatusRepository(
            reportAnswer = RepositoryResult.Content(report(problem("p1", SempProblemAction.RetryRun("r1")))),
        )
        val vm = status(fake, FakeSempRunRepository())
        runCurrent()

        fake.reportAnswer = sempFailure()
        vm.onAction(SempStatusAction.Fix("p1"))
        assertTrue(vm.state.value.issues.single().busy)
        runCurrent()
        assertEquals(SempStatusPhase.ERROR, vm.state.value.phase)
        assertFalse(vm.state.value.issues.single().busy)
        vm.close()
    }

    @Test fun `retrying a reply and switching off an automation call their own writes`() = runTest(dispatcher) {
        val fake = FakeSempStatusRepository(
            reportAnswer = RepositoryResult.Content(
                report(
                    problem("p1", SempProblemAction.RetryPrompt("t1", "m1")),
                    problem("p2", SempProblemAction.DisableHeartbeat("h1")),
                ),
            ),
        )
        val chats = FakeSempRepository()
        val agent = FakeSempProjectAgentRepository()
        val vm = status(fake, chats = chats, agent = agent)
        runCurrent()

        vm.onAction(SempStatusAction.Fix("p1"))
        vm.onAction(SempStatusAction.Fix("p2"))
        runCurrent()

        assertEquals(listOf("t1" to "m1"), chats.retries)
        assertEquals(listOf("h1" to false), agent.taskWrites)
        vm.close()
    }

    @Test fun `an opened project names the space of the action else the one the window knows`() = runTest(dispatcher) {
        val tenants = ItemTenants().apply { learn(listOf("known", "both"), Tenant.Space("s2")) }
        val problems = listOf(
            "p1" to SempProblemAction.OpenProject("both", Tenant.Space("s1")),
            "p2" to SempProblemAction.OpenProject("known"),
            "p3" to SempProblemAction.OpenProject("own"),
        )
        val fake = FakeSempStatusRepository(
            reportAnswer = RepositoryResult.Content(
                report(*problems.map { problem(it.first, it.second) }.toTypedArray()),
            ),
        )
        val vm = status(fake, tenants = tenants)
        val effects = effectsOf(vm)
        runCurrent()

        problems.forEach { vm.onAction(SempStatusAction.Open(it.first)) }
        runCurrent()

        assertEquals(
            listOf<SempStatusEffect>(
                SempStatusEffect.OpenProject("both", "s1"),
                SempStatusEffect.OpenProject("known", "s2"),
                SempStatusEffect.OpenProject("own"),
            ),
            effects,
        )
        vm.close()
    }

    @Test fun `the link of a problem opens its chat its thread its project or its mailbox`() = runTest(dispatcher) {
        val fake = FakeSempStatusRepository(
            reportAnswer = RepositoryResult.Content(
                report(
                    problem("p1", SempProblemAction.OpenChat("t1", "m1")),
                    problem("p2", SempProblemAction.OpenThread("t2")),
                    problem("p3", SempProblemAction.OpenProject("pr1")),
                    problem("p4"),
                    problem("p5", SempProblemAction.OpenMailbox("mb1")),
                ),
            ),
        )
        val vm = status(fake)
        val effects = effectsOf(vm)
        runCurrent()
        assertEquals(SempIssueLink.MAILBOX, vm.state.value.issues.single { it.id == "p5" }.link)
        assertNull(vm.state.value.issues.single { it.id == "p5" }.fix)

        listOf("p1", "p2", "p3", "p4", "p5", "missing").forEach { vm.onAction(SempStatusAction.Open(it)) }
        runCurrent()

        assertEquals(
            listOf(
                SempStatusEffect.OpenChat("t1", "m1"),
                SempStatusEffect.OpenThread("t2"),
                SempStatusEffect.OpenProject("pr1"),
                SempStatusEffect.OpenMailbox("mb1"),
            ),
            effects,
        )
        vm.close()
    }

    @Test fun `the history of resolved problems opens and closes`() = runTest(dispatcher) {
        val vm = status(FakeSempStatusRepository(reportAnswer = RepositoryResult.Content(report())))
        runCurrent()

        vm.onAction(SempStatusAction.ToggleHistory)
        assertTrue(vm.state.value.historyOpen)
        vm.onAction(SempStatusAction.ToggleHistory)
        assertFalse(vm.state.value.historyOpen)
        vm.close()
    }

    @Test fun `a report that answers after the screen was closed shows nothing`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val fake = object : cz.alldots.app.domain.SempStatusRepository {
            override suspend fun report(): RepositoryResult<SempStatusReport> {
                heldBack()?.let { return it }
                withContext(NonCancellable) { gate.await() }
                return RepositoryResult.Content(report(problem("p1")))
            }

            override suspend fun summary() =
                heldBack() ?: RepositoryResult.Content(cz.alldots.app.domain.SempStatusSummary(0, null, null, null))
        }
        val vm = SempStatusViewModel(
            cz.alldots.app.domain.LoadSempStatus(fake),
            SempStatusFixes(
                cz.alldots.app.domain.RetrySempRun(FakeSempRunRepository()),
                cz.alldots.app.domain.RetrySempReply(FakeSempRepository()),
                FakeSempProjectAgentRepository(),
            ),
        )
        runCurrent()

        vm.close()
        gate.complete(Unit)
        runCurrent()

        assertEquals(SempStatusPhase.LOADING, vm.state.value.phase)
        assertTrue(vm.state.value.issues.isEmpty())
    }

    @Test fun `transcripts count as off until the window reports them on and follow every switch after that`() =
        runTest(dispatcher) {
            val enabled = MutableStateFlow(emptySet<AppModuleKey>())
            val fake = FakeSempStatusRepository(reportAnswer = RepositoryResult.Content(report()))
            val vm = status(fake, enabledAppModules = enabled)
            runCurrent()
            assertFalse(vm.state.value.transcriptsEnabled)

            enabled.value = setOf(AppModuleKey.BOOKS, AppModuleKey.TRANSCRIPTS)
            runCurrent()
            assertTrue(vm.state.value.transcriptsEnabled)

            enabled.value = setOf(AppModuleKey.BOOKS)
            runCurrent()
            assertFalse(vm.state.value.transcriptsEnabled)
            vm.close()
        }

    @Test fun `the switch of transcripts stays through a failed read and its retry`() =
        runTest(dispatcher) {
            val enabled = MutableStateFlow(setOf(AppModuleKey.TRANSCRIPTS))
            val fake = FakeSempStatusRepository(reportAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE))
            val vm = status(fake, enabledAppModules = enabled)
            runCurrent()
            assertEquals(SempStatusPhase.ERROR, vm.state.value.phase)
            assertTrue(vm.state.value.transcriptsEnabled)

            fake.reportAnswer = RepositoryResult.Content(report())
            vm.onAction(SempStatusAction.Retry)
            runCurrent()

            assertEquals(SempStatusPhase.READY, vm.state.value.phase)
            assertTrue(vm.state.value.transcriptsEnabled)
            vm.close()
        }

    @Test fun `the problems of Transcripts leave the open status when it is switched off and return when it is on`() =
        runTest(dispatcher) {
            val enabled = MutableStateFlow(setOf(AppModuleKey.TRANSCRIPTS))
            val changes = MutableSharedFlow<Unit>()
            val fake = FakeSempStatusRepository(reportAnswer = RepositoryResult.Content(REPORT_WITH_TRANSCRIPTS))
            val vm = status(fake, enabledAppModules = enabled, changes = changes)
            val phases = mutableListOf<SempStatusPhase>()
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.state.collect { phases += it.phase } }
            runCurrent()

            assertEquals(listOf("p1", "t1"), vm.state.value.issues.map { it.id })
            assertEquals("Transcription of Client meeting needs attention.", vm.state.value.issues[1].text)
            assertEquals(TRANSCRIPTION_SINCE, vm.state.value.services.single { it.key == "transcription" }.failingSince)
            assertEquals(listOf("x", "r1"), vm.state.value.resolved.map { it.id })
            assertTrue(vm.state.value.transcriptsEnabled)
            assertEquals(1, fake.reportCalls)

            fake.reportAnswer = RepositoryResult.Content(REPORT_WITHOUT_TRANSCRIPTS)
            enabled.value = emptySet()
            changes.emit(Unit)
            runCurrent()

            assertEquals(listOf("p1"), vm.state.value.issues.map { it.id })
            assertNull(vm.state.value.services.single { it.key == "transcription" }.failingSince)
            assertEquals(listOf("x"), vm.state.value.resolved.map { it.id })
            assertFalse(vm.state.value.transcriptsEnabled)
            assertEquals(2, fake.reportCalls)

            fake.reportAnswer = RepositoryResult.Content(REPORT_WITH_TRANSCRIPTS)
            enabled.value = setOf(AppModuleKey.TRANSCRIPTS)
            changes.emit(Unit)
            runCurrent()

            assertEquals(listOf("p1", "t1"), vm.state.value.issues.map { it.id })
            assertEquals(TRANSCRIPTION_SINCE, vm.state.value.services.single { it.key == "transcription" }.failingSince)
            assertEquals(listOf("x", "r1"), vm.state.value.resolved.map { it.id })
            assertTrue(vm.state.value.transcriptsEnabled)
            assertEquals(3, fake.reportCalls)
            assertEquals(listOf(SempStatusPhase.LOADING, SempStatusPhase.READY), phases.distinct())
            vm.close()
        }

    @Test fun `a quiet read that fails keeps the report on screen and the next one that answers replaces it`() =
        runTest(dispatcher) {
            val changes = MutableSharedFlow<Unit>()
            val fake = FakeSempStatusRepository(reportAnswer = RepositoryResult.Content(REPORT_WITH_TRANSCRIPTS))
            val vm = status(fake, changes = changes)
            runCurrent()
            val shown = vm.state.value

            fake.reportAnswer = sempFailure(FailureKind.UNAVAILABLE)
            changes.emit(Unit)
            runCurrent()

            assertEquals(shown, vm.state.value)
            assertEquals(2, fake.reportCalls)

            fake.reportAnswer = RepositoryResult.Content(REPORT_WITHOUT_TRANSCRIPTS)
            changes.emit(Unit)
            runCurrent()

            assertEquals(listOf("p1"), vm.state.value.issues.map { it.id })
            vm.close()
        }

    @Test fun `a status that failed to open shows the failure of a failing change and recovers on an answering one`() =
        runTest(dispatcher) {
            val changes = MutableSharedFlow<Unit>()
            val fake = FakeSempStatusRepository(reportAnswer = sempFailure(FailureKind.UNAVAILABLE))
            val vm = status(fake, changes = changes)
            runCurrent()
            assertEquals(SempStatusPhase.ERROR, vm.state.value.phase)
            assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)

            fake.reportAnswer = sempFailure(FailureKind.REJECTED)
            changes.emit(Unit)
            runCurrent()
            assertEquals(SempStatusPhase.ERROR, vm.state.value.phase)
            assertEquals(FailureKind.REJECTED, vm.state.value.failure)

            fake.reportAnswer = RepositoryResult.Content(REPORT_WITHOUT_TRANSCRIPTS)
            changes.emit(Unit)
            runCurrent()
            assertEquals(SempStatusPhase.READY, vm.state.value.phase)
            assertEquals(listOf("p1"), vm.state.value.issues.map { it.id })
            assertEquals(3, fake.reportCalls)
            vm.close()
        }

    @Test fun `a change during the first read that then fails ends in that failure and not in the loading`() =
        runTest(dispatcher) {
            val changes = MutableSharedFlow<Unit>()
            val fake = FakeSempStatusRepository(reportAnswer = sempFailure(FailureKind.UNAVAILABLE))
            val gate = CompletableDeferred<Unit>()
            fake.holdNextReport = gate
            val vm = status(fake, changes = changes)
            runCurrent()
            assertEquals(SempStatusPhase.LOADING, vm.state.value.phase)
            assertEquals(1, fake.reportCalls)

            changes.emit(Unit)
            runCurrent()
            assertEquals(1, fake.reportCalls)
            gate.complete(Unit)
            runCurrent()

            assertEquals(2, fake.reportCalls)
            assertEquals(SempStatusPhase.ERROR, vm.state.value.phase)
            assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)
            vm.close()
        }

    @Test fun `a change during a retry that then fails ends in that failure and not in the loading`() =
        runTest(dispatcher) {
            val changes = MutableSharedFlow<Unit>()
            val fake = FakeSempStatusRepository(reportAnswer = sempFailure(FailureKind.UNAVAILABLE))
            val vm = status(fake, changes = changes)
            runCurrent()
            assertEquals(SempStatusPhase.ERROR, vm.state.value.phase)

            val gate = CompletableDeferred<Unit>()
            fake.holdNextReport = gate
            vm.onAction(SempStatusAction.Retry)
            runCurrent()
            assertEquals(SempStatusPhase.LOADING, vm.state.value.phase)

            fake.reportAnswer = sempFailure(FailureKind.REJECTED)
            changes.emit(Unit)
            runCurrent()
            gate.complete(Unit)
            runCurrent()

            assertEquals(3, fake.reportCalls)
            assertEquals(SempStatusPhase.ERROR, vm.state.value.phase)
            assertEquals(FailureKind.REJECTED, vm.state.value.failure)
            vm.close()
        }

    @Test fun `a quiet read that throws keeps the report on screen and the next one that answers replaces it`() =
        runTest(dispatcher) {
            val changes = MutableSharedFlow<Unit>()
            val fake = FakeSempStatusRepository(reportAnswer = RepositoryResult.Content(REPORT_WITH_TRANSCRIPTS))
            val vm = status(fake, changes = changes)
            runCurrent()
            val shown = vm.state.value
            assertEquals(SempStatusPhase.READY, shown.phase)

            fake.reportError = IllegalStateException("The report could not be read.")
            changes.emit(Unit)
            runCurrent()

            assertEquals(2, fake.reportCalls)
            assertEquals(shown, vm.state.value)

            fake.reportError = null
            fake.reportAnswer = RepositoryResult.Content(REPORT_WITHOUT_TRANSCRIPTS)
            changes.emit(Unit)
            runCurrent()

            assertEquals(listOf("p1"), vm.state.value.issues.map { it.id })
            vm.close()
        }

    @Test fun `a read that throws before any report was shown ends in the error phase without a reason`() =
        runTest(dispatcher) {
            val changes = MutableSharedFlow<Unit>()
            val fake = FakeSempStatusRepository(reportAnswer = RepositoryResult.Content(REPORT_WITHOUT_TRANSCRIPTS))
            fake.reportError = IllegalStateException("The report could not be read.")
            val vm = status(fake, changes = changes)
            runCurrent()
            assertEquals(SempStatusPhase.ERROR, vm.state.value.phase)
            assertNull(vm.state.value.failure)

            vm.onAction(SempStatusAction.Retry)
            assertEquals(SempStatusPhase.LOADING, vm.state.value.phase)
            runCurrent()
            assertEquals(SempStatusPhase.ERROR, vm.state.value.phase)
            assertNull(vm.state.value.failure)

            val gate = CompletableDeferred<Unit>()
            fake.holdNextReport = gate
            vm.onAction(SempStatusAction.Retry)
            runCurrent()
            assertEquals(SempStatusPhase.LOADING, vm.state.value.phase)
            changes.emit(Unit)
            gate.complete(Unit)
            runCurrent()
            assertEquals(SempStatusPhase.ERROR, vm.state.value.phase)
            assertNull(vm.state.value.failure)

            fake.reportError = null
            vm.onAction(SempStatusAction.Retry)
            runCurrent()
            assertEquals(SempStatusPhase.READY, vm.state.value.phase)
            vm.close()
        }

    @Test fun `a fix that is followed by a report that throws ends in the error phase without a reason`() =
        runTest(dispatcher) {
            val fake = FakeSempStatusRepository(
                reportAnswer = RepositoryResult.Content(report(problem("p1", SempProblemAction.RetryRun("r1")))),
            )
            val vm = status(fake)
            runCurrent()

            fake.reportError = IllegalStateException("The report could not be read.")
            vm.onAction(SempStatusAction.Fix("p1"))
            runCurrent()

            assertEquals(SempStatusPhase.ERROR, vm.state.value.phase)
            assertNull(vm.state.value.failure)
            vm.close()
        }

    @Test fun `a closed status reads nothing on a change`() = runTest(dispatcher) {
        val changes = MutableSharedFlow<Unit>()
        val fake = FakeSempStatusRepository(reportAnswer = RepositoryResult.Content(REPORT_WITH_TRANSCRIPTS))
        val vm = status(fake, changes = changes)
        runCurrent()

        vm.close()
        changes.emit(Unit)
        runCurrent()

        assertEquals(1, fake.reportCalls)
    }

    @Test fun `a fix that is followed by a report that cannot be read ends in the failure of that read`() =
        runTest(dispatcher) {
            val fake = FakeSempStatusRepository(
                reportAnswer = RepositoryResult.Content(report(problem("p1", SempProblemAction.RetryRun("r1")))),
            )
            val vm = status(fake)
            runCurrent()

            fake.reportAnswer = sempFailure(FailureKind.UNAVAILABLE)
            vm.onAction(SempStatusAction.Fix("p1"))
            runCurrent()

            assertEquals(SempStatusPhase.ERROR, vm.state.value.phase)
            assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)
            vm.close()
        }
}
