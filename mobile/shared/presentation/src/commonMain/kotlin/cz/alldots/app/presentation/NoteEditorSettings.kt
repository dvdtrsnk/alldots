package cz.alldots.app.presentation

import kotlin.time.Clock
import kotlin.time.ExperimentalTime
import kotlin.time.TimeSource

/**
 * How long the editor waits after the last change before writing it, the clock that stamps a write, and the pause in
 * typing that starts a new step of undo, measured by a clock that only counts up.
 */
internal data class NoteEditorSettings(
    val saveDelayMillis: Long = 700,
    val now: () -> String = ::currentInstant,
    val undoPauseMillis: Long = 1_000,
    val elapsedMillis: () -> Long = sinceStart(),
)

private fun sinceStart(): () -> Long {
    val start = TimeSource.Monotonic.markNow()
    return { start.elapsedNow().inWholeMilliseconds }
}

@OptIn(ExperimentalTime::class)
private fun currentInstant(): String = Clock.System.now().toString()
