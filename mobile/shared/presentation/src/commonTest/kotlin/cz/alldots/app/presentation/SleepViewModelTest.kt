package cz.alldots.app.presentation

import androidx.lifecycle.ViewModelStore
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SleepSettingsChange
import cz.alldots.app.domain.SleepShortcutTrigger
import cz.alldots.app.domain.SleepTriggerAnchor
import cz.alldots.app.domain.SleepTriggerKind
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class SleepViewModelTest : MainDispatcherTest() {
    private fun sleep(
        repository: FakeSleepRepository,
        night: String? = "2026-10-16",
        startOnNight: Boolean = false,
    ) = SleepViewModelFactory(repository).sleepViewModel(night, startOnNight)

    @Test fun `starts loading and then shows the settings plans and night`() = runTest(dispatcher) {
        val vm = sleep(FakeSleepRepository(sleepContent()))
        assertEquals(SleepPhase.LOADING, vm.state.value.phase)
        runCurrent()
        val state = vm.state.value
        assertEquals(SleepPhase.READY, state.phase)
        assertEquals(SleepScreen.MAIN, state.screen)
        assertTrue(state.isRoot)
        assertEquals(listOf("p1", "p2"), state.plans.map { it.id })
        assertEquals(listOf(1, 2, 3, 4, 5), state.plans.first().wakeDays)
        assertEquals(465, state.plans.first().durationMinutes)
        assertEquals(480, state.goalMinutes)
        assertEquals(listOf(420, 450, 480, 510, 540), state.goalOptions)
        assertEquals(listOf(15, 30, 45, 60), state.reminderLeadOptions)
        assertEquals(SleepAlarmSound.MORNING, state.alarmSound)
        assertEquals(22 * 60 + 30, state.night?.reminderMinutes)
        assertNull(state.editor)
        assertNull(state.nightDraft)
        vm.close()
    }

    @Test fun `the reminder time is absent while the reminder is off`() = runTest(dispatcher) {
        val off = sleepSettings().copy(prepReminder = false)
        val vm = sleep(FakeSleepRepository(sleepContent(sleepOverview(settings = off))))
        runCurrent()
        assertNull(vm.state.value.night?.reminderMinutes)
        vm.close()
    }

    @Test fun `a load failure keeps its reason and retry loads again`() = runTest(dispatcher) {
        val repository = FakeSleepRepository(sleepUnavailable(), sleepContent())
        val vm = sleep(repository)
        runCurrent()
        assertEquals(SleepPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)
        vm.onAction(SleepAction.Retry)
        assertEquals(SleepPhase.LOADING, vm.state.value.phase)
        runCurrent()
        assertEquals(SleepPhase.READY, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        assertEquals(2, repository.overviewCalls)
        vm.close()
    }

    @Test fun `an unexpected exception is an error without a reason`() = runTest(dispatcher) {
        val vm = sleep(FakeSleepRepository(sleepContent(), crash = true))
        runCurrent()
        assertEquals(SleepPhase.ERROR, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `a load that answers after close never publishes`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val vm = sleep(FakeSleepRepository(sleepContent(), gate = gate))
        runCurrent()
        vm.close()
        gate.complete(Unit)
        runCurrent()
        assertEquals(SleepPhase.LOADING, vm.state.value.phase)
        assertTrue(vm.state.value.plans.isEmpty())
    }

    @Test fun `an older load that answers late does not replace a newer one`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val repository =
            FakeSleepRepository(sleepContent(sleepOverview(plans = listOf(sleepWeekdayPlan()))), gate = gate)
        val vm = sleep(repository)
        runCurrent()
        repository.gate = null
        vm.onAction(SleepAction.Retry)
        runCurrent()
        assertEquals(SleepPhase.READY, vm.state.value.phase)
        gate.complete(Unit)
        runCurrent()
        assertEquals(SleepPhase.READY, vm.state.value.phase)
        assertEquals(1, vm.state.value.plans.size)
        vm.close()
    }

    @Test fun `back at the root does nothing and a picker goes back to the overview`() = runTest(dispatcher) {
        val vm = sleep(FakeSleepRepository(sleepContent()))
        runCurrent()
        vm.onAction(SleepAction.Back)
        assertEquals(SleepScreen.MAIN, vm.state.value.screen)
        vm.onAction(SleepAction.Open(SleepScreen.SOUND))
        assertFalse(vm.state.value.isRoot)
        vm.onAction(SleepAction.Back)
        assertEquals(SleepScreen.MAIN, vm.state.value.screen)
        assertTrue(vm.state.value.isRoot)
        vm.close()
    }

    @Test fun `opening on the night makes it the root and the overview a step in`() = runTest(dispatcher) {
        val vm = sleep(FakeSleepRepository(sleepContent()), startOnNight = true)
        runCurrent()
        assertEquals(SleepScreen.NIGHT, vm.state.value.screen)
        assertTrue(vm.state.value.isRoot)
        vm.onAction(SleepAction.Back)
        assertEquals(SleepScreen.NIGHT, vm.state.value.screen)
        vm.onAction(SleepAction.Open(SleepScreen.MAIN))
        assertEquals(SleepScreen.MAIN, vm.state.value.screen)
        assertFalse(vm.state.value.isRoot)
        vm.onAction(SleepAction.Open(SleepScreen.GOAL))
        vm.onAction(SleepAction.Back)
        assertEquals(SleepScreen.MAIN, vm.state.value.screen)
        vm.onAction(SleepAction.Back)
        assertEquals(SleepScreen.NIGHT, vm.state.value.screen)
        vm.close()
    }

    @Test fun `a night start without a valid night opens the overview`() = runTest(dispatcher) {
        val vm = sleep(FakeSleepRepository(sleepContent()), night = "garbage", startOnNight = true)
        runCurrent()
        assertEquals(SleepScreen.MAIN, vm.state.value.screen)
        assertTrue(vm.state.value.isRoot)
        vm.onAction(SleepAction.Open(SleepScreen.NIGHT))
        assertEquals(SleepScreen.MAIN, vm.state.value.screen)
        vm.close()
    }

    @Test fun `a switch shows at once is written and the overview is read again`() = runTest(dispatcher) {
        val after = sleepContent(sleepOverview(settings = sleepSettings().copy(muteSemp = false)))
        val repository = FakeSleepRepository(sleepContent(), after)
        val vm = sleep(repository)
        runCurrent()
        vm.onAction(SleepAction.SetSwitch(SleepSwitch.MUTE_SEMP, on = false))
        vm.onAction(SleepAction.CommitSettings)
        assertFalse(vm.state.value.muteSemp)
        assertTrue(vm.state.value.saving)
        runCurrent()
        assertFalse(vm.state.value.saving)
        assertFalse(vm.state.value.muteSemp)
        assertTrue(repository.writes.single().contains("muteSemp=false"))
        assertEquals(2, repository.overviewCalls)
        vm.close()
    }

    @Test fun `a change of the settings is shown but not written until it is committed`() = runTest(dispatcher) {
        val repository = FakeSleepRepository(sleepContent())
        val vm = sleep(repository)
        runCurrent()
        vm.onAction(SleepAction.SetSwitch(SleepSwitch.MUTE_SEMP, on = false))
        vm.onAction(SleepAction.PickSound(SleepAlarmSound.PIANO))
        runCurrent()
        assertFalse(vm.state.value.muteSemp)
        assertEquals(SleepAlarmSound.PIANO, vm.state.value.alarmSound)
        assertTrue(repository.writes.isEmpty())
        vm.onAction(SleepAction.CommitSettings)
        runCurrent()
        val write = repository.writes.single()
        assertTrue(write.contains("muteSemp=false"))
        assertTrue(write.contains("alarmSound=PIANO"))
        vm.close()
    }

    @Test fun `discarding the settings shows them as the server has them and writes nothing`() = runTest(dispatcher) {
        val repository = FakeSleepRepository(sleepContent())
        val vm = sleep(repository)
        runCurrent()
        val before = vm.state.value
        vm.onAction(SleepAction.SetSwitch(SleepSwitch.ENABLED, on = false))
        vm.onAction(SleepAction.PickMinutes(SleepMinutesChoice.GOAL, 450))
        vm.onAction(SleepAction.DiscardSettings)
        vm.onAction(SleepAction.CommitSettings)
        runCurrent()
        assertEquals(before.enabled, vm.state.value.enabled)
        assertEquals(before.goalMinutes, vm.state.value.goalMinutes)
        assertTrue(repository.writes.isEmpty())
        vm.close()
    }

    @Test fun `committing settings nobody changed writes nothing`() = runTest(dispatcher) {
        val repository = FakeSleepRepository(sleepContent())
        val vm = sleep(repository)
        runCurrent()
        vm.onAction(SleepAction.SetSwitch(SleepSwitch.ENABLED, on = true))
        vm.onAction(SleepAction.CommitSettings)
        runCurrent()
        assertTrue(repository.writes.isEmpty())
        assertFalse(vm.state.value.saving)
        vm.close()
    }

    @Test fun `a switch changed during the write shows at once and a failed write undoes only the written ones`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val repository = FakeSleepRepository(
                sleepContent(),
                writeAnswer = RepositoryResult.Failure(FailureKind.REJECTED),
            )
            val vm = sleep(repository)
            runCurrent()
            vm.onAction(SleepAction.SetSwitch(SleepSwitch.MUTE_SEMP, on = false))
            repository.gate = gate
            vm.onAction(SleepAction.CommitSettings)
            runCurrent()
            assertTrue(vm.state.value.saving)
            vm.onAction(SleepAction.SetSwitch(SleepSwitch.ALARM_SNOOZE, on = false))
            assertFalse(vm.state.value.alarmSnooze)
            gate.complete(Unit)
            runCurrent()
            assertTrue(vm.state.value.muteSemp)
            assertFalse(vm.state.value.alarmSnooze)
            assertEquals(FailureKind.REJECTED, vm.state.value.saveFailure)
            assertEquals(1, repository.writes.size)
            vm.close()
        }

    @Test fun `every switch of the overview writes its own setting`() = runTest(dispatcher) {
        val expected = mapOf(
            SleepSwitch.ENABLED to ("enabled=false" to false),
            SleepSwitch.MUTE_SEMP to ("muteSemp=false" to false),
            SleepSwitch.ALARM_SNOOZE to ("alarmSnooze=false" to false),
            SleepSwitch.PREP_REMINDER to ("prepReminder=false" to false),
            SleepSwitch.TURNS_OFF_SLEEP_FOCUS to ("turnsOffSleepFocus=true" to true),
        )
        assertEquals(SleepSwitch.entries.toSet(), expected.keys)
        for ((target, write) in expected) {
            val (field, on) = write
            val repository = FakeSleepRepository(sleepContent())
            val vm = sleep(repository)
            runCurrent()
            vm.onAction(SleepAction.SetSwitch(target, on = on))
            vm.onAction(SleepAction.CommitSettings)
            runCurrent()
            assertTrue(repository.writes.single().contains(field), "$target wrote ${repository.writes}")
            vm.close()
        }
    }

    @Test fun `a refused settings write is reverted and reported`() = runTest(dispatcher) {
        val repository = FakeSleepRepository(
            sleepContent(),
            writeAnswer = RepositoryResult.Failure(FailureKind.REJECTED),
        )
        val vm = sleep(repository)
        runCurrent()
        vm.onAction(SleepAction.SetSwitch(SleepSwitch.ENABLED, on = false))
        vm.onAction(SleepAction.CommitSettings)
        assertFalse(vm.state.value.enabled)
        runCurrent()
        assertTrue(vm.state.value.enabled)
        assertTrue(vm.state.value.saveFailed)
        assertEquals(FailureKind.REJECTED, vm.state.value.saveFailure)
        assertFalse(vm.state.value.saving)
        assertEquals(1, repository.overviewCalls)
        vm.onAction(SleepAction.DismissSaveFailure)
        assertFalse(vm.state.value.saveFailed)
        assertNull(vm.state.value.saveFailure)
        vm.close()
    }

    @Test fun `a write that crashes is an unexpected save failure`() = runTest(dispatcher) {
        val repository = FakeSleepRepository(sleepContent())
        val vm = sleep(repository)
        runCurrent()
        repository.crash = true
        vm.onAction(SleepAction.SetSwitch(SleepSwitch.MUTE_SEMP, on = false))
        vm.onAction(SleepAction.CommitSettings)
        runCurrent()
        assertTrue(vm.state.value.saveFailed)
        assertNull(vm.state.value.saveFailure)
        assertTrue(vm.state.value.muteSemp)
        vm.close()
    }

    @Test fun `changes made during a write are written after it and no view opens meanwhile`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val written = sleepOverview(settings = sleepSettings().copy(alarmSnooze = false))
        val repository = FakeSleepRepository(sleepContent(), sleepContent(written))
        val vm = sleep(repository)
        runCurrent()
        repository.gate = gate
        vm.onAction(SleepAction.SetSwitch(SleepSwitch.ALARM_SNOOZE, on = false))
        vm.onAction(SleepAction.CommitSettings)
        runCurrent()
        vm.onAction(SleepAction.SetSwitch(SleepSwitch.PREP_REMINDER, on = false))
        vm.onAction(SleepAction.CommitSettings)
        vm.onAction(SleepAction.Open(SleepScreen.GOAL))
        assertEquals(SleepScreen.MAIN, vm.state.value.screen)
        assertFalse(vm.state.value.prepReminder)
        assertEquals(1, repository.settingsWrites.size)
        gate.complete(Unit)
        runCurrent()
        assertEquals(
            listOf(SleepSettingsChange(alarmSnooze = false), SleepSettingsChange(prepReminder = false)),
            repository.settingsWrites,
        )
        vm.close()
    }

    @Test fun `a failed read after a written change is a load failure and not a failed save`() = runTest(dispatcher) {
        val written = sleepOverview(settings = sleepSettings().copy(muteSemp = false))
        val repository = FakeSleepRepository(sleepContent(), sleepUnavailable(), sleepContent(written))
        val vm = sleep(repository)
        runCurrent()
        vm.onAction(SleepAction.SetSwitch(SleepSwitch.MUTE_SEMP, on = false))
        vm.onAction(SleepAction.CommitSettings)
        runCurrent()
        val state = vm.state.value
        assertFalse(state.saveFailed)
        assertNull(state.saveFailure)
        assertEquals(SleepPhase.ERROR, state.phase)
        assertEquals(FailureKind.UNAVAILABLE, state.failure)
        assertFalse(state.saving)
        assertEquals(1, repository.writes.size)
        vm.onAction(SleepAction.Retry)
        runCurrent()
        assertEquals(SleepPhase.READY, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        assertFalse(vm.state.value.muteSemp)
        assertEquals(1, repository.writes.size)
        vm.close()
    }

    @Test fun `picking a goal goes back to the overview and writes it`() = runTest(dispatcher) {
        val repository = FakeSleepRepository(sleepContent())
        val vm = sleep(repository)
        runCurrent()
        vm.onAction(SleepAction.Open(SleepScreen.GOAL))
        assertEquals(SleepScreen.GOAL, vm.state.value.screen)
        vm.onAction(SleepAction.PickMinutes(SleepMinutesChoice.GOAL, 450))
        vm.onAction(SleepAction.CommitSettings)
        assertEquals(SleepScreen.MAIN, vm.state.value.screen)
        assertEquals(450, vm.state.value.goalMinutes)
        runCurrent()
        assertTrue(repository.writes.single().contains("goalMinutes=450"))
        vm.close()
    }

    @Test fun `a goal the settings do not accept is refused and reverted`() = runTest(dispatcher) {
        val repository = FakeSleepRepository(sleepContent())
        val vm = sleep(repository)
        runCurrent()
        vm.onAction(SleepAction.PickMinutes(SleepMinutesChoice.GOAL, 400))
        vm.onAction(SleepAction.CommitSettings)
        runCurrent()
        assertEquals(480, vm.state.value.goalMinutes)
        assertEquals(FailureKind.REJECTED, vm.state.value.saveFailure)
        assertTrue(repository.writes.isEmpty())
        vm.close()
    }

    @Test fun `picking a sound and a lead writes them`() = runTest(dispatcher) {
        val repository = FakeSleepRepository(sleepContent())
        val vm = sleep(repository)
        runCurrent()
        vm.onAction(SleepAction.PickSound(SleepAlarmSound.PIANO))
        vm.onAction(SleepAction.CommitSettings)
        runCurrent()
        vm.onAction(SleepAction.PickMinutes(SleepMinutesChoice.REMINDER_LEAD, 45))
        vm.onAction(SleepAction.CommitSettings)
        runCurrent()
        assertTrue(repository.writes[0].contains("alarmSound=PIANO"))
        assertTrue(repository.writes[1].contains("prepReminderMinutes=45"))
        vm.close()
    }

    private val windDown = SleepTriggerItem("t1", SleepTriggerMoment.ALARM, -15, "wind-down", SleepTriggerType.CUSTOM)
    private val sleepModeOn =
        SleepTriggerItem("t2", SleepTriggerMoment.BEDTIME, 0, "sleep-on", SleepTriggerType.SLEEP_MODE_ON)

    @Test fun `a value picked while a write runs is shown at once and written after it`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val repository = FakeSleepRepository(sleepContent(), keepsSettingsWrites = true)
        val vm = sleep(repository)
        runCurrent()
        repository.gate = gate
        vm.onAction(SleepAction.SetSwitch(SleepSwitch.ALARM_SNOOZE, on = false))
        vm.onAction(SleepAction.CommitSettings)
        runCurrent()
        val goal = vm.state.value.goalOptions.first { it != vm.state.value.goalMinutes }
        vm.onAction(SleepAction.PickMinutes(SleepMinutesChoice.GOAL, goal))
        assertEquals(goal, vm.state.value.goalMinutes)
        vm.onAction(SleepAction.CommitSettings)
        gate.complete(Unit)
        runCurrent()
        assertEquals(SleepSettingsChange(goalMinutes = goal), repository.settingsWrites.last())
        assertEquals(goal, vm.state.value.goalMinutes)
        vm.close()
    }

    private fun skipping(vararg ids: String) =
        sleepContent(sleepOverview(night = sleepFridayNight().copy(skippedTriggerIds = ids.toList())))

    @Test fun `the shortcut triggers of the settings are shown at once and written with them`() = runTest(dispatcher) {
        val repository = FakeSleepRepository(sleepContent())
        val vm = sleep(repository)
        runCurrent()
        assertEquals(emptyList(), vm.state.value.shortcutTriggers)

        vm.onAction(SleepAction.Triggers.Replace(listOf(windDown, sleepModeOn)))
        assertEquals(listOf(windDown, sleepModeOn), vm.state.value.shortcutTriggers)
        assertTrue(repository.writes.isEmpty())
        vm.onAction(SleepAction.CommitSettings)
        runCurrent()

        val expected = listOf(
            SleepShortcutTrigger("t1", SleepTriggerAnchor.ALARM, -15, "wind-down", SleepTriggerKind.CUSTOM),
            SleepShortcutTrigger("t2", SleepTriggerAnchor.BEDTIME, 0, "sleep-on", SleepTriggerKind.SLEEP_MODE_ON),
        )
        assertEquals(expected, repository.settingsWrites.single().shortcutTriggers)
        vm.close()
    }

    @Test fun `shortcut triggers the settings cannot hold are refused and change nothing`() = runTest(dispatcher) {
        val refused = mapOf(
            "an offset beyond eight hours" to listOf(windDown.copy(offsetMinutes = 481)),
            "an empty code" to listOf(windDown.copy(code = "")),
            "one id twice" to listOf(windDown, windDown.copy(code = "other")),
            "more than thirty-two triggers" to List(33) { windDown.copy(id = "t$it") },
        )
        for ((reason, triggers) in refused) {
            val repository = FakeSleepRepository(sleepContent())
            val vm = sleep(repository)
            runCurrent()

            vm.onAction(SleepAction.Triggers.Replace(triggers))
            vm.onAction(SleepAction.CommitSettings)
            runCurrent()

            assertEquals(FailureKind.REJECTED, vm.state.value.saveFailure, reason)
            assertEquals(emptyList(), vm.state.value.shortcutTriggers, reason)
            assertTrue(repository.writes.isEmpty(), reason)
            vm.close()
        }
    }

    @Test fun `a trigger turned off for the night is shown at once and the night is written`() = runTest(dispatcher) {
        val repository = FakeSleepRepository(sleepContent(), skipping("t1"))
        val vm = sleep(repository)
        runCurrent()
        assertEquals(emptyList(), vm.state.value.night?.skippedTriggerIds)

        vm.onAction(SleepAction.Triggers.SetSkipped("t1", skipped = true))
        assertEquals(listOf("t1"), vm.state.value.night?.skippedTriggerIds)
        runCurrent()

        val write = repository.writes.single()
        assertTrue(write.startsWith("night:2026-10-16:"), write)
        assertTrue(write.contains("skippedTriggerIds=[t1]"), write)
        assertEquals(listOf("t1"), vm.state.value.night?.skippedTriggerIds)
        vm.close()
    }

    @Test fun `a trigger turned back on is dropped from the list of the night`() = runTest(dispatcher) {
        val repository = FakeSleepRepository(skipping("t1", "t2"), skipping("t2"))
        val vm = sleep(repository)
        runCurrent()

        vm.onAction(SleepAction.Triggers.SetSkipped("t1", skipped = false))
        assertEquals(listOf("t2"), vm.state.value.night?.skippedTriggerIds)
        runCurrent()

        assertTrue(repository.writes.single().contains("skippedTriggerIds=[t2]"), repository.writes.toString())
        vm.close()
    }

    @Test fun `turning a trigger off that is off already or on that is on writes nothing`() = runTest(dispatcher) {
        val repository = FakeSleepRepository(skipping("t1"))
        val vm = sleep(repository)
        runCurrent()

        vm.onAction(SleepAction.Triggers.SetSkipped("t1", skipped = true))
        vm.onAction(SleepAction.Triggers.SetSkipped("t2", skipped = false))
        runCurrent()

        assertTrue(repository.writes.isEmpty())
        assertEquals(1, repository.overviewCalls)
        vm.close()
    }

    @Test fun `a toggle made while a write runs stays shown through that write's refresh`() = runTest(dispatcher) {
        val repository = FakeSleepRepository(sleepContent(), skipping("t1"), skipping("t1", "t2"))
        val vm = sleep(repository)
        runCurrent()
        val shown = mutableListOf<List<String>?>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            vm.state.collect { shown += it.night?.skippedTriggerIds }
        }

        vm.onAction(SleepAction.Triggers.SetSkipped("t1", skipped = true))
        vm.onAction(SleepAction.Triggers.SetSkipped("t2", skipped = true))
        runCurrent()

        assertEquals(2, repository.writes.size, repository.writes.toString())
        assertTrue(repository.writes.last().contains("skippedTriggerIds=[t1, t2]"), repository.writes.toString())
        val afterSecondToggle = shown.dropWhile { it != listOf("t1", "t2") }
        assertTrue(afterSecondToggle.isNotEmpty(), shown.toString())
        assertTrue(afterSecondToggle.all { it == listOf("t1", "t2") }, shown.toString())
        vm.close()
    }

    @Test fun `when the writes of two toggles both fail the night shows what the server has`() = runTest(dispatcher) {
        val repository = FakeSleepRepository(
            sleepContent(),
            writeAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE),
        )
        val vm = sleep(repository)
        runCurrent()

        vm.onAction(SleepAction.Triggers.SetSkipped("t1", skipped = true))
        vm.onAction(SleepAction.Triggers.SetSkipped("t2", skipped = true))
        assertEquals(listOf("t1", "t2"), vm.state.value.night?.skippedTriggerIds)
        runCurrent()

        assertEquals(2, repository.writes.size, repository.writes.toString())
        assertEquals(emptyList(), vm.state.value.night?.skippedTriggerIds)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.saveFailure)
        vm.close()
    }

    @Test fun `a retry while a trigger write runs shows the night as the server has it`() = runTest(dispatcher) {
        val repository = FakeSleepRepository(sleepContent())
        val vm = sleep(repository)
        runCurrent()
        val gate = CompletableDeferred<Unit>()
        repository.gate = gate
        vm.onAction(SleepAction.Triggers.SetSkipped("t1", skipped = true))
        runCurrent()

        repository.gate = null
        vm.onAction(SleepAction.Retry)
        runCurrent()
        gate.complete(Unit)
        runCurrent()

        assertEquals(SleepPhase.READY, vm.state.value.phase)
        assertEquals(emptyList(), vm.state.value.night?.skippedTriggerIds)
        vm.close()
    }

    @Test fun `a refused night write puts the trigger back as the server has it`() = runTest(dispatcher) {
        val repository = FakeSleepRepository(
            sleepContent(),
            writeAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE),
        )
        val vm = sleep(repository)
        runCurrent()

        vm.onAction(SleepAction.Triggers.SetSkipped("t1", skipped = true))
        assertEquals(listOf("t1"), vm.state.value.night?.skippedTriggerIds)
        runCurrent()

        assertEquals(emptyList(), vm.state.value.night?.skippedTriggerIds)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.saveFailure)
        vm.close()
    }

    @Test fun `a closed model ignores actions`() = runTest(dispatcher) {
        val repository = FakeSleepRepository(sleepContent())
        val vm = sleep(repository)
        runCurrent()
        vm.close()
        vm.onAction(SleepAction.SetSwitch(SleepSwitch.ENABLED, on = false))
        vm.onAction(SleepAction.CommitSettings)
        vm.onAction(SleepAction.Draft.EditPlan("p1"))
        vm.onAction(SleepAction.Retry)
        runCurrent()
        assertNull(vm.state.value.editor)
        assertEquals(SleepPhase.READY, vm.state.value.phase)
        assertTrue(repository.writes.isEmpty())
        assertEquals(1, repository.overviewCalls)
    }

    @Test fun `clearing the store ends the model like close`() = runTest(dispatcher) {
        val store = ViewModelStore()
        val vm = store.provide { sleep(FakeSleepRepository(sleepContent())) }
        runCurrent()
        store.clear()
        assertTrue(vm.isClosed)
    }

    @Test fun `closing while a write is in flight publishes nothing more`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val repository = FakeSleepRepository(sleepContent())
        val vm = sleep(repository)
        runCurrent()
        repository.gate = gate
        vm.onAction(SleepAction.SetSwitch(SleepSwitch.MUTE_SEMP, on = false))
        vm.onAction(SleepAction.CommitSettings)
        runCurrent()
        vm.close()
        gate.complete(Unit)
        runCurrent()
        assertTrue(vm.state.value.saving)
        assertEquals(1, repository.overviewCalls)
    }
}
