package cz.alldots.app.presentation

import cz.alldots.app.domain.CountSempApprovals
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** How many requests wait, as the read that was the [turn]-th to begin found it. */
internal class SempApprovalCount(val value: Int, val turn: Int)

/**
 * Counts the requests that wait for a decision. Counts overlap, because a list, a decision and a change of the requests
 * each ask for one: a count that began before the one taken last is out of date, whichever answers first.
 */
internal class SempApprovalCounts(private val count: CountSempApprovals) {
    private var begun = 0
    private var taken = 0

    /** `null` when the requests could not be counted. */
    suspend fun read(): SempApprovalCount? {
        begun += 1
        val turn = begun
        return (guarded { count() } as? RepositoryResult.Content)?.let { SempApprovalCount(it.value, turn) }
    }

    /** Reads and [take]s in one. */
    suspend fun newest(): Int? {
        val read = read()
        currentCoroutineContext().ensureActive()
        return take(read)
    }

    /** The number to show after [read], or `null` when what is shown stays. */
    fun take(read: SempApprovalCount?): Int? {
        if (read == null || read.turn < taken) return null
        taken = read.turn
        return read.value
    }
}
