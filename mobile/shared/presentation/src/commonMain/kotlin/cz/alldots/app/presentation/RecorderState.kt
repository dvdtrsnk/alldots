package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind

/**
 * Where a recording is: [IDLE] nothing happens, [RECORDING] and [PAUSED] the microphone is open, [SAVING] the take is
 * being closed into a file, [UPLOADING] the file goes to the server, [FAILED] something did not work and [problem]
 * says what.
 */
enum class RecorderPhase { IDLE, RECORDING, PAUSED, SAVING, UPLOADING, FAILED }

/**
 * What went wrong: the microphone is not allowed, it did not start or nobody could be read as signed in, another
 * recorder's recording holds it, no file was left, a file could not be taken, or the upload failed.
 */
enum class RecorderProblem {
    PERMISSION_DENIED,
    START_FAILED,
    ANOTHER_RECORDING,
    CAPTURE_FAILED,
    IMPORT_FAILED,
    UPLOAD_FAILED,
}

/**
 * The recorder. [elapsedSeconds] counts the take without its pauses; [levels] are the last loudness readings, newest
 * last, from `0.0` to `1.0`; [failure] is why an upload failed, when [problem] is [RecorderProblem.UPLOAD_FAILED].
 * [ownPlace] says that the person can only read the space now and the recording goes to their own recordings; the
 * recorder is idle then, until the next action that changes it. [keptForItsPerson] says, in the same way, that the
 * device keeps the recording for the person who was signed in when it began, and that the session of then is over; after
 * [RecorderAction.Leave] that holds also when the same person signed in again meanwhile.
 * [interrupted] says that the device ended the recording by itself and that it holds what was recorded until then. It
 * stays through whatever becomes of the recording until the person's next action.
 */
data class RecorderState(
    val phase: RecorderPhase = RecorderPhase.IDLE,
    val elapsedSeconds: Int = 0,
    val levels: List<Float> = emptyList(),
    val problem: RecorderProblem? = null,
    val failure: FailureKind? = null,
    val ownPlace: Boolean = false,
    val keptForItsPerson: Boolean = false,
    val interrupted: Boolean = false,
) {
    /** True while the screen must not be left: the take is open or its file is still on its way. */
    val busy: Boolean
        get() = phase != RecorderPhase.IDLE && phase != RecorderPhase.FAILED

    /** Whether [RecorderAction.Retry] does something: a file that could not be read is chosen again, not retried. */
    val canRetry: Boolean
        get() = phase == RecorderPhase.FAILED && problem != RecorderProblem.IMPORT_FAILED
}

sealed interface RecorderAction {
    /** Asks for the microphone if needed and starts a take. Only when idle. */
    data object Start : RecorderAction

    data object Pause : RecorderAction

    data object Resume : RecorderAction

    /** Ends the take and sends it to the server. */
    data object Stop : RecorderAction

    /**
     * Throws away the take or the file, also one on its way to the server, and gives up a question for the microphone
     * nobody answered.
     */
    data object Discard : RecorderAction

    /**
     * Does at once with the recording in hand what the end of the screen does: closes the microphone, ends an upload
     * under way and leaves the recording to the device, which sends it. The recorder is idle then, with
     * [RecorderState.keptForItsPerson] when the session it began with is over, or [RecorderPhase.FAILED] when there was
     * no file or the device could not keep it. It gives up a question for the microphone as [Discard] does; without a
     * recording in hand nothing else changes.
     */
    data object Leave : RecorderAction

    /**
     * After a failure: sends the kept file again, or starts a new take when there is no file. Only when
     * [RecorderState.canRetry].
     */
    data object Retry : RecorderAction

    /** Sends the audio or video file at [path] (outside the app) as a recording. Only when idle. */
    data class Import(val path: String) : RecorderAction
}

sealed interface RecorderEffect {
    /** The recording reached the server; the lists of recordings should read again. */
    data object Uploaded : RecorderEffect
}
