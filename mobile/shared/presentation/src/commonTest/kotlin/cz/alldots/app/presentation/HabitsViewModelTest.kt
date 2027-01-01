package cz.alldots.app.presentation

import androidx.lifecycle.ViewModelStore
import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.Habit
import cz.alldots.app.domain.HabitDay
import cz.alldots.app.domain.HabitDayState
import cz.alldots.app.domain.HabitStats
import cz.alldots.app.domain.Habits
import cz.alldots.app.domain.HabitsRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

private fun stats(today: HabitDayState? = HabitDayState.PENDING) =
    HabitStats(2, 3, 5, 0.5, null, 0.75, List(7) { null }, "2026-10-15", today)

private fun habit(
    id: String = "s1",
    ended: Boolean = false,
    today: HabitDayState? = HabitDayState.PENDING,
    days: List<HabitDay> = listOf(
        HabitDay("2026-10-15", HabitDayState.DONE),
        HabitDay("2026-10-16", HabitDayState.PENDING),
    ),
) = Habit(id, "Stretch", ended, "2026-10-13", null, "item-$id", stats(today), days)

/** Answers `load` from [answers] in turn, repeating the last, and records every write. */
private class FakeHabits(private val answers: MutableList<RepositoryResult<Habits>?>) : HabitsRepository {
    val writes = mutableListOf<String>()
    var writeResult: RepositoryResult<Unit> = RepositoryResult.Content(Unit)
    var writeError: Exception? = null

    /** Each gate holds back the answer of the load that takes it, in call order. */
    val gates = ArrayDeque<CompletableDeferred<Unit>>()
    var loads = 0

    override suspend fun load(days: Int): RepositoryResult<Habits> {
        heldBack()?.let { return it }
        loads += 1
        val answer = answers.let { if (it.size > 1) it.removeAt(0) else it.first() } ?: error("unexpected")
        gates.removeFirstOrNull()?.await()
        return answer
    }

    override suspend fun complete(seriesId: String, day: String): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        writes += "complete $seriesId $day"
        writeError?.let { throw it }
        return writeResult
    }

    override suspend fun setTracked(seriesId: String, tracked: Boolean): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        writes += "tracked $seriesId $tracked"
        writeError?.let { throw it }
        return writeResult
    }

    override suspend fun isTracked(seriesId: String): RepositoryResult<Boolean> =
        heldBack() ?: RepositoryResult.Content(true)
}

private fun content(vararg habits: Habit) = RepositoryResult.Content(Habits("2026-10-16", habits.toList()))

@OptIn(ExperimentalCoroutinesApi::class)
class HabitsViewModelTest : MainDispatcherTest() {
    @Test fun `shows the wait and then the habits with the day that can still be completed`() = runTest(dispatcher) {
        val vm = HabitsViewModel(FakeHabits(mutableListOf(content(habit()))))
        assertEquals(HabitsPhase.LOADING, vm.state.value.phase)
        runCurrent()
        val state = vm.state.value
        assertEquals(HabitsPhase.CONTENT, state.phase)
        assertEquals("2026-10-16", state.today)
        assertEquals("2026-10-16", state.habits.single().openDay)
        assertEquals(HabitMark.PENDING, state.habits.single().todayMark)
        assertEquals(listOf(HabitMark.DONE, HabitMark.PENDING), state.habits.single().days.map { it.mark })
        vm.close()
    }

    @Test fun `the screen ends when the Habits app module is switched off and not when others are`() =
        runTest(dispatcher) {
            val off = MutableStateFlow(emptySet<AppModuleKey>())
            val vm = HabitsViewModel(FakeHabits(mutableListOf(content(habit()))), switchedOff = off)
            runCurrent()
            val effects = mutableListOf<HabitsEffect>()
            val collecting = launch { vm.effects.toList(effects) }
            off.value = setOf(AppModuleKey.BOOKS)
            runCurrent()
            assertEquals(emptyList(), effects)
            assertEquals(HabitsPhase.CONTENT, vm.state.value.phase)

            off.value = setOf(AppModuleKey.BOOKS, AppModuleKey.HABITS)
            runCurrent()
            assertEquals(listOf<HabitsEffect>(HabitsEffect.Close), effects)
            assertEquals(HabitsState(), vm.state.value)
            collecting.cancel()
            vm.close()
        }

    @Test fun `an ended habit has no day to complete`() = runTest(dispatcher) {
        val vm = HabitsViewModel(FakeHabits(mutableListOf(content(habit(ended = true)))))
        runCurrent()
        assertNull(vm.state.value.habits.single().openDay)
        vm.close()
    }

    @Test fun `a habit done today or with an open day belongs to today and only running ones count as done`() =
        runTest(dispatcher) {
            val yesterday = "2026-10-15"
            val done = listOf(HabitDay("2026-10-16", HabitDayState.DONE))
            val vm = HabitsViewModel(
                FakeHabits(
                    mutableListOf(
                        content(
                            habit("free", today = null, days = listOf(HabitDay(yesterday, HabitDayState.DONE))),
                            habit("open"),
                            habit("done", today = HabitDayState.DONE, days = done),
                            habit("late", today = null, days = listOf(HabitDay(yesterday, HabitDayState.PENDING))),
                            habit("ended", ended = true, today = HabitDayState.DONE, days = done),
                        ),
                    ),
                ),
            )
            runCurrent()
            val sections = vm.state.value.habits.associate { it.seriesId to it.section }
            assertEquals(
                mapOf(
                    "free" to HabitSection.RUNNING,
                    "open" to HabitSection.TODAY,
                    "done" to HabitSection.TODAY,
                    "late" to HabitSection.TODAY,
                    "ended" to HabitSection.ENDED,
                ),
                sections,
            )
            assertEquals(1, vm.state.value.doneToday)
            vm.close()
        }

    @Test fun `a failed first load is an error with its reason and a retry loads again`() = runTest(dispatcher) {
        val repository = FakeHabits(
            mutableListOf(RepositoryResult.Failure(FailureKind.UNAVAILABLE), content(habit())),
        )
        val vm = HabitsViewModel(repository)
        runCurrent()
        assertEquals(HabitsPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)
        vm.onAction(HabitsAction.Retry)
        assertEquals(HabitsPhase.LOADING, vm.state.value.phase)
        runCurrent()
        assertEquals(HabitsPhase.CONTENT, vm.state.value.phase)
        vm.close()
    }

    @Test fun `a crash while loading is an error without a reason`() = runTest(dispatcher) {
        val vm = HabitsViewModel(FakeHabits(mutableListOf(null)))
        runCurrent()
        assertEquals(HabitsPhase.ERROR, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `a failed refresh keeps the habits on screen`() = runTest(dispatcher) {
        val repository = FakeHabits(
            mutableListOf(content(habit()), RepositoryResult.Failure(FailureKind.UNAVAILABLE)),
        )
        val vm = HabitsViewModel(repository)
        runCurrent()
        vm.onAction(HabitsAction.Refresh)
        assertEquals(true, vm.state.value.refreshing)
        runCurrent()
        assertEquals(HabitsPhase.CONTENT, vm.state.value.phase)
        assertEquals(false, vm.state.value.refreshing)
        assertEquals(1, vm.state.value.habits.size)
        vm.close()
    }

    @Test fun `completing writes the open day and reloads the habits in place`() = runTest(dispatcher) {
        val done = habit(days = listOf(HabitDay("2026-10-16", HabitDayState.DONE)))
        val repository = FakeHabits(mutableListOf(content(habit()), content(done)))
        val vm = HabitsViewModel(repository)
        runCurrent()
        vm.onAction(HabitsAction.Complete("s1"))
        assertEquals(setOf("s1"), vm.state.value.completing)
        runCurrent()
        assertEquals(listOf("complete s1 2026-10-16"), repository.writes)
        assertEquals(emptySet(), vm.state.value.completing)
        assertEquals(false, vm.state.value.writeFailed)
        assertNull(vm.state.value.habits.single().openDay)
        vm.close()
    }

    @Test fun `completing twice while the first is saved writes once`() = runTest(dispatcher) {
        val repository = FakeHabits(mutableListOf(content(habit())))
        val vm = HabitsViewModel(repository)
        runCurrent()
        vm.onAction(HabitsAction.Complete("s1"))
        vm.onAction(HabitsAction.Complete("s1"))
        runCurrent()
        assertEquals(1, repository.writes.size)
        vm.close()
    }

    @Test fun `stopping to track twice while the first is saved writes once`() = runTest(dispatcher) {
        val repository = FakeHabits(mutableListOf(content(habit())))
        val vm = HabitsViewModel(repository)
        runCurrent()
        vm.onAction(HabitsAction.StopTracking("s1"))
        vm.onAction(HabitsAction.StopTracking("s1"))
        vm.onAction(HabitsAction.Complete("s1"))
        runCurrent()
        assertEquals(listOf("tracked s1 false"), repository.writes)
        vm.close()
    }

    @Test fun `a habit with no open day or an unknown series is not completed`() = runTest(dispatcher) {
        val repository = FakeHabits(mutableListOf(content(habit(ended = true))))
        val vm = HabitsViewModel(repository)
        runCurrent()
        vm.onAction(HabitsAction.Complete("s1"))
        vm.onAction(HabitsAction.Complete("nope"))
        runCurrent()
        assertEquals(emptyList(), repository.writes)
        vm.close()
    }

    @Test fun `a refused write is kept as a failure until it is dismissed and loads nothing again`() =
        runTest(dispatcher) {
            val repository = FakeHabits(mutableListOf(content(habit())))
            repository.writeResult = RepositoryResult.Failure(FailureKind.REJECTED)
            val vm = HabitsViewModel(repository)
            runCurrent()
            vm.onAction(HabitsAction.Complete("s1"))
            runCurrent()
            assertEquals(true, vm.state.value.writeFailed)
            assertEquals(FailureKind.REJECTED, vm.state.value.writeFailure)
            assertEquals(1, repository.loads)
            vm.onAction(HabitsAction.DismissFailure)
            assertEquals(false, vm.state.value.writeFailed)
            vm.close()
        }

    @Test fun `a write that throws is kept as a failure without a kind`() = runTest(dispatcher) {
        val repository = FakeHabits(mutableListOf(content(habit())))
        repository.writeError = IllegalStateException("network")
        val vm = HabitsViewModel(repository)
        runCurrent()
        vm.onAction(HabitsAction.Complete("s1"))
        runCurrent()
        assertEquals(true, vm.state.value.writeFailed)
        assertNull(vm.state.value.writeFailure)
        assertEquals(emptySet(), vm.state.value.completing)
        vm.close()
    }

    @Test fun `a closed ViewModel ignores actions`() = runTest(dispatcher) {
        val repository = FakeHabits(mutableListOf(content(habit())))
        val vm = HabitsViewModel(repository)
        runCurrent()
        val shown = vm.state.value
        vm.close()
        vm.onAction(HabitsAction.Retry)
        vm.onAction(HabitsAction.Refresh)
        vm.onAction(HabitsAction.Complete("s1"))
        runCurrent()
        assertEquals(1, repository.loads)
        assertEquals(emptyList(), repository.writes)
        assertEquals(shown, vm.state.value)
    }

    @Test fun `clearing the owning store ends it like close without calling close`() = runTest(dispatcher) {
        val store = ViewModelStore()
        val repository = FakeHabits(mutableListOf(content(habit())))
        val vm = store.provide { HabitsViewModel(repository) }
        runCurrent()
        store.clear()
        runCurrent()
        assertTrue(vm.isClosed)
        vm.onAction(HabitsAction.Retry)
        runCurrent()
        assertEquals(1, repository.loads)
    }

    @Test fun `a superseded load that answers late never overwrites the newer result`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val repository = FakeHabits(
            mutableListOf(RepositoryResult.Failure(FailureKind.UNAVAILABLE), content(habit())),
        )
        repository.gates.add(gate)
        val vm = HabitsViewModel(repository)
        runCurrent()
        vm.onAction(HabitsAction.Retry)
        runCurrent()
        assertEquals(HabitsPhase.CONTENT, vm.state.value.phase)
        gate.complete(Unit)
        runCurrent()
        assertEquals(HabitsPhase.CONTENT, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        assertEquals(2, repository.loads)
        vm.close()
    }

    @Test fun `a load that answers late after close never publishes`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val repository = FakeHabits(mutableListOf(content(habit())))
        repository.gates.add(gate)
        val vm = HabitsViewModel(repository)
        runCurrent()
        assertEquals(1, repository.loads)
        vm.close()
        gate.complete(Unit)
        runCurrent()
        assertEquals(HabitsPhase.LOADING, vm.state.value.phase)
    }

    @Test fun `stopping to track writes the change and reloads`() = runTest(dispatcher) {
        val repository = FakeHabits(mutableListOf(content(habit())))
        val vm = HabitsViewModel(repository)
        runCurrent()
        vm.onAction(HabitsAction.StopTracking("s1"))
        runCurrent()
        assertEquals(listOf("tracked s1 false"), repository.writes)
        assertEquals(2, repository.loads)
        vm.close()
    }

    @Test fun `opening the task raises its open occurrence as the effect`() = runTest(dispatcher) {
        val vm = HabitsViewModel(FakeHabits(mutableListOf(content(habit()))))
        runCurrent()
        val effects = mutableListOf<HabitsEffect>()
        val job = launch { vm.effects.toList(effects) }
        vm.onAction(HabitsAction.OpenTask("s1"))
        runCurrent()
        assertEquals(listOf<HabitsEffect>(HabitsEffect.ShowTask("item-s1")), effects)
        job.cancel()
        vm.close()
    }

    @Test fun `a habit of a shared project names its space and so does opening its task`() = runTest(dispatcher) {
        val shared = habit(id = "s2").copy(tenant = Tenant.Space("space-1"))
        val vm = HabitsViewModel(FakeHabits(mutableListOf(content(habit(), shared))))
        runCurrent()
        val effects = mutableListOf<HabitsEffect>()
        val job = launch { vm.effects.toList(effects) }

        vm.onAction(HabitsAction.OpenTask("s2"))
        runCurrent()

        assertEquals(listOf("s1" to null, "s2" to "space-1"), vm.state.value.habits.map { it.seriesId to it.spaceId })
        assertEquals(listOf<HabitsEffect>(HabitsEffect.ShowTask("item-s2", "space-1")), effects)
        job.cancel()
        vm.close()
    }

    @Test fun `a change of the window reloads the habits`() = runTest(dispatcher) {
        val changes = MutableSharedFlow<Unit>()
        val repository = FakeHabits(mutableListOf(content(habit())))
        val vm = HabitsViewModel(repository, changes)
        runCurrent()
        changes.emit(Unit)
        runCurrent()
        assertEquals(2, repository.loads)
        vm.close()
    }
}
