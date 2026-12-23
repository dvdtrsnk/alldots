package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempDrift
import cz.alldots.app.domain.SempDriftChoice
import cz.alldots.app.domain.SempDriftFinding
import cz.alldots.app.domain.SempDriftKind
import cz.alldots.app.domain.SempGuidance
import cz.alldots.app.domain.SempGuidanceDocument
import cz.alldots.app.domain.SempGuidanceSave
import cz.alldots.app.domain.SempProjectRun
import cz.alldots.app.domain.SempRunStatus
import cz.alldots.app.domain.SempRunTrigger
import cz.alldots.app.domain.SempToolGrant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val behaviorFinding = SempDriftFinding(
    id = "f1",
    kind = SempDriftKind.BEHAVIOR,
    claim = "Creates tasks from issues",
    blocking = false,
    suggestedAllowedLine = "Create tasks from issues",
    suggestedNotAllowedLine = "Never create tasks",
)

private val permissionFinding = behaviorFinding.copy(
    id = "f2",
    kind = SempDriftKind.PERMISSION,
    blocking = true,
    suggestedAllowedLine = null,
    suggestedNotAllowedLine = null,
)

private val done = SempRunStatus.DONE
private val failed = SempRunStatus.ERROR

private fun projectRun(
    runId: String,
    messageId: String?,
    trigger: SempRunTrigger,
    status: SempRunStatus,
    durationMs: Long?,
    error: String? = null,
) = SempProjectRun("$runId:$messageId", runId, messageId, "Run $runId", trigger, "t", durationMs, 0.04, status, error)

private fun grant(id: String, server: String, granted: Boolean = false, asks: Boolean = false) =
    SempToolGrant(id, "Tool $id", id, asks, granted, server, "Server $server", true)

@OptIn(ExperimentalCoroutinesApi::class)
class SempProjectAgentViewModelTest : MainDispatcherTest() {

    private fun agent(fake: FakeSempProjectAgentRepository, runs: FakeSempRunRepository = FakeSempRunRepository()) =
        sempAgentFactory(fake, runs).projectAgentViewModel("p1")

    /** A page whose finding is being answered with [answer] once [FakeSempProjectAgentRepository.resolveGate] opens. */
    private fun TestScope.answering(
        fake: FakeSempProjectAgentRepository,
        answer: RepositoryResult<SempGuidanceSave>?,
        choice: SempDriftAnswer = SempDriftAnswer.ALLOW,
    ): SempProjectAgentViewModel {
        fake.driftAnswer = RepositoryResult.Content(SempDrift("v1", listOf(behaviorFinding)))
        fake.resolveAnswer = answer
        fake.resolveGate = CompletableDeferred()
        val vm = agent(fake)
        runCurrent()
        assertTrue(vm.state.value.canAnswerFinding)
        vm.onAction(SempProjectAgentAction.ResolveDrift(choice))
        runCurrent()
        assertFalse(vm.state.value.canAnswerFinding)
        return vm
    }

    private fun TestScope.effectsOf(vm: SempProjectAgentViewModel): List<SempProjectAgentEffect> {
        val list = mutableListOf<SempProjectAgentEffect>()
        backgroundScope.launch { vm.effects.toList(list) }
        return list
    }

    @Test fun `shows the instructions the tools by server the tasks and the runs`() = runTest(dispatcher) {
        val fake = FakeSempProjectAgentRepository()
        fake.grantsAnswer = RepositoryResult.Content(
            listOf(grant("g1", "s1", true, true), grant("g2", "s1"), grant("g3", "s2")),
        )
        fake.tasksAnswer =
            RepositoryResult.Content(listOf(sempTask("t1"), sempTask("t2", enabled = false, thread = null)))
        val runs = FakeSempRunRepository(
            projectRunsAnswer = RepositoryResult.Content(
                listOf(
                    projectRun("r1", "m1", SempRunTrigger.TICK, done, 12_000L),
                    projectRun("r2", null, SempRunTrigger.USER, failed, null, "Timed out"),
                ),
            ),
        )
        val vm = agent(fake, runs)
        assertEquals(SempAgentPhase.LOADING, vm.state.value.phase)
        runCurrent()

        val state = vm.state.value
        assertEquals(SempAgentPhase.READY, state.phase)
        assertEquals("Alldots iOS", state.projectName)
        assertEquals(SempSections("Help", "- read", "", "Czech"), state.sections)
        assertEquals(listOf("s1", "s2"), state.servers.map { it.id })
        assertEquals(listOf(true, false), state.servers.first().tools.map { it.granted })
        assertTrue(state.servers.first().tools.first().requiresApproval)
        assertEquals(listOf(true, false), state.tasks.map { it.enabled })
        assertEquals(SempRunTriggerKind.TICK, state.runs[0].trigger)
        assertEquals(SempRunDisplay.ERROR, state.runs[1].display)
        assertFalse(state.partialFailure)
        assertNull(state.finding)
        vm.close()
    }

    @Test fun `the page opens when only a part of it could not be read and says so`() = runTest(dispatcher) {
        val parts = listOf<FakeSempProjectAgentRepository.() -> Unit>(
            { tasksAnswer = sempFailure() },
            { grantsAnswer = sempFailure() },
        )
        for (part in parts) {
            val fake = FakeSempProjectAgentRepository().apply(part)
            val vm = agent(fake)
            runCurrent()

            assertEquals(SempAgentPhase.READY, vm.state.value.phase)
            assertTrue(vm.state.value.partialFailure)
            assertTrue(vm.state.value.tasks.isEmpty() && vm.state.value.servers.isEmpty())
            vm.close()
        }
    }

    @Test fun `instructions that cannot be read are an error with its reason and retry reads them again`() =
        runTest(dispatcher) {
            val fake = FakeSempProjectAgentRepository()
            fake.guidanceAnswer = sempFailure(FailureKind.NOT_FOUND)
            val vm = agent(fake)
            runCurrent()
            assertEquals(SempAgentPhase.ERROR, vm.state.value.phase)
            assertEquals(FailureKind.NOT_FOUND, vm.state.value.failure)

            fake.guidanceAnswer = RepositoryResult.Content(SempGuidanceDocument(SempGuidance("", "", "", ""), null))
            vm.onAction(SempProjectAgentAction.Retry)
            runCurrent()

            assertEquals(SempAgentPhase.READY, vm.state.value.phase)
            vm.close()
        }

    @Test fun `a changed part is saved with the whole text against the version it was read at`() = runTest(dispatcher) {
        val fake = FakeSempProjectAgentRepository()
        val vm = agent(fake)
        runCurrent()

        vm.leave(SempSection.ALLOWED, "- read\n- write")
        assertEquals(SempSaveState.SAVING, vm.state.value.saveState)
        runCurrent()

        assertEquals(SempGuidance("Help", "- read\n- write", "", "Czech") to "v1", fake.saves.single())
        assertEquals(SempSaveState.SAVED, vm.state.value.saveState)
        assertEquals("- read\n- write", vm.state.value.sections.allowed)

        vm.leave(SempSection.GENERAL, "Short")
        runCurrent()
        assertEquals("v2", fake.saves.last().second)
        assertEquals(SempGuidance("Help", "- read\n- write", "", "Short"), fake.saves.last().first)
        vm.close()
    }

    @Test fun `a part put back to its first text after a save is saved again`() = runTest(dispatcher) {
        val fake = FakeSempProjectAgentRepository()
        val vm = agent(fake)
        runCurrent()

        vm.leave(SempSection.ALLOWED, "- read\n- write")
        runCurrent()
        vm.leave(SempSection.ALLOWED, "- read")
        runCurrent()

        assertEquals(2, fake.saves.size)
        assertEquals(SempGuidance("Help", "- read", "", "Czech") to "v2", fake.saves.last())
        assertEquals(SempSaveState.SAVED, vm.state.value.saveState)
        vm.close()
    }

    @Test fun `a part that did not change is not saved`() = runTest(dispatcher) {
        val fake = FakeSempProjectAgentRepository()
        val vm = agent(fake)
        runCurrent()

        vm.leave(SempSection.PURPOSE, "Help")
        runCurrent()

        assertTrue(fake.saves.isEmpty())
        assertEquals(SempSaveState.IDLE, vm.state.value.saveState)
        vm.close()
    }

    @Test fun `a save that failed is kept and retried with everything typed since`() = runTest(dispatcher) {
        val fake = FakeSempProjectAgentRepository()
        fake.saveAnswer = sempFailure(FailureKind.UNAVAILABLE)
        val vm = agent(fake)
        runCurrent()

        vm.leave(SempSection.PURPOSE, "New purpose")
        runCurrent()
        assertEquals(SempSaveState.FAILED, vm.state.value.saveState)

        fake.saveAnswer = null
        vm.leave(SempSection.NOT_ALLOWED, "- delete")
        runCurrent()

        assertEquals(SempGuidance("New purpose", "- read", "- delete", "Czech"), fake.saves.last().first)
        assertEquals(SempSaveState.SAVED, vm.state.value.saveState)
        vm.close()
    }

    @Test fun `retry save sends what is still unsaved`() = runTest(dispatcher) {
        val fake = FakeSempProjectAgentRepository()
        fake.saveAnswer = sempFailure()
        val vm = agent(fake)
        runCurrent()
        vm.leave(SempSection.PURPOSE, "New purpose")
        runCurrent()

        fake.saveAnswer = null
        vm.onAction(SempProjectAgentAction.RetrySave)
        runCurrent()

        assertEquals(2, fake.saves.size)
        assertEquals(SempSaveState.SAVED, vm.state.value.saveState)
        vm.close()
    }

    @Test fun `a page loaded again keeps unsaved instructions and the version they were written over`() =
        runTest(dispatcher) {
            val fake = FakeSempProjectAgentRepository()
            fake.saveAnswer = sempFailure()
            val vm = agent(fake)
            runCurrent()
            vm.leave(SempSection.PURPOSE, "Mine")
            runCurrent()
            fake.guidanceAnswer =
                RepositoryResult.Content(SempGuidanceDocument(SempGuidance("Help", "Theirs", "", "Czech"), "v7"))

            vm.onAction(SempProjectAgentAction.Retry)
            runCurrent()

            assertEquals(SempSections("Mine", "- read", "", "Czech"), vm.state.value.sections)
            assertEquals(SempSaveState.FAILED, vm.state.value.saveState)
            vm.onAction(SempProjectAgentAction.RetrySave)
            runCurrent()
            assertEquals("v1", fake.saves.last().second)
            vm.close()
        }

    @Test fun `instructions saved while the page loads again are not replaced by the older ones it read`() =
        runTest(dispatcher) {
            val fake = FakeSempProjectAgentRepository()
            val vm = agent(fake)
            runCurrent()
            val rest = CompletableDeferred<Unit>()
            fake.beforeTasks = { rest.await() }

            vm.onAction(SempProjectAgentAction.Retry)
            vm.leave(SempSection.PURPOSE, "Mine", from = "Help")
            runCurrent()
            rest.complete(Unit)
            runCurrent()

            assertEquals("Mine", vm.state.value.sections.purpose)
            vm.leave(SempSection.GENERAL, "Short")
            runCurrent()
            assertEquals(SempGuidance("Mine", "- read", "", "Short") to "v2", fake.saves.last())
            vm.close()
        }

    @Test fun `a finding is not answered while instructions wait to be saved`() = runTest(dispatcher) {
        val fake = FakeSempProjectAgentRepository()
        fake.driftAnswer = RepositoryResult.Content(SempDrift("v1", listOf(behaviorFinding)))
        fake.saveAnswer = sempFailure()
        val vm = agent(fake)
        runCurrent()
        vm.leave(SempSection.PURPOSE, "Mine")
        runCurrent()

        vm.onAction(SempProjectAgentAction.ResolveDrift(SempDriftAnswer.ALLOW))
        runCurrent()

        assertTrue(fake.resolutions.isEmpty())
        assertFalse(vm.state.value.canAnswerFinding)
        assertEquals("Mine", vm.state.value.sections.purpose)
        assertEquals(SempSaveState.FAILED, vm.state.value.saveState)
        vm.close()
    }

    @Test fun `a part typed while a finding is answered is saved after the answer over the version it gave`() =
        runTest(dispatcher) {
            val added = "- read\n- tasks"
            val newer = SempGuidanceDocument(SempGuidance("Help", added, "", "Theirs"), "v9")
            val cases = listOf(
                null to (SempGuidance("Mine", added, "", "Czech") to "v9"),
                SempGuidanceSave.Conflict(newer) to (SempGuidance("Mine", added, "", "Theirs") to "v9"),
            )
            for ((answer, saved) in cases) {
                val fake = FakeSempProjectAgentRepository()
                val vm = answering(fake, answer?.let { RepositoryResult.Content(it) })
                vm.leave(SempSection.PURPOSE, "Mine")
                runCurrent()
                assertTrue(fake.saves.isEmpty())
                assertEquals(SempSaveState.SAVING, vm.state.value.saveState)

                fake.resolveGate?.complete(Unit)
                runCurrent()

                assertEquals(saved, fake.saves.single())
                assertEquals(saved.first.toSections(), vm.state.value.sections)
                val conflicted = answer is SempGuidanceSave.Conflict
                assertEquals(if (conflicted) SempSaveState.CONFLICT else SempSaveState.SAVED, vm.state.value.saveState)
                assertEquals(conflicted, vm.state.value.canAnswerFinding)
                vm.close()
            }
        }

    @Test fun `a typed part that the answer changed too gives way and the other parts are saved`() =
        runTest(dispatcher) {
            val answered = SempSections("Help", "- read\n- tasks", "", "Czech")
            for (typed in listOf(listOf(SempSection.ALLOWED), listOf(SempSection.ALLOWED, SempSection.PURPOSE))) {
                val fake = FakeSempProjectAgentRepository()
                val vm = answering(fake, null)
                typed.forEach { vm.leave(it, "Mine") }

                fake.resolveGate?.complete(Unit)
                runCurrent()

                val purpose = if (SempSection.PURPOSE in typed) "Mine" else "Help"
                assertEquals(typed.drop(1).map { "v9" }, fake.saves.map { it.second })
                assertEquals(answered.copy(purpose = purpose), vm.state.value.sections)
                assertEquals(SempSaveState.CONFLICT, vm.state.value.saveState)

                vm.leave(SempSection.ALLOWED, "Again")
                runCurrent()
                assertEquals(SempSaveState.SAVED, vm.state.value.saveState)
                vm.close()
            }
        }

    @Test fun `a part typed while a finding could not be answered is saved over the version it was written over`() =
        runTest(dispatcher) {
            val fake = FakeSempProjectAgentRepository()
            val vm = answering(fake, sempFailure())
            vm.leave(SempSection.PURPOSE, "Mine")

            fake.resolveGate?.complete(Unit)
            runCurrent()

            assertEquals(SempGuidance("Mine", "- read", "", "Czech") to "v1", fake.saves.single())
            assertTrue(vm.state.value.changeFailed)
            assertEquals("f1", vm.state.value.finding?.id)
            vm.close()
        }

    @Test fun `a page loaded again while a finding is answered shows what the answer gave`() = runTest(dispatcher) {
        val fake = FakeSempProjectAgentRepository()
        val vm = answering(fake, null)
        fake.guidanceAnswer = RepositoryResult.Content(SempGuidanceDocument(SempGuidance("Older", "", "", ""), "v2"))

        vm.onAction(SempProjectAgentAction.Retry)
        runCurrent()
        assertEquals(SempAgentPhase.READY, vm.state.value.phase)
        assertEquals("Help", vm.state.value.sections.purpose)
        assertFalse(vm.state.value.canAnswerFinding)
        vm.onAction(SempProjectAgentAction.ResolveDrift(SempDriftAnswer.DISMISS))
        fake.resolveGate?.complete(Unit)
        runCurrent()

        assertEquals(1, fake.resolutions.size)
        assertNull(vm.state.value.finding)
        assertEquals(SempSections("Help", "- read\n- tasks", "", "Czech"), vm.state.value.sections)
        assertEquals(SempSaveState.SAVED, vm.state.value.saveState)
        vm.close()
    }

    @Test fun `a task switched twice sends one choice after the other and shows what the server took`() =
        runTest(dispatcher) {
            val cases = listOf(
                Triple(sempContent(), sempFailure<Unit>(), false),
                Triple(sempFailure<Unit>(), sempContent(), true),
            )
            for ((first, second, enabled) in cases) {
                val fake = FakeSempProjectAgentRepository()
                fake.tasksAnswer = RepositoryResult.Content(listOf(sempTask("t1")))
                val answers = List(2) { CompletableDeferred<RepositoryResult<Unit>>() }
                fake.heldWrites += answers
                val vm = agent(fake)
                runCurrent()

                vm.onAction(SempProjectAgentAction.SetTask("t1", enabled = false))
                runCurrent()
                vm.onAction(SempProjectAgentAction.SetTask("t1", enabled = true))
                runCurrent()
                assertEquals(listOf("t1" to false), fake.taskWrites)
                assertTrue(vm.state.value.tasks.single().enabled)

                answers[0].complete(first)
                runCurrent()
                assertTrue(vm.state.value.tasks.single().enabled)
                answers[1].complete(second)
                runCurrent()

                assertEquals(listOf("t1" to false, "t1" to true), fake.taskWrites)
                assertEquals(enabled, vm.state.value.tasks.single().enabled)
                assertEquals(!enabled, vm.state.value.changeFailed)
                vm.close()
            }
        }

    @Test fun `instructions that changed meanwhile are taken from the server and the save says so`() =
        runTest(dispatcher) {
            val fake = FakeSempProjectAgentRepository()
            val newer = SempGuidanceDocument(SempGuidance("Newer", "", "", ""), "v7")
            fake.saveAnswer = RepositoryResult.Content(SempGuidanceSave.Conflict(newer))
            val vm = agent(fake)
            runCurrent()

            vm.leave(SempSection.PURPOSE, "Mine")
            runCurrent()

            assertEquals(SempSaveState.CONFLICT, vm.state.value.saveState)
            assertEquals("Newer", vm.state.value.sections.purpose)
            fake.saveAnswer = null
            vm.leave(SempSection.PURPOSE, "Mine again")
            runCurrent()
            assertEquals("v7", fake.saves.last().second)
            vm.close()
        }

    @Test fun `a typed part is saved over newer instructions a save met unless they changed it`() =
        runTest(dispatcher) {
            val help = SempGuidance("Help", "- read", "", "Czech")
            val cases = listOf(
                Triple(SempSection.GENERAL, help.copy(purpose = "Newer"), help.copy("Newer", general = "Later")),
                Triple(SempSection.PURPOSE, help.copy(purpose = "Newer"), help.copy("Newer")),
                Triple(SempSection.PURPOSE, help.copy(general = "Theirs"), help.copy("Later", general = "Theirs")),
                Triple(null, help.copy(general = "Theirs"), help.copy("Mine", general = "Theirs")),
            )
            for ((section, newer, shown) in cases) {
                val fake = FakeSempProjectAgentRepository()
                val save = CompletableDeferred<RepositoryResult<SempGuidanceSave>>()
                fake.heldSaves += save
                val vm = agent(fake)
                runCurrent()
                vm.leave(SempSection.PURPOSE, "Mine")
                runCurrent()
                section?.let { vm.leave(it, "Later") }

                save.complete(RepositoryResult.Content(SempGuidanceSave.Conflict(SempGuidanceDocument(newer, "v7"))))
                runCurrent()

                assertEquals(if (shown == newer) emptyList() else listOf(shown to "v7"), fake.saves.drop(1))
                assertEquals(shown.toSections(), vm.state.value.sections)
                assertEquals(SempSaveState.CONFLICT, vm.state.value.saveState)
                vm.close()
            }
        }

    /**
     * A page on which a save of the purpose brought [theirs] as the general instructions, which said "Czech" before.
     * The purpose is saved over them and nothing waits any more.
     */
    private fun TestScope.changedElsewhere(
        fake: FakeSempProjectAgentRepository,
        theirs: String = "Theirs",
    ): SempProjectAgentViewModel {
        val vm = agent(fake)
        runCurrent()
        val newer = SempGuidance("Help", "- read", "", theirs)
        val conflict = SempGuidanceSave.Conflict(SempGuidanceDocument(newer, "v7"))
        fake.heldSaves += CompletableDeferred(RepositoryResult.Content(conflict))
        vm.leave(SempSection.PURPOSE, "Mine")
        runCurrent()
        assertEquals(SempSections("Mine", "- read", "", theirs), vm.state.value.sections)
        assertEquals(SempSaveState.CONFLICT, vm.state.value.saveState)
        fake.saves.clear()
        return vm
    }

    @Test fun `a draft is saved only over the text it began from`() = runTest(dispatcher) {
        val cases = listOf(
            // The draft gives way, also when it began with white space the server does not keep.
            Triple("Czech", "Mine", null),
            Triple("Czech\n", " Mine", null),
            // It did not change, or it is what the part says by now.
            Triple("Czech", "Czech", null),
            Triple("Czech", "Czech\n", null),
            Triple("Czech", "Theirs ", null),
            Triple("Theirs", "Theirs\n", null),
            // It began from the shown text.
            Triple("Theirs", "Mine", "Mine"),
            Triple("Theirs\n", "Theirs\nand mine\n", "Theirs\nand mine"),
            Triple("Theirs", "", ""),
        )
        for ((from, text, saved) in cases) {
            val case = "$from -> $text"
            val fake = FakeSempProjectAgentRepository()
            val vm = changedElsewhere(fake)

            vm.leave(SempSection.GENERAL, text, from)
            assertEquals(saved ?: "Theirs", vm.state.value.sections.general, case)
            runCurrent()

            assertEquals(listOfNotNull(saved), fake.saves.map { it.first.general }, case)
            assertEquals(saved ?: "Theirs", vm.state.value.sections.general, case)
            val state = if (saved == null) SempSaveState.CONFLICT else SempSaveState.SAVED
            assertEquals(state, vm.state.value.saveState, case)
            vm.close()
        }
    }

    @Test fun `a draft that gives way says so and one that did not change does not`() = runTest(dispatcher) {
        val cases = listOf("Mine" to SempSaveState.CONFLICT, "Czech" to SempSaveState.SAVED)
        for ((text, state) in cases) {
            val fake = FakeSempProjectAgentRepository()
            val vm = changedElsewhere(fake)
            vm.leave(SempSection.ALLOWED, "- write")
            runCurrent()
            assertEquals(SempSaveState.SAVED, vm.state.value.saveState)

            vm.leave(SempSection.GENERAL, text, from = "Czech")
            runCurrent()

            assertEquals(1, fake.saves.size)
            assertEquals("Theirs", vm.state.value.sections.general)
            assertEquals(state, vm.state.value.saveState)
            vm.close()
        }
    }

    @Test fun `a line an answer added stays when a draft that began before it is left`() = runTest(dispatcher) {
        val added = SempGuidance("Help", "- read", "- Never create tasks", "Czech")
        for (leftBeforeAnswer in listOf(true, false)) {
            val fake = FakeSempProjectAgentRepository()
            val saved = SempGuidanceSave.Saved(SempGuidanceDocument(added, "v9"))
            val vm = answering(fake, RepositoryResult.Content(saved), SempDriftAnswer.FORBID)

            if (leftBeforeAnswer) vm.leave(SempSection.NOT_ALLOWED, "- delete", from = "")
            fake.resolveGate?.complete(Unit)
            runCurrent()
            if (!leftBeforeAnswer) vm.leave(SempSection.NOT_ALLOWED, "- delete", from = "")
            runCurrent()

            assertNull(vm.state.value.finding)
            assertTrue(fake.saves.isEmpty())
            assertEquals(added.toSections(), vm.state.value.sections)
            assertEquals(SempSaveState.CONFLICT, vm.state.value.saveState)
            vm.close()
        }
    }

    @Test fun `typing on in a part the person left saves it again before and after the first answer`() =
        runTest(dispatcher) {
            for (answeredFirst in listOf(true, false)) {
                val fake = FakeSempProjectAgentRepository()
                val first = CompletableDeferred<RepositoryResult<SempGuidanceSave>>()
                fake.heldSaves += first
                val vm = agent(fake)
                runCurrent()
                val trimmed = SempGuidance("Mine", "- read", "", "Czech")
                val answer = RepositoryResult.Content(SempGuidanceSave.Saved(SempGuidanceDocument(trimmed, "v2")))

                vm.leave(SempSection.PURPOSE, "Mine\n", from = "Help")
                assertEquals("Mine", vm.state.value.sections.purpose)
                runCurrent()
                if (answeredFirst) first.complete(answer)
                runCurrent()
                vm.leave(SempSection.PURPOSE, "Mine\ntoo", from = "Mine\n")
                assertEquals("Mine\ntoo", vm.state.value.sections.purpose)
                first.complete(answer)
                runCurrent()

                assertEquals(listOf("Mine" to "v1", "Mine\ntoo" to "v2"), fake.saves.map { it.first.purpose to it.second })
                assertEquals("Mine\ntoo", vm.state.value.sections.purpose)
                assertEquals(SempSaveState.SAVED, vm.state.value.saveState)
                vm.close()
            }
        }

    @Test fun `a draft that gives way while another part is saved is told once nothing waits`() = runTest(dispatcher) {
        for (fails in listOf(false, true)) {
            val fake = FakeSempProjectAgentRepository()
            val vm = changedElsewhere(fake)
            val save = CompletableDeferred<RepositoryResult<SempGuidanceSave>>()
            fake.heldSaves += save
            vm.leave(SempSection.ALLOWED, "- write")
            runCurrent()

            vm.leave(SempSection.GENERAL, "Mine", from = "Czech")
            assertEquals(SempSaveState.SAVING, vm.state.value.saveState)
            assertEquals(SempSections("Mine", "- write", "", "Theirs"), vm.state.value.sections)
            val sent = SempGuidance("Mine", "- write", "", "Theirs")
            val taken = RepositoryResult.Content(SempGuidanceSave.Saved(SempGuidanceDocument(sent, "v9")))
            save.complete(if (fails) sempFailure() else taken)
            runCurrent()
            if (fails) {
                assertEquals(SempSaveState.FAILED, vm.state.value.saveState)
                vm.onAction(SempProjectAgentAction.RetrySave)
                runCurrent()
            }

            assertEquals(SempSaveState.CONFLICT, vm.state.value.saveState)
            assertTrue(fake.saves.all { it.first == sent })
            assertEquals(sent.toSections(), vm.state.value.sections)
            vm.close()
        }
    }

    @Test fun `a draft that gives way while a finding could not be answered is told`() = runTest(dispatcher) {
        val fake = FakeSempProjectAgentRepository()
        fake.driftAnswer = RepositoryResult.Content(SempDrift("v1", listOf(behaviorFinding)))
        fake.resolveAnswer = sempFailure()
        fake.resolveGate = CompletableDeferred()
        val vm = changedElsewhere(fake)
        vm.onAction(SempProjectAgentAction.ResolveDrift(SempDriftAnswer.FORBID))
        runCurrent()

        vm.leave(SempSection.GENERAL, "Mine", from = "Czech")
        fake.resolveGate?.complete(Unit)
        runCurrent()

        assertTrue(fake.saves.isEmpty())
        assertTrue(vm.state.value.changeFailed)
        assertEquals("Theirs", vm.state.value.sections.general)
        assertEquals(SempSaveState.CONFLICT, vm.state.value.saveState)
        vm.close()
    }

    @Test fun `a page loaded again tells only of a draft that gave way while it loaded`() = runTest(dispatcher) {
        for ((leaves, state) in listOf(true to SempSaveState.CONFLICT, false to SempSaveState.IDLE)) {
            val fake = FakeSempProjectAgentRepository()
            val vm = changedElsewhere(fake)
            val read = SempGuidance("Mine", "- read", "", "Theirs")
            fake.guidanceAnswer = RepositoryResult.Content(SempGuidanceDocument(read, "v8"))

            vm.onAction(SempProjectAgentAction.Retry)
            if (leaves) vm.leave(SempSection.GENERAL, "My own", from = "Czech")
            runCurrent()

            assertEquals(SempAgentPhase.READY, vm.state.value.phase)
            assertEquals(read.toSections(), vm.state.value.sections)
            assertEquals(state, vm.state.value.saveState)
            assertTrue(fake.saves.isEmpty())
            vm.close()
        }
    }

    @Test fun `a drift finding of Semp's behaviour can be allowed which adds its line to the instructions`() =
        runTest(dispatcher) {
            val fake = FakeSempProjectAgentRepository()
            fake.driftAnswer = RepositoryResult.Content(SempDrift("v1", listOf(behaviorFinding)))
            val vm = agent(fake)
            runCurrent()
            val finding = vm.state.value.finding
            assertEquals("Creates tasks from issues", finding?.claim)
            assertTrue(finding?.canAllow == true && finding.canForbid)

            vm.onAction(SempProjectAgentAction.ResolveDrift(SempDriftAnswer.ALLOW))
            runCurrent()

            assertEquals(Triple("f1", SempDriftChoice.ALLOW, "v1"), fake.resolutions.single())
            assertNull(vm.state.value.finding)
            assertEquals("- read\n- tasks", vm.state.value.sections.allowed)
            assertEquals(SempSaveState.SAVED, vm.state.value.saveState)
            vm.close()
        }

    @Test fun `a permission finding can only be closed and a closed one does not touch the instructions`() =
        runTest(dispatcher) {
            val fake = FakeSempProjectAgentRepository()
            fake.driftAnswer = RepositoryResult.Content(SempDrift("v1", listOf(permissionFinding)))
            val vm = agent(fake)
            runCurrent()
            val finding = vm.state.value.finding
            assertTrue(finding?.canAllow == false && !finding.canForbid && finding.blocking)

            vm.onAction(SempProjectAgentAction.ResolveDrift(SempDriftAnswer.ALLOW))
            runCurrent()
            assertTrue(fake.resolutions.isEmpty())
            assertEquals(SempSaveState.IDLE, vm.state.value.saveState)
            assertTrue(vm.state.value.changeFailed)

            vm.onAction(SempProjectAgentAction.ResolveDrift(SempDriftAnswer.DISMISS))
            runCurrent()
            assertEquals(SempDriftChoice.DISMISS, fake.resolutions.single().second)
            assertNull(vm.state.value.finding)
            vm.close()
        }

    @Test fun `a finding resolved against older instructions keeps the finding and takes the newer text`() =
        runTest(dispatcher) {
            val fake = FakeSempProjectAgentRepository()
            fake.driftAnswer = RepositoryResult.Content(SempDrift("v1", listOf(behaviorFinding)))
            fake.resolveAnswer = RepositoryResult.Content(
                SempGuidanceSave.Conflict(SempGuidanceDocument(SempGuidance("Newer", "", "", ""), "v5")),
            )
            val vm = agent(fake)
            runCurrent()

            vm.onAction(SempProjectAgentAction.ResolveDrift(SempDriftAnswer.FORBID))
            runCurrent()

            assertEquals(SempSaveState.CONFLICT, vm.state.value.saveState)
            assertEquals("Newer", vm.state.value.sections.purpose)
            assertEquals("f1", vm.state.value.finding?.id)
            vm.close()
        }

    @Test fun `a tool switches at once and goes back when the server refuses it`() = runTest(dispatcher) {
        val fake = FakeSempProjectAgentRepository()
        fake.grantsAnswer = RepositoryResult.Content(listOf(grant("g1", "s1")))
        val vm = agent(fake)
        runCurrent()

        vm.onAction(SempProjectAgentAction.SetTool("g1", granted = true))
        assertTrue(vm.state.value.servers.single().tools.single().granted)
        runCurrent()
        assertEquals(Triple("p1", "g1", true), fake.grantWrites.single())
        assertFalse(vm.state.value.changeFailed)

        fake.writeAnswer = sempFailure()
        vm.onAction(SempProjectAgentAction.SetTool("g1", granted = false))
        runCurrent()
        assertTrue(vm.state.value.servers.single().tools.single().granted)
        assertTrue(vm.state.value.changeFailed)
        vm.onAction(SempProjectAgentAction.DismissFailure)
        assertFalse(vm.state.value.changeFailed)
        vm.close()
    }

    @Test fun `an automatic task switches at once and goes back when the server refuses it`() = runTest(dispatcher) {
        val fake = FakeSempProjectAgentRepository()
        fake.tasksAnswer = RepositoryResult.Content(listOf(sempTask("t1")))
        val vm = agent(fake)
        runCurrent()

        vm.onAction(SempProjectAgentAction.SetTask("t1", enabled = false))
        assertFalse(vm.state.value.tasks.single().enabled)
        runCurrent()
        assertEquals("t1" to false, fake.taskWrites.single())

        fake.writeAnswer = sempFailure()
        vm.onAction(SempProjectAgentAction.SetTask("t1", enabled = true))
        runCurrent()
        assertFalse(vm.state.value.tasks.single().enabled)
        assertTrue(vm.state.value.changeFailed)
        vm.close()
    }

    @Test fun `a task opens its thread and a run opens itself and a task without a thread opens nothing`() =
        runTest(dispatcher) {
            val fake = FakeSempProjectAgentRepository()
            fake.tasksAnswer = RepositoryResult.Content(listOf(sempTask("t1"), sempTask("t2", thread = null)))
            val runs = FakeSempRunRepository(
                projectRunsAnswer = RepositoryResult.Content(
                    listOf(projectRun("r1", "m1", SempRunTrigger.TICK, done, null)),
                ),
            )
            val vm = agent(fake, runs)
            val effects = effectsOf(vm)
            runCurrent()

            vm.onAction(SempProjectAgentAction.OpenTask("t1"))
            vm.onAction(SempProjectAgentAction.OpenTask("t2"))
            vm.onAction(SempProjectAgentAction.OpenRun("r1:m1"))
            runCurrent()

            assertEquals(
                listOf(SempProjectAgentEffect.OpenThread("th-t1"), SempProjectAgentEffect.OpenRun("r1", "m1")),
                effects,
            )
            vm.close()
        }

    @Test fun `a closed page ignores actions`() = runTest(dispatcher) {
        val fake = FakeSempProjectAgentRepository()
        val vm = agent(fake)
        runCurrent()
        vm.close()

        vm.leave(SempSection.PURPOSE, "Late")
        runCurrent()

        assertTrue(fake.saves.isEmpty())
    }
}
