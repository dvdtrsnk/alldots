package cz.alldots.app.data

import cz.alldots.app.core.EventResponse
import cz.alldots.app.domain.ItemChange
import kotlinx.serialization.json.JsonElement

private val RESPONSES = mapOf(
    "accepted" to EventResponse.ACCEPTED,
    "tentative" to EventResponse.TENTATIVE,
    "declined" to EventResponse.DECLINED,
)

/** The answer stored under [key], `null` for none or one the app does not know. */
internal fun eventResponseOf(key: String?): EventResponse? = RESPONSES[key]

/** The properties a change of the member's own value of an event writes. */
internal fun ItemChange.OwnValue.properties(): Map<String, JsonElement> = when (this) {
    is ItemChange.Alert -> mapOf(WorkKeys.ALERT_MINUTES to minutes.toJson())
    is ItemChange.Travel -> mapOf(WorkKeys.TRAVEL_MINUTES to minutes.toJson())
    is ItemChange.Response -> mapOf(WorkKeys.RESPONSE to response?.wireName().toJson())
    is ItemChange.PrivateNote -> mapOf(WorkKeys.PRIVATE_NOTE to text.toJson())
}

/** The key under which the server stores [this] answer. */
internal fun EventResponse.wireName(): String = RESPONSES.entries.first { it.value == this }.key
