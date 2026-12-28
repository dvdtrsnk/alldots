package cz.alldots.app.data

import io.ktor.http.HttpMethod
import kotlinx.datetime.IllegalTimeZoneException
import kotlinx.datetime.Instant
import kotlinx.datetime.TimeZone
import kotlinx.datetime.toLocalDateTime
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull

private const val STATUS_NOT_DONE = "notDone"
private const val STATUS_MISSED = "missed"

/**
 * What tells the server's nightly run on the tasks of a space from another member: the id of its database of tasks and
 * the day it is there; and its zone, which an event with a zone of its own is stored against. Each is `null` when the
 * device keeps no schema of the space.
 */
internal class SpaceDay(val tasksId: String? = null, val today: String? = null, val zone: String? = null) {
    companion object {
        /** The day of the space that [schema], its kept `GET /api/schema`, describes, at [now]. */
        fun of(schema: JsonObject?, now: String): SpaceDay {
            val zone = schema?.objectAt("tenant")?.text("timezone")
            return SpaceDay(schema.databases()[WorkKeys.TASKS], zone?.let { dayIn(it, now) }, zone)
        }

        private fun dayIn(zone: String, now: String): String? = try {
            Instant.parse(now).toLocalDateTime(TimeZone.of(zone)).date.toString()
        } catch (_: IllegalTimeZoneException) {
            null
        }
    }
}

/** The [SpaceDay] of [space] at [now], by the schema the device keeps of it. */
internal suspend fun OfflineStore.spaceDay(account: String, space: String?, now: String): SpaceDay =
    SpaceDay.of(keptSchema(account, space), now)

/**
 * The comparison of [write], one of a space that keeps what its person saw, with the server's [item] as it was just
 * read, on the space's [day]. [request] is the write with the server's ids.
 */
internal class ValueComparison(
    private val request: ApiRequest,
    write: QueuedWrite,
    ids: Map<String, String>,
    private val item: JsonObject,
    private val day: SpaceDay,
) {
    private val before = write.before.orEmpty().resolvedValues(ids)
    private val over = write.over.resolvedValues(ids)
    private val properties = item.objectAt("properties") ?: JsonObject(emptyMap())
    private val change = request.comparedChange() ?: JsonObject(emptyMap())
    private val storedChange = change.storedOver(properties, day.zone)
    private val storedShown = JsonObject(over).storedOver(properties, day.zone)

    /**
     * The server's values of the keys that hold neither what the write sets nor what its person saw, by key: another
     * member wrote them since, and the write is refused whole. Empty when the write may go out.
     */
    fun replaced(): Map<String, JsonElement> =
        change.keys.associateWith(::held).filterNot { (key, held) -> passes(key, held) }

    /**
     * The status key when the write sets the status the server holds already, though its person saw another or none that
     * is known. What the server stored for it is then not what they saw: a change behind this one is compared with what
     * they saw before both.
     */
    fun foundSet(): Set<String> {
        val key = WorkKeys.STATUS
        val set = storedChange[key] ?: return emptySet()
        val held = held(key)
        val seen = before[key] ?: over[key]
        return setOfNotNull(key.takeIf { held.sameAs(set) && seen?.sameAs(held) != true })
    }

    /** The write refused by the server unless the item still is as it was read. */
    fun conditional(): ApiRequest =
        if (request.setsRelation()) {
            request.againstTarget(change.keys.firstNotNullOfOrNull { item.targetOf(it, hidden = true) } ?: JsonNull)
        } else {
            request.againstVersion(item.text("version"))
        }

    private fun held(key: String): JsonElement =
        (if (request.setsRelation()) item.targetOf(key) else properties[key]) ?: JsonNull

    private fun passes(key: String, held: JsonElement): Boolean {
        val seen = before[key] ?: over[key]
        return when {
            storedChange[key]?.let(held::holds) == true -> true
            endsOnItsDay(key, held) && seen?.isNone() != false -> true
            seen == null -> held.isNone()
            key in before -> held.sameAs(seen) || movedByNight(key, held, seen)
            else -> held.holds(seen) || storedShown[key]?.sameAs(held) == true || movedByNight(key, held, seen)
        }
    }

    /** Whether [held] is the end day of an item of one day, which the apps read as none. */
    private fun endsOnItsDay(key: String, held: JsonElement): Boolean =
        key == WorkKeys.END_DATE && held.sameAs(properties[WorkKeys.DATE] ?: JsonNull)

    /** Whether the nightly run made [held] of [seen]: it moves an open task to today and closes a missed occurrence. */
    private fun movedByNight(key: String, held: JsonElement, seen: JsonElement): Boolean {
        val ofTasks = day.tasksId != null && item.text("databaseId") == day.tasksId
        val today = day.today
        val from = (seen as? JsonPrimitive)?.takeIf { ofTasks && it.isString }?.content
        if (today == null || from == null) return false
        val now = (held as? JsonPrimitive)?.takeIf { it.isString }?.content
        return when (key) {
            WorkKeys.DATE -> now == today && from < today && properties.text(WorkKeys.STATUS) == STATUS_NOT_DONE
            WorkKeys.STATUS -> now == STATUS_MISSED && from == STATUS_NOT_DONE
            else -> false
        }
    }
}

/** The read of the item [request] writes, with the relation it sets for a write of one. */
internal fun readingWrittenItem(request: ApiRequest): ApiRequest {
    val id = segment(request.path, ITEM_SEGMENT).orEmpty()
    val relation = segment(request.path, RELATION_KEY_SEGMENT)?.takeIf { request.setsRelation() }
    // The server expands a few relations at a time, so the one written is named.
    val query = relation?.let { listOf("include" to "relations", "relations.$it" to "") }.orEmpty()
    return ApiRequest(HttpMethod.Get, "/api/items/$id", query, space = request.space)
}

/** This write on the version [item] has now, whatever changed in it since; `null` for one without a body. */
internal fun ApiRequest.onVersionOf(item: JsonObject): ApiRequest? =
    item.text("version")?.let { version -> body?.let { withVersion(it, version) } }?.let { copy(body = it) }

private const val ITEM_SEGMENT = 3

/**
 * Whether [this] value of the server is what a request sends as [sent]: the same value, or for an object every field
 * sent, since the server adds to a repetition what its preset means.
 */
private fun JsonElement.holds(sent: JsonElement): Boolean =
    if (this is JsonObject && sent is JsonObject && sent.isNotEmpty()) {
        sent.all { (key, value) -> (this[key] ?: JsonNull).sameAs(value) }
    } else {
        sameAs(sent)
    }

/** Whether [this] and [other] are one value: none in any of its forms, numbers by what they count, else the same. */
internal fun JsonElement.sameAs(other: JsonElement): Boolean = when {
    isNone() != other.isNone() -> false
    isNone() -> true
    this is JsonPrimitive && other is JsonPrimitive -> this == other || countsAs(other)
    this is JsonArray && other is JsonArray -> size == other.size && indices.all { this[it].sameAs(other[it]) }
    this is JsonObject && other is JsonObject ->
        (keys + other.keys).all { (this[it] ?: JsonNull).sameAs(other[it] ?: JsonNull) }
    else -> false
}

/** Whether [this] and [other] are numbers of the same size, such as `2` and `2.0`. */
private fun JsonPrimitive.countsAs(other: JsonPrimitive): Boolean =
    !isString && !other.isString && doubleOrNull?.let { it == other.doubleOrNull } == true

/** Whether [this] is no value: `null`, an empty text, an empty list or `false`. */
internal fun JsonElement.isNone(): Boolean = when (this) {
    is JsonNull -> true
    is JsonPrimitive -> if (isString) content.isEmpty() else booleanOrNull == false
    is JsonArray -> isEmpty()
    is JsonObject -> false
}
