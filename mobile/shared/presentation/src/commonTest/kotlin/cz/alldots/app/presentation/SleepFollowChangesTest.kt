package cz.alldots.app.presentation

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** A sleep page that stays open reads again after the writes of its window, once it asked to follow them. */
@OptIn(ExperimentalCoroutinesApi::class)
class SleepFollowChangesTest : MainDispatcherTest() {
    private val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 8)
    private val onePlan = sleepContent(sleepOverview(plans = listOf(sleepWeekdayPlan())))

    private fun sleep(repository: FakeSleepRepository, startOnNight: Boolean = false) =
        SleepViewModelFactory(repository, changes).sleepViewModel("2026-10-16", startOnNight)

    @Test fun `it reads again only after it was asked to follow the changes`() = runTest(dispatcher) {
        val repository = FakeSleepRepository(sleepContent(), onePlan)
        val vm = sleep(repository)
        runCurrent()
        changes.emit(Unit)
        runCurrent()
        assertEquals(1, repository.overviewCalls)

        vm.onAction(SleepAction.FollowChanges)
        vm.onAction(SleepAction.FollowChanges)
        runCurrent()
        changes.emit(Unit)
        runCurrent()
        assertEquals(2, repository.overviewCalls)
        assertEquals(listOf("p1"), vm.state.value.plans.map { it.id })
        vm.close()
    }

    @Test fun `a change during a load is read once the load has shown its result`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val repository = FakeSleepRepository(sleepContent(), onePlan, gate = gate)
        val vm = sleep(repository)
        vm.onAction(SleepAction.FollowChanges)
        runCurrent()
        changes.emit(Unit)
        changes.emit(Unit)
        runCurrent()
        assertEquals(1, repository.overviewCalls)

        gate.complete(Unit)
        runCurrent()
        assertEquals(2, repository.overviewCalls)
        assertEquals(listOf("p1"), vm.state.value.plans.map { it.id })
        vm.close()
    }

    @Test fun `a retry over a shown overview neither loses a change nor answers over a newer read`() =
        runTest(dispatcher) {
            val held = CompletableDeferred<Unit>()
            val repository = FakeSleepRepository(sleepContent(), sleepUnavailable(), onePlan)
            val vm = sleep(repository)
            vm.onAction(SleepAction.FollowChanges)
            runCurrent()
            repository.gate = held
            vm.onAction(SleepAction.Retry)
            runCurrent()
            repository.gate = null
            changes.emit(Unit)
            runCurrent()
            held.complete(Unit)
            runCurrent()
            assertEquals(SleepPhase.READY, vm.state.value.phase)
            assertEquals(listOf("p1"), vm.state.value.plans.map { it.id })
            vm.close()
        }

    @Test fun `a write during a retry stops the older read and is read after itself`() = runTest(dispatcher) {
        for (isRefused in listOf(false, true)) {
            val held = CompletableDeferred<Unit>()
            val repository = FakeSleepRepository(sleepContent(), sleepUnavailable(), onePlan)
            if (isRefused) repository.writeAnswer = sleepUnavailable()
            val vm = sleep(repository)
            runCurrent()
            repository.gate = held
            vm.onAction(SleepAction.Retry)
            runCurrent()
            repository.gate = null
            vm.onAction(SleepAction.SetSwitch(SleepSwitch.MUTE_SEMP, false))
            vm.onAction(SleepAction.CommitSettings)
            runCurrent()
            held.complete(Unit)
            runCurrent()
            assertEquals(SleepPhase.READY, vm.state.value.phase)
            assertEquals(isRefused, vm.state.value.saveFailed)
            assertEquals(listOf("p1"), vm.state.value.plans.map { it.id })
            vm.close()
        }
    }

    @Test fun `a change keeps an open editor and a switch that is not written and shows no waiting`() =
        runTest(dispatcher) {
            val vm = sleep(FakeSleepRepository(sleepContent(), onePlan))
            vm.onAction(SleepAction.FollowChanges)
            runCurrent()
            vm.onAction(SleepAction.Draft.EditPlan("p1"))
            vm.onAction(SleepAction.Draft.MoveDial(SleepDialHandle.BED, 22 * 60))
            vm.onAction(SleepAction.SetSwitch(SleepSwitch.MUTE_SEMP, false))
            changes.emit(Unit)
            runCurrent()
            assertEquals(SleepPhase.READY, vm.state.value.phase)
            assertEquals(22 * 60, vm.state.value.editor?.bedMinutes)
            assertFalse(vm.state.value.muteSemp)
            assertEquals(1, vm.state.value.plans.size)
            vm.close()
        }

    @Test fun `a night nobody touched follows its new times and a draft in hand stays`() = runTest(dispatcher) {
        val moved =
            sleepContent(sleepOverview(night = sleepFridayNight(changed = true).copy(bed = sleepClock("22:00"))))
        for ((edits, expected) in listOf(false to 22 * 60, true to 21 * 60)) {
            val vm = sleep(FakeSleepRepository(sleepContent(), moved), startOnNight = true)
            vm.onAction(SleepAction.FollowChanges)
            runCurrent()
            if (edits) vm.onAction(SleepAction.Draft.MoveDial(SleepDialHandle.BED, 21 * 60))
            changes.emit(Unit)
            runCurrent()
            assertEquals(expected, vm.state.value.nightDraft?.bedMinutes)
            vm.close()
        }
    }

    @Test fun `a change while a write runs is read after it and a failed read leaves what is shown`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val repository = FakeSleepRepository(sleepContent(), sleepContent(), sleepUnavailable())
            val vm = sleep(repository)
            vm.onAction(SleepAction.FollowChanges)
            runCurrent()
            repository.gate = gate
            vm.onAction(SleepAction.Draft.EditPlan("p1"))
            vm.onAction(SleepAction.Draft.SetDraftAlarm(false))
            vm.onAction(SleepAction.Draft.ConfirmDraft("Weekdays"))
            runCurrent()
            changes.emit(Unit)
            changes.emit(Unit)
            runCurrent()
            assertEquals(1, repository.overviewCalls)
            gate.complete(Unit)
            runCurrent()
            assertEquals(3, repository.overviewCalls)
            assertEquals(SleepPhase.READY, vm.state.value.phase)
            assertEquals(2, vm.state.value.plans.size)
            vm.close()
        }

    @Test fun `a change whose read a failed write stopped is read after all`() = runTest(dispatcher) {
        val repository = FakeSleepRepository(sleepContent(), sleepContent(), onePlan)
        val vm = sleep(repository)
        vm.onAction(SleepAction.FollowChanges)
        runCurrent()
        val gate = CompletableDeferred<Unit>()
        repository.gate = gate
        repository.writeAnswer = sleepUnavailable()
        changes.emit(Unit)
        runCurrent()
        vm.onAction(SleepAction.SetSwitch(SleepSwitch.MUTE_SEMP, false))
        vm.onAction(SleepAction.CommitSettings)
        runCurrent()
        gate.complete(Unit)
        runCurrent()
        assertTrue(vm.state.value.saveFailed)
        assertEquals(1, vm.state.value.plans.size)
        vm.close()
    }

    @Test fun `a setting that was taken and refused later shows what the server holds`() = runTest(dispatcher) {
        // The write waits on the device, which answers it at once; the server refuses it before the next read.
        val vm = sleep(FakeSleepRepository(sleepContent()))
        vm.onAction(SleepAction.FollowChanges)
        runCurrent()
        vm.onAction(SleepAction.SetSwitch(SleepSwitch.ALARM_SNOOZE, false))
        vm.onAction(SleepAction.CommitSettings)
        runCurrent()
        changes.emit(Unit)
        runCurrent()
        assertTrue(vm.state.value.alarmSnooze)
        vm.close()
    }
}
