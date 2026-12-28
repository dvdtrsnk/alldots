package cz.alldots.app.presentation

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Keys that stay for [millis] after they are started, each on its own timer in [scope]; [ended] runs when one ends.
 * Starting a key again restarts its timer.
 */
internal class Momentary<K>(
    private val scope: CoroutineScope,
    private val millis: Long,
    private val ended: (K) -> Unit,
) {
    private val jobs = mutableMapOf<K, Job>()

    val keys: Set<K> get() = jobs.keys

    fun start(key: K) {
        jobs.remove(key)?.cancel()
        jobs[key] = scope.launch {
            delay(millis)
            jobs.remove(key)
            ended(key)
        }
    }

    /** Ends every key without running [ended]. */
    fun clear() {
        jobs.values.forEach { it.cancel() }
        jobs.clear()
    }
}
