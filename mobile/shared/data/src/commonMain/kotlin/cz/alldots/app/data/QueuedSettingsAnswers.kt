package cz.alldots.app.data

import cz.alldots.app.domain.ClockTime
import cz.alldots.app.domain.SleepRules
import io.ktor.http.decodeURLPart
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put

private const val OK_STATUS = 200
private const val SLEEP_NIGHT_SEGMENT = 4
private const val PROPERTY_SEGMENT = 3
private const val OPTION_SEGMENT = 5

/** The answers [QueuedAnswers] makes up for the queued writes of settings: a sleep night, preferences, an option. */
internal object QueuedSettingsAnswers {
    /**
     * The night a change of its times answers: the night as the change sets it when it names both times and the alarm,
     * else no night, because the rest of it is the plan's and only the server knows it.
     */
    fun sleepNight(request: ApiRequest): ApiResponse.Success {
        val body = QueuedAnswers.body(request)
        val night = segment(request.path, SLEEP_NIGHT_SEGMENT)
        val bed = (body["bedTime"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        val wake = (body["wakeTime"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        val alarm = (body["alarm"] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
        val bedTime = bed?.let(ClockTime::parse)
        val wakeTime = wake?.let(ClockTime::parse)
        val times = if (bedTime != null && wakeTime != null) bedTime to wakeTime else null
        val answer = buildJsonObject {
            if (night == null || times == null || alarm == null) {
                put("night", JsonNull)
            } else {
                put(
                    "night",
                    buildJsonObject {
                        put("night", night)
                        put("bedTime", bed)
                        put("wakeTime", wake)
                        put("alarm", alarm)
                        put("changed", true)
                        put("durationMinutes", SleepRules.durationMinutes(times.first, times.second))
                        put("skippedTriggerIds", body["skippedTriggerIds"] as? JsonArray ?: JsonArray(emptyList()))
                    },
                )
            }
        }
        return ApiResponse.Success(OK_STATUS, answer.toString())
    }

    /** The option a change of it answers: the kept option of the property with the change in it. */
    fun option(request: ApiRequest, schema: JsonObject?, earlier: List<ApiRequest>): ApiResponse.Success {
        val property = segment(request.path, PROPERTY_SEGMENT).orEmpty()
        val key = segment(request.path, OPTION_SEGMENT)?.decodeURLPart().orEmpty()
        val kept = schema?.optionOf(property, key) ?: buildJsonObject { put("key", key) }
        return ApiResponse.Success(OK_STATUS, merged(kept, earlier + request).toString())
    }

    /** [base] with the fields of each request's body set on it, in order. */
    private fun merged(base: Map<String, JsonElement>, requests: List<ApiRequest>): JsonObject =
        JsonObject(requests.fold(base) { fields, request -> fields + QueuedAnswers.body(request) })

    /** The notification preferences as kept, with every queued change of them so far and [request]'s. */
    fun preferences(request: ApiRequest, read: JsonObject?, earlier: List<ApiRequest>): ApiResponse.Success =
        ApiResponse.Success(OK_STATUS, merged(read ?: emptyMap(), earlier + request).toString())
}

/** The option [key] of the property [propertyId] anywhere in [this] tree, or `null`. */
internal fun JsonElement.optionOf(propertyId: String, key: String): JsonObject? = when (this) {
    is JsonObject -> {
        val named = (this["id"] as? JsonPrimitive)?.contentOrNull == propertyId
        val options = (this["options"] as? JsonArray)?.takeIf { named }
        if (options != null) {
            options.firstNotNullOfOrNull { option ->
                (option as? JsonObject)?.takeIf { (it["key"] as? JsonPrimitive)?.contentOrNull == key }
            }
        } else {
            values.firstNotNullOfOrNull { it.optionOf(propertyId, key) }
        }
    }
    is JsonArray -> firstNotNullOfOrNull { it.optionOf(propertyId, key) }
    else -> null
}
