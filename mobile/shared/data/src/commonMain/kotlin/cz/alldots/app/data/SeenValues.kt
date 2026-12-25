package cz.alldots.app.data

import io.ktor.http.HttpMethod
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private const val ITEM_SEGMENT = 3
private const val RELATION_KEY_SEGMENT = 5
private const val CREATED_STATUS = 201
internal const val IF_VERSION = "ifVersion"
internal const val EXPECTED_TARGET = "expectedTargetItemId"
private const val TARGET = "targetItemId"
private const val TITLE = "title"

/**
 * What a screen shows of the item a change of a space is made to, passed beside the request and never sent: [over], the
 * values it shows where the change writes, by property key and encoded like the change, for a screen that knows them
 * better than the newest answer kept; and [version], that of the item it shows, for a route whose request names none.
 */
class ShownValues(val over: JsonObject? = null, val version: String? = null)

/**
 * The values this write of a space sets, by property key, on the routes whose writes are compared with the server's
 * item; `null` for any other route and for the personal tenant. A repetition is the value it was sent as.
 */
internal fun ApiRequest.comparedChange(): JsonObject? {
    if (space == null) return null
    val sent = parseJsonObject(body) ?: JsonObject(emptyMap())
    fun one(key: String, value: JsonElement?) = JsonObject(mapOf(key to (value ?: JsonNull)))
    return when (QueuedRoute.of(method, path)) {
        QueuedRoute.PATCH_ITEM -> sent.objectAt("properties")
        QueuedRoute.SET_RELATION -> segment(path, RELATION_KEY_SEGMENT)?.let { one(it, sent[TARGET]) }
        QueuedRoute.SET_TASK_RECURRENCE -> one(WorkKeys.RECURRENCE, JsonObject(sent - IF_VERSION))
        QueuedRoute.CLEAR_TASK_RECURRENCE -> one(WorkKeys.RECURRENCE, null)
        QueuedRoute.PAGE_TITLE -> one(TITLE, sent[TITLE])
        else -> null
    }
}

/** Whether this is the compared write of a relation, whose value is the id of its one target. */
internal fun ApiRequest.setsRelation(): Boolean = QueuedRoute.of(method, path) == QueuedRoute.SET_RELATION

/** The version this write of an item is made against, or `null` when it names none. */
internal fun ApiRequest.namedVersion(): String? =
    parseJsonObject(body)?.text(IF_VERSION) ?: query.firstOrNull { (name, _) -> name == IF_VERSION }?.second

/** This write refused by the server unless the item still has [version]; one that names no version for `null`. */
internal fun ApiRequest.againstVersion(version: String?): ApiRequest {
    if (method == HttpMethod.Delete) {
        val rest = query.filterNot { (name, _) -> name == IF_VERSION }
        return copy(query = if (version == null) rest else rest + (IF_VERSION to version))
    }
    val sent = parseJsonObject(body) ?: return this
    val next = if (version == null) sent - IF_VERSION else sent + (IF_VERSION to JsonPrimitive(version))
    return copy(body = JsonObject(next).toString())
}

/** This write of a relation refused by the server unless its target is still [target], `null` for none. */
internal fun ApiRequest.againstTarget(target: JsonElement): ApiRequest =
    parseJsonObject(body)?.let { copy(body = JsonObject(it + (EXPECTED_TARGET to target)).toString()) } ?: this

/** Whether the server refuses this write of a space with `409` when what it replaces is not what it names. */
internal fun ApiRequest.isConditional(): Boolean = comparedChange() != null &&
    (namedVersion() != null || parseJsonObject(body)?.containsKey(EXPECTED_TARGET) == true)

/**
 * What the server stored for this acknowledged write of a space, by property key: the values of the [answer] for the
 * keys of an item change or a repetition, the target of a relation as it was sent, the title a page got, and for an item
 * or an occurrence this write created all its properties and the relations sent. Empty for the personal tenant, for a
 * route that is not compared and for an occurrence somebody else had stored (`200`).
 */
internal fun ApiRequest.storedValues(answer: ApiResponse.Success): Map<String, JsonElement> {
    if (space == null) return emptyMap()
    val route = QueuedRoute.of(method, path)
    val stored = parseJsonObject(answer.body)
    val properties = stored?.objectAt("properties")
    if (route == QueuedRoute.CREATE_ITEM || route == QueuedRoute.OCCURRENCE) {
        val created = answer.status == CREATED_STATUS && properties != null
        return if (created) properties.orEmpty() + sentRelations() else emptyMap()
    }
    val change = comparedChange() ?: return emptyMap()
    return when (route) {
        QueuedRoute.SET_RELATION -> change
        QueuedRoute.PAGE_TITLE -> stored?.get(TITLE)?.let { mapOf(TITLE to it) } ?: change
        else -> properties?.let { change.keys.associateWith { key -> it[key] ?: JsonNull } }.orEmpty()
    }
}

/** The first target of each relation this create sets, by key. */
private fun ApiRequest.sentRelations(): Map<String, JsonElement> =
    (parseJsonObject(body)?.get("relations") as? JsonArray).orEmpty().mapNotNull { element ->
        val relation = element as? JsonObject
        val target = (relation?.get("targetItemIds") as? JsonArray)?.firstOrNull()
        relation?.text("propertyKey")?.let { it to (target ?: JsonNull) }
    }.toMap()

/** The id of the item this write is made to or creates, by the server's id where [ids] has it. */
internal fun QueuedWrite.itemId(ids: Map<String, String>): String? =
    (newId ?: segment(path, ITEM_SEGMENT))?.let { ids[it] ?: it }

/** What the server stored for [key] when it acknowledged this write, `null` when the write did not tell. */
internal fun SettledWrite.storedValue(key: String): JsonElement? =
    stored[key] ?: JsonNull.takeIf { write.newId != null && stored.isNotEmpty() }

/**
 * [this] waiting write once the server acknowledged [settled], an own change of the same item: what the server stored for
 * the keys that one wrote is what the person saw there.
 */
internal fun QueuedWrite.seenAfter(settled: SettledWrite, ids: Map<String, String>): QueuedWrite {
    val seen = before ?: return this
    if (space != settled.write.space || itemId(ids) != settled.write.itemId(ids)) return this
    val stored = toRequest().comparedChange()?.keys.orEmpty()
        .mapNotNull { key -> settled.storedValue(key)?.let { key to it } }.toMap()
    return copy(before = seen + stored, over = over - stored.keys)
}

/** [this] refused write as it is sent again, over the server's values [replaced] that the person was shown. */
internal fun QueuedWrite.seeing(replaced: Map<String, JsonElement>): QueuedWrite {
    val seen = before ?: return this
    val request = toRequest().againstVersion(null)
    return copy(
        body = request.body,
        query = request.query.map { (name, value) -> listOf(name, value) },
        before = seen + replaced,
        over = over - replaced.keys,
    )
}

/** The single target of the relation [key] of this item, `null` when the item does not carry the relation. */
internal fun JsonObject.targetOf(key: String, hidden: Boolean = false): JsonElement? {
    val targets = objectAt("relations")?.get(key) as? JsonArray ?: return null
    val target = targets.firstOrNull { hidden || (it as? JsonObject)?.flag("hidden") != true }
    return target?.idOf()?.let(::JsonPrimitive) ?: JsonNull
}

/**
 * Finds the values the person saw where a write of a space writes ([QueuedWrite.before], [QueuedWrite.over]), as the
 * write is appended to [queue]; [kept] lists the kept answers naming an item, the newest first. It runs under one hold
 * of the store's lock with the append, so no acknowledgment falls between the two.
 */
internal class SeenValues(private val queue: QueueState, private val kept: (String) -> Sequence<KeptBody>) {
    /** One value the person saw: the server's ([before]), or as a screen passed it ([over]); neither is unknown. */
    private class Seen(
        val before: JsonElement? = null,
        val over: JsonElement? = null,
        /** The version of the kept answer that holds [before] itself, with no own change laid over it. */
        val version: String? = null,
        /** Whether an own change of the key waits or was acknowledged, so what is shown may hide a newer value. */
        val hidden: Boolean = true,
    )

    /**
     * [write] with what the person saw of each key it sets, for which the screen passed [shown]. It names a version only
     * when what the person saw is that version's: otherwise the version could hold another member's value that an own
     * change hid, and the write is compared before it is sent. A write that is not compared is returned as it is.
     */
    fun of(write: QueuedWrite, shown: ShownValues?): QueuedWrite {
        val request = write.toRequest()
        val change = request.resolved(queue.ids).comparedChange()
        val item = write.itemId(queue.ids)
        val named = request.namedVersion() ?: shown?.version
        val versionless = named == null && QueuedRoute.of(request.method, request.path) == QueuedRoute.PATCH_ITEM
        if (change == null || item == null || versionless) return write
        val own = OwnWrites(queue, item, write.space)
        val over = shown?.over?.resolvedValues(queue.ids).orEmpty()
        val values = change.keys.associateWith { key ->
            own.waitingFor(key)?.let { waiting -> Seen(waiting.before?.get(key), waiting.over[key]) }
                ?: over[key]?.let { passed -> own.storedFor(key, passed)?.let(::Seen) ?: Seen(over = passed) }
                ?: seenIn(item, key, named, own, relation = request.setsRelation())
        }
        val versions = values.values.map { it.version }.distinct()
        val conditional = if (request.setsRelation()) request else request.againstVersion(versions.singleOrNull())
        return write.copy(
            body = conditional.body,
            query = conditional.query.map { (name, value) -> listOf(name, value) },
            before = values.mapNotNull { (key, seen) -> seen.before?.let { key to it } }.toMap(),
            over = values.mapNotNull { (key, seen) -> seen.over?.let { key to it } }.toMap(),
        )
    }

    /** What the kept answers hold for [key] of [item] in the version [named], under the own changes since. */
    private fun seenIn(item: String, key: String, named: String?, own: OwnWrites, relation: Boolean): Seen {
        val madeUp = named != null && own.madeUp(named)
        val held = if (madeUp) null else heldValue(item, key, named, relation, first = !own.settled(key))
        val laidOver = own.newestStored(key, after = held?.since ?: 0)
        return when {
            held != null && laidOver != null -> Seen(before = laidOver)
            held != null -> Seen(before = held.value, version = held.version)
            madeUp || named == null -> Seen(before = laidOver)
            // Nothing hides a newer value from the person: the version they name is the one they saw.
            else -> Seen(version = named.takeUnless { own.settled(key) })
        }
    }

    private class Held(val value: JsonElement, val version: String?, val since: Long)

    /**
     * The value of [key] in the kept answers of [item]. In the version [named], an item is preferred to an entry of the
     * calendar and, of several, the one read first, unless any will do ([first]); without one, the newest item kept.
     */
    private fun heldValue(item: String, key: String, named: String?, relation: Boolean, first: Boolean): Held? {
        fun inItem(body: KeptBody): Held? =
            body.root.firstObject { it.text("id") == item && it["databaseId"] is JsonPrimitive && it.names(named) }
                ?.let { node ->
                    val value = if (relation) node.targetOf(key) else node.objectAt("properties")?.let { it[key] ?: JsonNull }
                    value?.let { Held(it, node.text("version"), body.since) }
                }

        fun inEntry(body: KeptBody): Held? = ENTRY_FIELDS[key]?.let { field ->
            body.root.firstObject { it.isEntry(item) && it.names(named) }
                ?.let { Held(it[field] ?: JsonNull, it.text("version"), body.since) }
        }
        val items = kept(item).mapNotNull(::inItem)
        return when {
            named == null -> items.firstOrNull()
            first -> items.firstOrNull() ?: kept(item).mapNotNull(::inEntry).firstOrNull()
            else -> items.minByOrNull { it.since } ?: kept(item).mapNotNull(::inEntry).minByOrNull { it.since }
        }
    }

    private fun JsonObject.names(version: String?) = version == null || text("version") == version
}

/** The person's own writes of [item] in [space] that [queue] holds: those that wait and those the server acknowledged. */
private class OwnWrites(private val queue: QueueState, item: String, space: String?) {
    private val waiting = queue.writes.filter { it.space == space && it.itemId(queue.ids) == item }
    private val settled = queue.settled.filter { it.write.space == space && it.write.itemId(queue.ids) == item }

    /** The last write that waits and sets [key]; one that creates the item sets every key. */
    fun waitingFor(key: String): QueuedWrite? = waiting.lastOrNull { it.newId != null || it.sent(key) != null }

    /** Whether an acknowledged write set [key]. */
    fun settled(key: String): Boolean = settled.any { it.write.newId != null || it.write.sent(key) != null }

    /** What the server stored for [key] when it acknowledged the last write numbered above [after] that tells. */
    fun newestStored(key: String, after: Long): JsonElement? =
        settled.lastOrNull { it.seq > after && it.storedValue(key) != null }?.storedValue(key)

    /** What the server stored for the last acknowledged write that set [key] to exactly [value]. */
    fun storedFor(key: String, value: JsonElement): JsonElement? =
        settled.lastOrNull { it.write.sent(key)?.sameAs(value) == true }?.storedValue(key)

    /** Whether [version] is the time one of these writes was queued, which the device answers in place of a version. */
    fun madeUp(version: String): Boolean = (waiting + settled.map { it.write }).any { it.queuedAt == version }

    /** The value this write sets [key] to, `null` when it does not set it. */
    private fun QueuedWrite.sent(key: String): JsonElement? {
        val request = toRequest().resolved(queue.ids)
        if (newId == null) return request.comparedChange()?.get(key)
        return parseJsonObject(request.body)?.objectAt("properties")?.get(key) ?: request.sentRelations()[key]
    }
}
