package cz.alldots.app.presentation

import cz.alldots.app.core.AudioRecorder
import cz.alldots.app.core.CapturedAudio

/**
 * The one owner of the device's microphone in the process: every recorder of every window and tenant shares it, and it
 * is made once over the one [device]. Opening the microphone gives a [Recording], which is the only way to act on it, so
 * a recorder reaches its own recording and no other. It knows nothing of who asked, and holds no recorder. Used on the
 * main thread only.
 */
class Microphone(private val device: AudioRecorder) {
    /** The recording that is open or paused, `null` while the microphone is free. */
    private var current: Recording? = null

    internal val isTaken: Boolean get() = current != null

    internal fun requestPermission(answer: (Boolean) -> Unit) = device.requestPermission(answer)

    /** Opens the microphone for a new recording; `null` when one is open already or the device could not start. */
    internal fun open(): Recording? {
        if (isTaken || !device.start()) return null
        return Recording().also { current = it }
    }

    internal fun importFile(path: String): CapturedAudio? = device.importFile(path)

    internal fun delete(audio: CapturedAudio) = device.delete(audio)

    /** One recording, from the start to [stop] or [cancel]. Afterwards every call on it does nothing. */
    internal inner class Recording {
        private val isOpen: Boolean get() = current === this

        fun pause() {
            if (isOpen) device.pause()
        }

        fun resume() {
            if (isOpen) device.resume()
        }

        /** Ends it and answers the file it wrote, or `null` when there is none. */
        fun stop(): CapturedAudio? = if (release()) device.stop() else null

        /** Ends it and deletes what it wrote. */
        fun cancel() {
            if (release()) device.cancel()
        }

        fun elapsedSeconds(): Double = if (isOpen) device.elapsedSeconds() else 0.0

        fun level(): Float = if (isOpen) device.level() else 0f

        /** Frees the microphone; `false` when the recording had ended before. */
        private fun release(): Boolean {
            if (!isOpen) return false
            current = null
            return true
        }
    }
}
