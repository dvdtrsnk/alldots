package cz.alldots.app.data

import cz.alldots.app.domain.ClockTime
import cz.alldots.app.domain.SleepRules
import io.ktor.http.decodeURLPart
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull

private const val SLEEP_NIGHT_SEGMENT = 4
private const val CARD_SEGMENT = 3
private const val PROPERTY_SEGMENT = 3
private const val OPTION_SEGMENT = 5
private const val NOTIFICATION_PREFERENCES_PATH = "/api/notification-preferences"
private const val APPROVAL_REQUESTS_PATH = "/api/approval-requests"
private const val INBOX_COUNT_PATH = "/api/inbox/cards/count"

/**
 * How the answers of the offline set show the queued writes of settings and decisions ([QueuedWriteProjection]): a
 * sleep night, the notification preferences, a property option and an Inbox card taken out of the stack.
 */
internal object QueuedSettingsViews {
    /**
     * A night of the sleep answers with the times, the alarm and the skipped triggers its change sets, as an exception
     * of its plan. A change that sets the night back to its plan is not shown: the plan's times are the server's.
     */
    fun sleepNight(element: JsonElement, write: PendingWrite): JsonElement {
        val night = segment(write.request.path, SLEEP_NIGHT_SEGMENT)
        val change = parseJsonObject(write.request.body)?.takeIf { it["bedTime"] !is JsonNull } ?: return element
        val set = listOf("bedTime", "wakeTime", "alarm", "skippedTriggerIds").mapNotNull { key ->
            change[key]?.let { key to it }
        }.toMap()
        return element.rewritten(change = { node ->
            if (node.text("night") != night || node.text("bedTime") == null) return@rewritten node
            val exception = set.keys.any { it != "skippedTriggerIds" }
            val changed =
                JsonObject(node + set + if (exception) mapOf("changed" to JsonPrimitive(true)) else emptyMap())
            val bed = changed.text("bedTime")?.let(ClockTime::parse)
            val wake = changed.text("wakeTime")?.let(ClockTime::parse)
            if (bed == null || wake == null) {
                changed
            } else {
                JsonObject(changed + ("durationMinutes" to JsonPrimitive(SleepRules.durationMinutes(bed, wake))))
            }
        })
    }

    /** The notification preferences with the switches a queued change sets. */
    fun preferences(read: ApiRequest, element: JsonElement, write: PendingWrite): JsonElement {
        val change = parseJsonObject(write.request.body)
        val preferences = read.path.substringBefore('?') == NOTIFICATION_PREFERENCES_PATH
        return if (preferences && element is JsonObject && change != null) {
            JsonObject(element + change)
        } else {
            element
        }
    }

    /** The options of a property with a queued change of one of them in it, or without the one a removal names. */
    fun option(element: JsonElement, write: PendingWrite): JsonElement {
        val property = segment(write.request.path, PROPERTY_SEGMENT)
        val key = segment(write.request.path, OPTION_SEGMENT)?.decodeURLPart()
        val change = parseJsonObject(write.request.body).orEmpty()
        return element.rewritten(change = { node ->
            val options = (node["options"] as? JsonArray)?.takeIf { node.text("id") == property }
                ?: return@rewritten node
            val after = options.mapNotNull { option ->
                val named = (option as? JsonObject)?.takeIf { it.text("key") == key }
                when {
                    named == null -> option
                    write.route == QueuedRoute.OPTION_REMOVE -> null
                    else -> JsonObject(named + change)
                }
            }
            JsonObject(node + ("options" to JsonArray(after)))
        })
    }

    /**
     * The Inbox cards without the card [cardId] a queued confirmation, rejection or decision takes out of the stack,
     * and the counts of the stack one lower when the card was in it. A read of the approval requests shows a queued
     * decision the same way: the request itself as decided, and neither among those that wait nor in their count.
     */
    fun decided(read: ApiRequest, element: JsonElement, write: PendingWrite): JsonElement {
        val cardId = segment(write.request.path, CARD_SEGMENT).orEmpty()
        val root = element as? JsonObject
        if (root != null && read.path.startsWith(APPROVAL_REQUESTS_PATH)) {
            return decidedRequest(read, root, write, cardId)
        }
        val cards = root?.get("cards") as? JsonArray
        val left = cards?.filterNot { it is JsonObject && it.text("cardId") == cardId }
        return when {
            root == null -> element
            read.path.substringBefore('?') == INBOX_COUNT_PATH -> root.lowered()
            cards == null || left == null || left.size == cards.size -> element
            else -> JsonObject(root + ("cards" to JsonArray(left))).lowered()
        }
    }

    private fun decidedRequest(read: ApiRequest, root: JsonObject, write: PendingWrite, id: String): JsonObject {
        val decision = write.request.takeIf { it.path.startsWith(APPROVAL_REQUESTS_PATH) }
            ?.let { parseJsonObject(it.body)?.text("decision") } ?: return root
        val rows = root["rows"] as? JsonArray
        return when {
            read.path.substringBefore('?') == "$APPROVAL_REQUESTS_PATH/count" -> root.lowered("count")
            rows != null -> JsonObject(
                root + ("rows" to JsonArray(rows.filterNot { it is JsonObject && it.waitsAs(id) })),
            )
            root.waitsAs(id) -> JsonObject(
                root + mapOf(
                    "status" to JsonPrimitive(decision),
                    "executionStatus" to JsonPrimitive(if (decision == "approved") "queued" else "not_approved"),
                ),
            )
            else -> root
        }
    }

    /** Whether this is the request [id] and nobody has decided it; a row of the waiting queue names no status. */
    private fun JsonObject.waitsAs(id: String): Boolean =
        text("id") == id && (text("status") ?: "pending") == "pending"

    private fun JsonObject.lowered(count: String = "total"): JsonObject {
        val total = (this[count] as? JsonPrimitive)?.intOrNull ?: return this
        return JsonObject(this + (count to JsonPrimitive(maxOf(0, total - 1))))
    }
}
