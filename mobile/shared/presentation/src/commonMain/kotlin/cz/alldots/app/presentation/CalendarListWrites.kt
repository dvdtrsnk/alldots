package cz.alldots.app.presentation

import cz.alldots.app.domain.CalendarInfo
import cz.alldots.app.domain.CalendarKind

/**
 * The changes of the calendars sheet on their way to the server, one at a time: a change made while another is written
 * waits for it, and what waits behind a refused change goes on once the person dismissed the problem. It also knows
 * the lasting id of a calendar added while the server could not be reached, which has an id of this device until the
 * server created it, so that a change made under the first id reaches the calendar.
 */
internal class CalendarListWrites(private val state: () -> CalendarListState) {
    private val waiting = ArrayDeque<() -> Unit>()
    private val lasting = mutableMapOf<String, String>()
    private var added: String? = null

    /** Runs [write] now, or after the ones before it. */
    fun send(write: () -> Unit) {
        if (state().busy || waiting.isNotEmpty()) waiting.addLast(write) else write()
    }

    /** Runs what waits, as far as nothing is being written and no problem is shown. */
    fun next() {
        while (!state().busy && !state().problem) (waiting.removeFirstOrNull() ?: return)()
    }

    fun added(id: String) {
        added = id
    }

    /** The id the calendar once called [id] has now. */
    fun idOf(id: String): String = lasting[id] ?: id

    /** Notices in the list [after], read after [before], that the calendar added last has its lasting id. */
    fun follow(before: List<CalendarInfo>, after: List<CalendarInfo>) {
        val old = added ?: return
        if (after.any { it.id == old }) return
        added = null
        val known = before.map { it.id }.toSet()
        after.firstOrNull { it.kind == CalendarKind.OWN && it.id !in known }?.let { lasting[old] = it.id }
    }
}
