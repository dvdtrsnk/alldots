package cz.alldots.app.presentation

import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.collectLatest

/**
 * Runs [reload] for the changes this flow tells of, but never in the middle of the read [reading] names: that read
 * ends first and its answer is shown, and every change that came meanwhile is followed by one reload together. A read
 * a change interrupted would start over with each of them, so a window that keeps being told of changes would load for
 * as long as they come.
 */
internal suspend fun Flow<Unit>.reloadAfterReads(reading: () -> Job?, reload: () -> Unit) {
    // A change told of while another waits takes its place, so the reload after the read answers both.
    collectLatest {
        // Another read may have taken the place of the one waited for.
        while (true) (reading()?.takeIf { it.isActive } ?: break).join()
        reload()
    }
}
