package cz.alldots.app.data

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private const val RECORDINGS_PATH = "/api/transcripts"

/** The fields a recording shows as its name, which is the title of its event where it has no name of its own. */
private val RECORDING_NAMES = listOf("displayName", "suggestedName")

/**
 * [this] object of an answer of [path] without the names it shows for the item [id] beside the fields that hold it: a
 * recording of that event loses the names that are the event's title, and an entry of a task's history in a list loses
 * the event it names. Both stay.
 */
internal fun JsonObject.withoutNamesOf(id: String, path: String): JsonObject {
    val title = (get("event") as? JsonObject)?.takeIf { it.text("id") == id }?.text("name")
    return when {
        title != null && path.startsWith(RECORDINGS_PATH) ->
            JsonObject(
                mapValues { (key, value) ->
                    if (key in RECORDING_NAMES && text(key) == title) JsonPrimitive("") else value
                },
            )
        isItemList(path) && text("eventId") == id && containsKey("eventName") ->
            JsonObject(this - "eventId" - "eventName")
        else -> this
    }
}
