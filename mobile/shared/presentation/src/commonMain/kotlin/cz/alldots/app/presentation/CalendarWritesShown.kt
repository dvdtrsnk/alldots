package cz.alldots.app.presentation

import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.CalendarItemEdit
import cz.alldots.app.domain.CalendarItemEditStep
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.CalendarWindow
import cz.alldots.app.domain.ScheduleEditing
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.onCalendarOf

/**
 * A move or a delete the calendar shows before the server has answered it: the item [itemId] at [schedule], and with
 * [following] every later occurrence of its series moved by as many days and given the same times; without a
 * [schedule] the item, and with [following] every later occurrence of its series, is gone. [shownFromRead] is the first
 * read of the window that can show the write as the server holds it, `null` while the write has not answered. [from] is
 * where a move found the item.
 */
internal class CalendarPlacing(
    val itemId: String,
    val schedule: CalendarSchedule?,
    val following: Boolean,
    val from: CalendarSchedule? = null,
) {
    var shownFromRead: Int? = null
}

/** An entry created elsewhere, shown until the read [shownFromRead] of the window, which was begun after its write. */
private class CalendarCreation(val entry: CalendarEntry, val shownFromRead: Int)

/**
 * A change made to an item outside the calendar, drawn on the occurrence drawn under [key] until the read
 * [shownFromRead] of the window, which was begun after its write ended; `null` while it has not.
 */
private class CalendarEditing(val edit: CalendarItemEdit, val key: String) {
    var shownFromRead: Int? = null
}

/**
 * What the calendar shows of its writes before the window read after them is shown: the moves drawn ahead of the
 * server ([place]) over every read of the window until a read made after their write answered, the move of a dropped
 * repeating event while the person is asked which occurrences it is for ([ask]), the entries just created
 * ([created]) until a read shows them, and the changes made to an item outside the calendar ([edited]) until a read made
 * after their write ended shows them. Reads of the window are numbered by [nextRead] and reported by [shown].
 *
 * Every item is drawn under a key that stays when a write gives it another id ([moved]), so the item read after the
 * write takes the place of the one drawn before it rather than fading in beside it.
 */
@Suppress("TooManyFunctions") // The one place that keeps what a write shows: each way it changes is a function.
internal class CalendarWritesShown {
    private var placings: List<CalendarPlacing> = emptyList()
    private var asked: CalendarPlacing? = null
    private var creations: List<CalendarCreation> = emptyList()
    private var editings: List<CalendarEditing> = emptyList()
    private val keys = mutableMapOf<String, String>()
    private var window: Triple<CalendarWindow, CalendarDay, CalendarDay>? = null
    private var reads = 0

    /** Where an item was before a move that was not made, by the item and the place it was moved to. */
    private val notMade = mutableMapOf<Pair<String, CalendarSchedule?>, CalendarSchedule>()

    /** The number of a read of the window that starts now. */
    fun nextRead(): Int = ++reads

    /**
     * Draws [placing] from now on when its item is one of the window shown: the days of the window with it, `null`
     * when it is not drawn.
     */
    fun place(placing: CalendarPlacing?): List<CalendarDayState>? {
        if (placing == null || !window.holds(placing.itemId)) return null
        placings = placings + placing
        return days
    }

    /** The write of [placing] answered: the next read of the window shows it as the server holds it. */
    fun written(placing: CalendarPlacing?) {
        placing?.shownFromRead = reads + 1
        placing?.let { notMade -= it.itemId to it.schedule }
    }

    /** Where the item [itemId], shown at [at] when it was moved, was before the moves to there that were not made. */
    fun before(itemId: String, at: CalendarSchedule): CalendarSchedule = notMade[itemId to at] ?: at

    /** Stops drawing [placing], whose write did not happen: the days without it, `null` when nothing changed. */
    fun unplace(placing: CalendarPlacing?): List<CalendarDayState>? {
        val before = placings
        placings = placings.filterNot { it === placing }
        placing?.from?.let { notMade[placing.itemId to placing.schedule] = before(placing.itemId, it) }
        return days.takeIf { placings.size != before.size }
    }

    /**
     * Draws the dropped move [placing] of one occurrence while the person is asked which occurrences it is for: the
     * days with it, `null` when its item is not one of the window.
     */
    fun ask(placing: CalendarPlacing): List<CalendarDayState>? {
        if (!window.holds(placing.itemId)) return null
        asked = placing
        return days
    }

    /** The question was answered or dropped: the days without the move it showed, `null` when it showed none. */
    fun unask(): List<CalendarDayState>? {
        if (asked == null) return null
        asked = null
        return days
    }

    /** [entry] was created and its write answered: the days with it, until a read made from now on is shown. */
    fun created(entry: CalendarEntry): List<CalendarDayState>? {
        creations = creations + CalendarCreation(entry, reads + 1)
        return days
    }

    /** Whether a change made outside the calendar waits for its write; a read shown meanwhile may show half of it. */
    val editing: Boolean
        get() = editings.any { it.shownFromRead == null }

    /**
     * Follows a change made to an item outside the calendar: a change made is drawn from now on, one whose write ended
     * is shown as the server holds it from the next read of the window on, and one not written is no longer drawn.
     * Returns the days with what is drawn now, `null` when they did not change.
     */
    fun edited(step: CalendarItemEditStep): List<CalendarDayState>? {
        val edit = step.edit
        return when (step) {
            is CalendarItemEditStep.Made -> {
                editings = editings + CalendarEditing(edit, edit.key)
                days
            }
            is CalendarItemEditStep.Ended -> {
                editings.firstOrNull { it.edit === edit }?.let { editing ->
                    editing.shownFromRead = reads + 1
                    step.seriesId?.let { series -> keys += editing.splitKeys(series, window?.first, keyOf) }
                }
                null
            }
            is CalendarItemEditStep.Failed -> {
                val before = editings
                editings = editings.filterNot { it.edit === edit }
                days.takeIf { editings.size != before.size }
            }
        }
    }

    /**
     * A write moved the occurrence [before] into the series [series], which gives it another id: from now on the
     * occurrence of that series on [day] is drawn under the key [before] was.
     */
    fun moved(before: CalendarEntry, series: String, day: CalendarDay) {
        val after = "$series@$day"
        val key = keyOf(before)
        if (after != key && before.date == day) keys[after] = key
    }

    /**
     * The read [number] of [shownWindow], covering [from] to [to], is shown: the moves and the entries it holds are no
     * longer drawn ahead, and a question it ends no longer shows its move. Returns its days with the rest still drawn.
     */
    fun shown(shownWindow: CalendarWindow, from: CalendarDay, to: CalendarDay, number: Int): List<CalendarDayState> {
        window = Triple(shownWindow, from, to)
        placings = placings.filterNot { placing -> placing.shownFromRead?.let { number >= it } == true }
        creations = creations.filterNot { number >= it.shownFromRead }
        editings = editings.filterNot { editing -> editing.shownFromRead?.let { number >= it } == true }
        asked = null
        return days.orEmpty()
    }

    private val keyOf: (CalendarEntry) -> String = { entry -> entry.occurrenceKey.let { keys[it] ?: it } }

    /** [tenant]'s entries and calendars are no longer drawn. */
    fun forget(tenant: Tenant) {
        window = window?.let { (shown, from, to) ->
            val timeline = shown.timeline.copy(entries = shown.timeline.entries.filterNot { it.tenant == tenant })
            val calendars = shown.calendars.filterNot { it.tenant == tenant }
            Triple(shown.copy(timeline = timeline, calendars = calendars), from, to)
        }
        creations = creations.filterNot { it.entry.tenant == tenant }
    }

    /** Where the item [itemId] of the window is drawn, `null` when the window does not hold it. */
    fun scheduleOf(itemId: String): CalendarSchedule? = drawn.orEmpty().firstOrNull { it.id == itemId }?.schedule

    /** The entries of the window shown with everything still drawn ahead of it, `null` before a window is shown. */
    private val drawn: List<CalendarEntry>?
        get() {
            val shownWindow = window?.first ?: return null
            val read = shownWindow.timeline.entries
            val readKeys = read.map(keyOf).toSet()
            val created = creations.map { it.entry.onCalendarOf(shownWindow.calendars) }
                .filter { keyOf(it) !in readKeys }
            return (read + created).placedBy(listOfNotNull(asked).let { placings + it })
                .let { placed -> editings.fold(placed) { drawn, editing -> drawn.editedBy(editing, keyOf) } }
        }

    /** The days of the window shown with everything still drawn ahead of it, `null` before a window is shown. */
    private val days: List<CalendarDayState>?
        get() {
            val (shownWindow, from, to) = window ?: return null
            return dayStatesOf(drawn.orEmpty(), from, to, CalendarColors(shownWindow.calendars), keyOf)
        }
}

/** Whether the window shown holds the item [itemId]. */
private fun Triple<CalendarWindow, CalendarDay, CalendarDay>?.holds(itemId: String): Boolean =
    this?.first?.timeline?.entries.orEmpty().any { it.id == itemId }

/** The entries with [placings] applied in order; a move of an item the entries do not hold changes nothing. */
internal fun List<CalendarEntry>.placedBy(placings: List<CalendarPlacing>): List<CalendarEntry> =
    placings.fold(this) { entries, placing -> entries.placedBy(placing) }

private fun List<CalendarEntry>.placedBy(placing: CalendarPlacing): List<CalendarEntry> {
    val moved = firstOrNull { entry -> entry.id == placing.itemId } ?: return this
    val schedule = placing.schedule
    val shift = schedule?.let { (it.date.epochDay - moved.date.epochDay).toInt() } ?: 0
    return mapNotNull { entry ->
        when {
            entry.id == moved.id -> schedule?.let(entry::placedAt)
            placing.following && entry.isLaterOccurrenceOf(moved) ->
                schedule?.let { entry.placedAt(ScheduleEditing.toDay(it, entry.date.plusDays(shift))) }
            else -> entry
        }
    }
}

/**
 * When the change of this editing for the later occurrences put them into the series [seriesId], which is not theirs:
 * the keys of the occurrences of that series in [window], each to the key of the occurrence it comes from.
 */
private fun CalendarEditing.splitKeys(
    seriesId: String,
    window: CalendarWindow?,
    keyOf: (CalendarEntry) -> String,
): Map<String, String> {
    val before = edit.series?.takeIf { edit.following && it.seriesId != seriesId }
    val from = before?.occurrenceDate?.let(CalendarDay::parse)
    val entries = window?.timeline?.entries.orEmpty()
    val changed = entries.firstOrNull { keyOf(it) == key }
    val schedule = edit.schedule
    val shift = if (changed != null && schedule != null) (schedule.date.epochDay - changed.date.epochDay).toInt() else 0
    return entries.mapNotNull { entry ->
        val day = entry.occurrenceDate
        val split = before != null && from != null && entry.seriesId == before.seriesId && day != null && day >= from
        if (split && day != null) "$seriesId@${day.plusDays(shift)}" to keyOf(entry) else null
    }.toMap()
}

/** The key the occurrence [CalendarItemEdit] changes is drawn under, as [occurrenceKey] names it. */
private val CalendarItemEdit.key: String
    get() = series?.let { place ->
        val day = CalendarDay.parse(place.occurrenceDate)?.toString() ?: place.occurrenceDate
        "${place.seriesId}@$day"
    } ?: itemId

/**
 * The entries with the change of [editing] drawn: on the occurrence drawn under its key, and when it is for the later
 * occurrences on those of its series after it too, moved by as many days as the occurrence and given the same times.
 */
private fun List<CalendarEntry>.editedBy(
    editing: CalendarEditing,
    keyOf: (CalendarEntry) -> String,
): List<CalendarEntry> {
    val changed = firstOrNull { keyOf(it) == editing.key } ?: return this
    val edit = editing.edit
    val schedule = edit.schedule
    val shift = schedule?.let { (it.date.epochDay - changed.date.epochDay).toInt() } ?: 0
    val series = edit.series?.seriesId
    val from = edit.series?.occurrenceDate?.let(CalendarDay::parse)
    return map { entry ->
        val key = keyOf(entry)
        val later = edit.following && series != null && from != null && key.startsWith("$series@") &&
            CalendarDay.parse(key.substringAfter('@'))?.let { it > from } == true
        when {
            key == editing.key -> entry.editedBy(edit, schedule)
            later -> entry.editedBy(edit, schedule?.let { ScheduleEditing.toDay(it, entry.date.plusDays(shift)) })
            else -> entry
        }
    }
}

/** The entry with the fields [edit] sets, at [schedule] when it has one; an empty place is no place. */
private fun CalendarEntry.editedBy(edit: CalendarItemEdit, schedule: CalendarSchedule?): CalendarEntry =
    (schedule?.let(::placedAt) ?: this).copy(
        title = edit.title ?: title,
        place = edit.place?.ifEmpty { null } ?: place.takeIf { edit.place == null },
    )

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
