package cz.alldots.app.presentation

import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** Counts the writes of a page that ended, so that a list read while one did is read again. */
internal class WriteCount {
    private var ended = 0

    fun add() {
        ended += 1
    }

    /** What [read] answers once no write ended while it ran. */
    suspend fun <T> settled(read: suspend () -> T): T {
        while (true) {
            val before = ended
            val answer = read()
            currentCoroutineContext().ensureActive()
            if (before == ended) return answer
        }
    }
}

/**
 * Switches of a page that change at once. The writes of one switch go out one after another; of the choices made while
 * one runs only the newest is sent. When the last one ends the switch shows what the server took last, and [failed] is
 * told if that is not the choice. [write] answers `null` for a write that did not succeed for an unexpected reason.
 */
internal class SwitchWrites<V : Any>(
    private val scope: CoroutineScope,
    private val count: WriteCount,
    private val show: (key: String, value: V) -> Unit,
    private val failed: () -> Unit,
    private val write: suspend (key: String, value: V) -> RepositoryResult<Unit>?,
) {
    private val wanted = mutableMapOf<String, V>()

    /** Switches [key], which shows [current], to [value]. */
    fun set(key: String, current: V, value: V) {
        show(key, value)
        if (wanted.put(key, value) == null) scope.launch { send(key, current) }
    }

    /** The choice for [key] that is still being written, or [read], which the server answered. */
    fun value(key: String, read: V): V = wanted[key] ?: read

    private suspend fun send(key: String, current: V) {
        var taken = current
        var last: V? = null
        while (wanted[key] != last) {
            val choice = wanted.getValue(key)
            val result = write(key, choice)
            currentCoroutineContext().ensureActive()
            if (result is RepositoryResult.Content) taken = choice
            last = choice
        }
        wanted -= key
        count.add()
        show(key, taken)
        if (taken != last) failed()
    }
}
