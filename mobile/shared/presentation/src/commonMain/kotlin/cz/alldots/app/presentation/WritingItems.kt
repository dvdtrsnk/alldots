package cz.alldots.app.presentation

import kotlinx.coroutines.Job

/**
 * The items of a collection with a write in flight, each with its one job. A second change of such an item is ignored
 * by whoever asks, or waits for the first one to end, because it would write over that one's version, whichever flow (a
 * move between sections, a project put under another, or a change from the table) started the first write.
 */
internal class WritingItems {
    private val jobs = mutableMapOf<String, Job>()

    /** Whether the write of [id] is still running. */
    fun isWriting(id: String): Boolean = jobs[id]?.isActive == true

    /** Waits until the write of [id] has ended; returns at once when none runs. */
    suspend fun finished(id: String) {
        jobs[id]?.join()
    }

    /** Remembers [job] as the write of [id]. */
    fun started(id: String, job: Job) {
        jobs[id] = job
    }

    fun cancel() {
        jobs.values.forEach { it.cancel() }
        jobs.clear()
    }
}
