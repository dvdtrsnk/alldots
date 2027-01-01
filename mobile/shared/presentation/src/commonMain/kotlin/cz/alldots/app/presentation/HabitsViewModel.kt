package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.Habit
import cz.alldots.app.domain.HabitDayState
import cz.alldots.app.domain.Habits
import cz.alldots.app.domain.HabitsRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.spaceId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

/** The days of history the screen loads: a year, which the detail of a habit shows and a card cuts to 12 weeks. */
private const val HISTORY_DAYS = 365

/**
 * The habits of the person with their streaks and days. Expected failures are state, cancellation is not; a retry or a
 * refresh supersedes the load before it, and a completion reloads the habits in place.
 */
class HabitsViewModel internal constructor(
    private val habits: HabitsRepository,
    changes: Flow<Unit> = emptyFlow(),
    switchedOff: Flow<Set<AppModuleKey>> = emptyFlow(),
) : ScreenViewModel<HabitsState, HabitsAction, HabitsEffect>(HabitsState()) {
    private var loadJob: Job? = null

    init {
        reloadOnChanges(changes, reading = { loadJob }) { onAction(HabitsAction.Refresh) }
        finishWhenSwitchedOff(
            switchedOff,
            module = { AppModuleKey.HABITS },
            last = HabitsState(),
            farewell = HabitsEffect.Close,
        )
        load(showWait = true)
    }

    override fun onAction(action: HabitsAction) {
        if (isClosed) return
        when (action) {
            HabitsAction.Retry -> load(showWait = true)
            // Without content to keep on screen, a refresh is a retry.
            HabitsAction.Refresh -> load(showWait = state.value.phase != HabitsPhase.CONTENT)
            is HabitsAction.Complete -> complete(action.seriesId)
            is HabitsAction.StopTracking -> stopTracking(action.seriesId)
            is HabitsAction.OpenTask ->
                state.value.habits.firstOrNull { it.seriesId == action.seriesId }?.let { habit ->
                    habit.currentItemId?.let { emit(HabitsEffect.ShowTask(it, habit.spaceId)) }
                }
            HabitsAction.DismissFailure -> update { it.copy(writeFailed = false, writeFailure = null) }
        }
    }

    private fun load(showWait: Boolean) {
        loadJob?.cancel()
        update { if (showWait) HabitsState() else it.copy(refreshing = true) }
        loadJob = viewModelScope.launch {
            val result: RepositoryResult<Habits>? = try {
                habits.load(HISTORY_DAYS)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
            ensureActive()
            update { it.after(result) }
        }
    }

    private fun complete(seriesId: String) {
        val habit = state.value.habits.firstOrNull { it.seriesId == seriesId }
        val day = habit?.openDay ?: return
        if (seriesId in state.value.completing) return
        update { it.copy(completing = it.completing + seriesId, writeFailed = false, writeFailure = null) }
        write(seriesId) { habits.complete(seriesId, day) }
    }

    private fun stopTracking(seriesId: String) {
        if (seriesId in state.value.completing) return
        update { it.copy(completing = it.completing + seriesId, writeFailed = false, writeFailure = null) }
        write(seriesId) { habits.setTracked(seriesId, false) }
    }

    private fun write(seriesId: String, change: suspend () -> RepositoryResult<Unit>) {
        viewModelScope.launch {
            val result: RepositoryResult<Unit>? = try {
                change()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
            ensureActive()
            update {
                it.copy(
                    completing = it.completing - seriesId,
                    writeFailed = result !is RepositoryResult.Content,
                    writeFailure = (result as? RepositoryResult.Failure)?.kind,
                )
            }
            if (result is RepositoryResult.Content) load(showWait = false)
        }
    }
}

private fun HabitsState.after(result: RepositoryResult<Habits>?): HabitsState = when (result) {
    is RepositoryResult.Content -> copy(
        phase = HabitsPhase.CONTENT,
        failure = null,
        refreshing = false,
        today = result.value.today,
        habits = result.value.habits.map { it.toItem() },
    )
    is RepositoryResult.Failure -> failed(result.kind)
    null -> failed(null)
}

/** A failed first load is an error; a failed refresh leaves the content that is shown as it was. */
private fun HabitsState.failed(kind: FailureKind?): HabitsState =
    if (phase == HabitsPhase.CONTENT) copy(refreshing = false) else HabitsState(HabitsPhase.ERROR, kind)

private fun Habit.toItem() = HabitItem(
    seriesId = seriesId,
    name = name,
    ended = ended,
    currentStreak = stats.currentStreak,
    bestStreak = stats.bestStreak,
    doneCount = stats.doneCount,
    rate30 = stats.rate30,
    rate90 = stats.rate90,
    rateAll = stats.rateAll,
    weekdayRates = stats.weekdayRates,
    lastDoneOn = stats.lastDoneOn,
    todayMark = stats.today?.toMark(),
    openDay = openDay,
    currentItemId = currentItemId,
    days = days.map { HabitDayItem(it.date, it.state.toMark()) },
    spaceId = tenant.spaceId,
)

private fun HabitDayState.toMark(): HabitMark = when (this) {
    HabitDayState.DONE -> HabitMark.DONE
    HabitDayState.SKIPPED -> HabitMark.SKIPPED
    HabitDayState.MISSED -> HabitMark.MISSED
    HabitDayState.PENDING -> HabitMark.PENDING
}
