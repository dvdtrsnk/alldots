package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.HabitsRepository
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * Whether the series of the task of a Podrobnosti sheet is tracked as a habit, and the switch that changes it. The
 * switch shows at once and goes back, with the reason sent to [failed], when the server refuses it. A task that does
 * not repeat is first made to repeat every day, since a habit counts the days its schedule gives, and is tracked once
 * that is written ([repeatWritten]). [changed] runs whenever [tracked] or [saving] may have changed; [announce] tells
 * the window that something it shows may have changed.
 */
internal class ItemHabitFlow(
    private val habits: HabitsRepository,
    private val scope: CoroutineScope,
    private val seriesId: () -> String?,
    private val changed: () -> Unit,
    private val failed: (FailureKind) -> Unit,
    private val announce: () -> Unit,
) {
    var tracked = false
        private set

    var saving = false
        private set

    private var afterRepeat = false
    private var job: Job? = null

    /** Reads whether the series is a habit; a failed read keeps what the sheet shows. */
    fun refresh() {
        if (saving) return
        val series = seriesId()
        if (series == null) {
            tracked = false
            changed()
            return
        }
        job?.cancel()
        job = scope.launch {
            val result = guarded { habits.isTracked(series) }
            ensureActive()
            if (result is RepositoryResult.Content && !saving) {
                tracked = result.value
                changed()
            }
        }
    }

    /** Turns the habit on or off; [startRepeat] writes the daily repeat a task without a series needs first. */
    fun set(on: Boolean, startRepeat: () -> Unit) {
        if (saving) return
        val series = seriesId()
        when {
            series != null -> track(series, on)
            on -> {
                afterRepeat = true
                tracked = true
                saving = true
                changed()
                startRepeat()
            }
            else -> {
                tracked = false
                changed()
            }
        }
    }

    /** The task was written: a habit asked for before its repeat existed is tracked now, else the sheet reads it. */
    fun repeatWritten() {
        if (!afterRepeat) {
            refresh()
            return
        }
        afterRepeat = false
        val series = seriesId()
        if (series == null) {
            stopSaving(tracked = false)
        } else {
            track(series, on = true)
        }
    }

    /** The write that was to give the task its repeat was refused, so no habit follows. */
    fun repeatFailed() {
        if (!afterRepeat) return
        afterRepeat = false
        stopSaving(tracked = false)
    }

    private fun track(series: String, on: Boolean) {
        tracked = on
        saving = true
        changed()
        job?.cancel()
        job = scope.launch {
            val result = guarded { habits.setTracked(series, on) }
            ensureActive()
            when (result) {
                is RepositoryResult.Content -> {
                    stopSaving(tracked = on)
                    announce()
                }
                is RepositoryResult.Failure -> {
                    stopSaving(tracked = !on)
                    failed(result.kind)
                }
            }
        }
    }

    private fun stopSaving(tracked: Boolean) {
        this.tracked = tracked
        saving = false
        changed()
    }

    private suspend fun <T> guarded(call: suspend () -> RepositoryResult<T>): RepositoryResult<T> = try {
        call()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        RepositoryResult.Failure(FailureKind.UNAVAILABLE)
    }
}
