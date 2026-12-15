package cz.alldots.app.presentation

import kotlinx.coroutines.Job

/**
 * The items of a collection with a write in flight, each with its one job. A second change of such an item is ignored
 * by whoever asks, because it would write over the first one's version, whichever flow (a move between sections, or a
 * project put under another) started that first write.
 */
internal class WritingItems {
    private val jobs = mutableMapOf<String, Job>()

    /** Whether the write of [id] is still running. */
    fun isWriting(id: String): Boolean = jobs[id]?.isActive == true

    /** Remembers [job] as the write of [id]. */
    fun started(id: String, job: Job) {
        jobs[id] = job
    }

    fun cancel() {
        jobs.values.forEach { it.cancel() }
        jobs.clear()
    }
}
