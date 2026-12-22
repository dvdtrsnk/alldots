package cz.alldots.app.data

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private const val SERIES_SEGMENT = 4
private const val OCCURRENCE_DATE_SEGMENT = 6
private const val ITEM_SEGMENT = 3
private const val STATUS_DONE = "done"
private const val STATUS_WONT_DO = "wontDo"
private const val STATUS_NOT_DONE = "notDone"
private const val DAY_PENDING = "pending"

/**
 * How the kept `GET /api/habits` answer shows the queued writes that complete an occurrence ([QueuedWriteProjection]).
 * A day shows as the write says and so does the state of today when the day is today; streaks and rates stay as the
 * server last computed them until the queue is sent.
 */
internal object QueuedHabitViews {
    /** [element] with the occurrence a queued write stores, when it carries a `status`, shown on the habit of its series. */
    fun completed(element: JsonElement, write: PendingWrite): JsonElement {
        val state = statusState(parseJsonObject(write.request.body)?.text("status"))
        val series = segment(write.request.path, SERIES_SEGMENT)
        val day = segment(write.request.path, OCCURRENCE_DATE_SEGMENT)
        val today = (element as? JsonObject)?.text("today")
        return if (state == null) {
            element
        } else {
            element.rewritten(change = { node ->
                val days = node["days"] as? JsonArray
                if (days != null && node.text("seriesId") == series) marked(node, days, day, state, today) else node
            })
        }
    }

    /**
     * [element] with the status a queued `PATCH` of an item gives a habit's day. The item is the occurrence a queued
     * write stored (found by the id the device made up for it), or the open occurrence of the habit
     * (`currentItemId`): of the statuses queued for that one only the last counts, and only a `done` or `wontDo`
     * marks it, on the last pending day.
     */
    fun patched(element: JsonElement, write: PendingWrite, writes: List<PendingWrite>): JsonElement {
        val status = statusOf(write)
        val state = statusState(status)
        val id = segment(write.request.path, ITEM_SEGMENT)
        val latest = writes.lastOrNull { statusOf(it) != null && segment(it.request.path, ITEM_SEGMENT) == id }
        val stored = writes.firstOrNull { it.route == QueuedRoute.OCCURRENCE && it.newId == id }
        val series = stored?.let { segment(it.request.path, SERIES_SEGMENT) }
        val today = (element as? JsonObject)?.text("today")
        return if (state == null) {
            element
        } else {
            element.rewritten(change = { node ->
                val days = node["days"] as? JsonArray
                when {
                    days == null -> node
                    stored != null && node.text("seriesId") == series ->
                        marked(node, days, segment(stored.request.path, OCCURRENCE_DATE_SEGMENT), state, today)
                    stored == null && write === latest && state != DAY_PENDING && node.text("currentItemId") == id ->
                        marked(node, days, openDay(days), state, today)
                    else -> node
                }
            })
        }
    }

    /** The `status` a queued `PATCH` of an item sets, or `null` for any other write. */
    private fun statusOf(write: PendingWrite): String? =
        if (write.route == QueuedRoute.PATCH_ITEM) {
            parseJsonObject(write.request.body)?.objectAt("properties")?.text("status")
        } else {
            null
        }

    private fun marked(habit: JsonObject, days: JsonArray, day: String?, state: String, today: String?): JsonObject {
        val shown = days.map { entry ->
            if (entry is JsonObject && entry.text("date") == day) {
                JsonObject(entry + ("state" to JsonPrimitive(state)))
            } else {
                entry
            }
        }
        val stats = habit.objectAt("stats")
        val statsToday = if (stats != null && day == today && stats.containsKey("today")) {
            mapOf("stats" to JsonObject(stats + ("today" to JsonPrimitive(state))))
        } else {
            emptyMap()
        }
        return JsonObject(habit + ("days" to JsonArray(shown)) + statsToday)
    }

    /** The date of the last pending day of [days], where the open occurrence of a habit is. */
    private fun openDay(days: JsonArray): String? =
        days.filterIsInstance<JsonObject>().lastOrNull { it.text("state") == DAY_PENDING }?.text("date")

    /** The state a habit's day takes from the [status] an occurrence is written with; `notDone` reopens it. */
    private fun statusState(status: String?): String? = if (status == STATUS_NOT_DONE) DAY_PENDING else dayState(status)

    /** The state a habit's day takes from a `done` or `wontDo` [status]. */
    private fun dayState(status: String?): String? = when (status) {
        STATUS_DONE -> "done"
        STATUS_WONT_DO -> "skipped"
        else -> null
    }
}
