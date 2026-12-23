package cz.alldots.app.presentation

import kotlinx.coroutines.Job

/**
 * The items of a collection with a write in flight, each with its one job. A second change of such an item is ignored
 * by whoever asks, or waits for the first one to end, because it would write over that one's version, whichever flow (a
 * move between sections, a project put under another, or a change from the table) started the first write.
 */
internal class WritingItems {
    private val jobs = mutableMapOf<String, Job>()

    /** The changes that wait for a write to end. */
    private val waiting = mutableSetOf<Job>()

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

    /** Remembers [job] as a change that waits for the writes before it, so [cancel] drops it with them. */
    fun waits(job: Job) {
        waiting += job
        job.invokeOnCompletion { waiting -= job }
    }

    fun cancel() {
        // Those that wait go first, or the end of the write they wait for would start them.
        waiting.toList().forEach { it.cancel() }
        jobs.values.forEach { it.cancel() }
        jobs.clear()
    }
}
