package cz.alldots.app.data

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/** The field an item holds its property values in: what stands directly in it names no item, whatever its key. */
internal const val VALUES_FIELD = "properties"

private const val APPROVALS = "/api/approval-requests"

/** What an agent sent to a tool, under the tool's own names: it names no item. */
private const val ARGUMENTS_FIELD = "arguments"

/** The repeating event [this] is a day of. A task's series is no item. */
internal fun JsonObject.seriesEvent(): String? = text("seriesId").takeIf { text("kind") == "event" }

/** Whether the value of [key] can be an item here: not the series of a task, nor a facet's choice with no name. */
internal fun JsonObject.canName(key: String): Boolean = when (key) {
    "seriesId" -> seriesEvent() != null
    "value" -> containsKey("label") || !containsKey("count")
    else -> true
}

/** The arguments [this] answer of a request of [path] shows of an approval request; they are not looked into. */
internal fun JsonElement.argumentsOf(path: String): Map<String, JsonElement> =
    if (path.startsWith(APPROVALS) && this is JsonObject) filterKeys { it == ARGUMENTS_FIELD } else emptyMap()

internal fun JsonElement.without(fields: Map<String, JsonElement>): JsonElement =
    if (fields.isEmpty() || this !is JsonObject) this else JsonObject(this - fields.keys)

internal fun JsonElement.with(fields: Map<String, JsonElement>): JsonElement =
    if (fields.isEmpty() || this !is JsonObject) this else JsonObject(this + fields)

/** [rewritten], but the object of an item's property values is not changed itself; what stands deeper in it is. */
internal fun JsonElement.itemsRewritten(
    drop: (JsonObject) -> Boolean,
    change: (JsonObject) -> JsonObject,
    values: Boolean = false,
): JsonElement = when (this) {
    is JsonObject -> {
        val inner = JsonObject(mapValues { (key, value) -> value.itemsRewritten(drop, change, key == VALUES_FIELD) })
        if (values) inner else change(inner)
    }
    is JsonArray -> JsonArray(filterNot { it is JsonObject && drop(it) }.map { it.itemsRewritten(drop, change) })
    else -> this
}
