package cz.alldots.app.presentation

import cz.alldots.app.core.CapturedAudio
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * The take of one recorder: it holds the [Microphone.Recording] that is the recorder's own, reads the clock and the
 * loudness while it runs ([onTick]) and, when [scopeClosed] says the screen is gone with the take still open, calls
 * [onAbandoned], which ends the take so that the microphone is never left open. When the device ends the recording by
 * itself, running or paused, it calls [onInterrupted], which ends the take as well.
 */
internal class RecorderTake(
    private val scope: CoroutineScope,
    private val scopeClosed: () -> Boolean,
    private val onAbandoned: () -> Unit,
    private val onInterrupted: () -> Unit,
    private val onTick: (seconds: Int, level: Float) -> Unit,
) {
    private var ticker: Job? = null
    private var guard: Job? = null
    private var deviceEnd: Job? = null
    private var recording: Microphone.Recording? = null

    /** The microphone is open and the take of [begun] runs. */
    fun begin(begun: Microphone.Recording) {
        recording = begun
        guard?.cancel()
        guard = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                awaitCancellation()
            } finally {
                if (recording != null && scopeClosed()) onAbandoned()
            }
        }
        deviceEnd?.cancel()
        deviceEnd = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            begun.awaitDeviceEnd()
            onInterrupted()
        }
        startTicker()
    }

    fun pause() {
        ticker?.cancel()
        recording?.pause()
    }

    fun resume() {
        recording?.resume()
        startTicker()
    }

    private fun startTicker() {
        ticker?.cancel()
        val running = recording ?: return
        ticker = scope.launch {
            while (isActive) {
                delay(RECORDER_TICK_MILLIS)
                onTick(running.elapsedSeconds().toInt(), running.level())
            }
        }
    }

    /** Ends the take and answers its file, or `null` when the device left none. */
    fun end(): CapturedAudio? = letGo()?.stop()

    /** Ends the take and deletes what it wrote. */
    fun drop() {
        letGo()?.cancel()
    }

    private fun letGo(): Microphone.Recording? {
        val ended = recording
        recording = null
        ticker?.cancel()
        guard?.cancel()
        deviceEnd?.cancel()
        return ended
    }
}
