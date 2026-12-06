package cz.alldots.app.presentation

import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.CalendarWindow
import cz.alldots.app.domain.ScheduleEditing

/**
 * A move the calendar shows before the server has answered it: the item [itemId] at [schedule], and with [following]
 * every later occurrence of its series moved by as many days and given the same times. [shownFromRead] is the first
 * read of the window that can show the move as the server holds it, `null` while the write has not answered.
 */
internal class CalendarPlacing(
    val itemId: String,
    val schedule: CalendarSchedule,
    val following: Boolean,
) {
    var shownFromRead: Int? = null
}

/**
 * What the calendar shows of its writes before the window read after them is shown: the moves drawn ahead of the
 * server ([place]) over every read of the window until a read made after their write answered, and whether a closed
 * sheet waits for the read after its write ([awaitWrites]). Reads of the window are numbered by [nextRead] and reported
 * by [shown].
 */
internal class CalendarWritesShown(private val changes: CalendarChanges) {
    private var placings: List<CalendarPlacing> = emptyList()
    private var window: Triple<CalendarWindow, CalendarDay, CalendarDay>? = null
    private var reads = 0
    private var shownRevision = -1
    private var awaitedRevision: Int? = null

    /** Whether a closed sheet waits for a read of the window made after its write. */
    val awaitsWrite: Boolean get() = awaitedRevision != null

    /** The number of a read of the window that starts now. */
    fun nextRead(): Int = ++reads

    /**
     * Draws [placing] from now on when its item is one of the window shown: the days of the window with it, `null`
     * when it is not drawn.
     */
    fun place(placing: CalendarPlacing?): List<CalendarDayState>? {
        val shown = window?.first?.timeline?.entries.orEmpty()
        if (placing == null || shown.none { it.id == placing.itemId }) return null
        placings = placings + placing
        return days()
    }

    /** The write of [placing] answered: the next read of the window shows it as the server holds it. */
    fun written(placing: CalendarPlacing?) {
        placing?.shownFromRead = reads + 1
    }

    /** Stops drawing [placing], whose write did not happen: the days without it, `null` when nothing changed. */
    fun unplace(placing: CalendarPlacing?): List<CalendarDayState>? {
        val before = placings
        placings = placings.filterNot { it === placing }
        return days().takeIf { placings.size != before.size }
    }

    /** A sheet that may have written closed: whether the window shown was read before the last write. */
    fun awaitWrites(): Boolean {
        awaitedRevision = changes.revision.value.takeIf { shownRevision < it }
        return awaitsWrite
    }

    /**
     * The read [number] of [shownWindow], covering [from] to [to] and begun at [revision], is shown: the moves it
     * holds are no longer drawn ahead. Returns its days with the moves still drawn.
     */
    fun shown(
        shownWindow: CalendarWindow,
        from: CalendarDay,
        to: CalendarDay,
        number: Int,
        revision: Int,
    ): List<CalendarDayState> {
        window = Triple(shownWindow, from, to)
        placings = placings.filterNot { placing -> placing.shownFromRead?.let { number >= it } == true }
        shownRevision = revision
        if (awaitedRevision?.let { revision >= it } == true) awaitedRevision = null
        return daysOf(shownWindow, from, to)
    }

    /** A read of the window failed: nothing is awaited any more, as no read is coming. */
    fun failed() {
        awaitedRevision = null
    }

    private fun days(): List<CalendarDayState>? =
        window?.let { (shownWindow, from, to) -> daysOf(shownWindow, from, to) }

    private fun daysOf(shownWindow: CalendarWindow, from: CalendarDay, to: CalendarDay): List<CalendarDayState> =
        dayStatesOf(shownWindow.timeline.entries.placedBy(placings), from, to, CalendarColors(shownWindow.calendars))
}

/** The entries with [placings] applied in order; a move of an item the entries do not hold changes nothing. */
internal fun List<CalendarEntry>.placedBy(placings: List<CalendarPlacing>): List<CalendarEntry> =
    placings.fold(this) { entries, placing -> entries.placedBy(placing) }

private fun List<CalendarEntry>.placedBy(placing: CalendarPlacing): List<CalendarEntry> {
    val moved = firstOrNull { entry -> entry.id == placing.itemId } ?: return this
    val shift = (placing.schedule.date.epochDay - moved.date.epochDay).toInt()
    return map { entry ->
        when {
            entry.id == moved.id -> entry.placedAt(placing.schedule)
            placing.following && entry.isLaterOccurrenceOf(moved) ->
                entry.placedAt(ScheduleEditing.toDay(placing.schedule, entry.date.plusDays(shift)))
            else -> entry
        }
    }
}

private fun CalendarEntry.isLaterOccurrenceOf(moved: CalendarEntry): Boolean {
    val series = moved.seriesId ?: return false
    val ruleDay = occurrenceDate ?: date
    val movedRuleDay = moved.occurrenceDate ?: moved.date
    return kind == CalendarEntryKind.EVENT && seriesId == series && ruleDay > movedRuleDay
}

/** The entry at [schedule]; the end the server decided for its old times no longer holds. */
private fun CalendarEntry.placedAt(schedule: CalendarSchedule): CalendarEntry = copy(
    date = schedule.date,
    endDate = schedule.endDate,
    timeFrom = schedule.timeFrom,
    timeTo = schedule.timeTo,
    effectiveTo = schedule.timeTo,
    allDay = schedule.allDay,
)
