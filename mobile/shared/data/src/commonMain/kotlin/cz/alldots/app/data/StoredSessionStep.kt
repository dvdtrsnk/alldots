package cz.alldots.app.data

import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * The step in which a window compares, stores or ends the stored session. Every window of the process has a
 * [cz.alldots.app.core.SessionStorage] object of its own over the one stored session, so the step is one for the
 * process: no sign-in comes between a comparison and what follows from it, nor before what the device keeps for an
 * ended session is removed.
 *
 * A step that was asked for runs to its end, also when the call that asked is cancelled. No request is sent in it, so
 * that a sign-in waits only for work on the device.
 */
internal object StoredSessionStep {
    private val lock = Mutex()

    suspend fun <T> run(block: suspend () -> T): T = withContext(NonCancellable) { lock.withLock { block() } }
}
