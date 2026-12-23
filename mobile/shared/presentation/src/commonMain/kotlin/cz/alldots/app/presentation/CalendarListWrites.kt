package cz.alldots.app.presentation

import cz.alldots.app.domain.CalendarInfo

/**
 * The changes of the calendars sheet on their way to the server, one at a time: a change made while another is written,
 * or while the server is asked what a deletion would cancel, waits for it, and what waits behind a refused change goes
 * on once the person dismissed the problem. It also knows the lasting ids of the calendars added while the server
 * could not be reached, each of which has an id of this device until the server created it, so that a change made
 * under the first id reaches the calendar.
 */
internal class CalendarListWrites(private val state: () -> CalendarListState) {
    private val waiting = ArrayDeque<() -> Unit>()
    private val lasting = mutableMapOf<String, String>()
    private val added = mutableSetOf<String>()
    private var asking = false

    /** Runs [write] now, or after the ones before it. */
    fun send(write: () -> Unit) {
        if (asking || state().busy || waiting.isNotEmpty()) waiting.addLast(write) else write()
    }

    /** Runs what waits, as far as nothing is being written or asked and no problem is shown. */
    fun next() {
        while (!asking && !state().busy && !state().problem) (waiting.removeFirstOrNull() ?: return)()
    }

    /** The server is asked something the changes behind it wait for, until [answered]. */
    fun asks() {
        asking = true
    }

    fun answered() {
        asking = false
        next()
    }

    fun added(id: String) {
        added += id
    }

    /** The id the calendar once called [id] has now. */
    fun idOf(id: String): String = lasting[id] ?: id

    /** Learns through [lastingId] what the added calendars that [calendars] no longer hold under their id are called. */
    suspend fun follow(calendars: List<CalendarInfo>, lastingId: suspend (String) -> String) {
        val listed = calendars.map { it.id }.toSet()
        (added - listed).forEach { id ->
            val now = lastingId(id)
            if (now != id) {
                lasting[id] = now
                added -= id
            }
        }
    }
}
