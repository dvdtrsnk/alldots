package cz.alldots.app.data

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull

private const val ITEM_SEGMENT = 3
private const val EVENT_SERIES_PATH = "/api/events/series/"

/** The id of the item this write is made to or creates, by the server's id where [ids] has it. */
internal fun QueuedWrite.itemId(ids: Map<String, String>): String? =
    (newId ?: segment(path, ITEM_SEGMENT))?.let { ids[it] ?: it }

/**
 * The relation this write takes a target from, without one: it is empty then when it holds one at most, as every relation
 * whose writes are compared. Nothing for another write.
 */
internal fun ApiRequest.emptied(): Map<String, JsonElement> =
    segment(path, RELATION_KEY_SEGMENT)?.takeIf { QueuedRoute.of(method, path) == QueuedRoute.REMOVE_RELATION }
        ?.let { mapOf(it to JsonNull) }.orEmpty()

/**
 * What the server stored for [key], a property or a [relation], when it acknowledged this write; `null` when the write
 * did not tell.
 */
internal fun SettledWrite.storedValue(key: String, relation: Boolean): JsonElement? =
    stored[key] ?: JsonNull.takeIf { write.fills(relation) && stored.isNotEmpty() }

/**
 * Whether this write creates its item and so says what every property of it is, or with [relation] every relation. An
 * occurrence of an event gets the relations of its series, which its answer does not name.
 */
private fun QueuedWrite.fills(relation: Boolean): Boolean =
    newId != null && !(relation && path.startsWith(EVENT_SERIES_PATH))

/**
 * [this] waiting write once the server acknowledged [settled], an own change of the same item: what the server stored for
 * the keys that one wrote is what the person saw there. A change of a key they saw no value of is held by the version it
 * names alone, so where [settled] was written against that one, it names the version [settled] left. What the server
 * stored for a key of [unseen] is not what the person saw.
 */
internal fun QueuedWrite.seenAfter(
    settled: SettledWrite,
    ids: Map<String, String>,
    unseen: Set<String> = emptySet(),
): QueuedWrite {
    val ofOneItem = shownIn == settled.write.shownIn && itemId(ids) == settled.write.itemId(ids)
    val seen = before?.takeIf { ofOneItem } ?: return this
    val request = toRequest()
    val stored = (request.comparedChange()?.keys.orEmpty() - unseen)
        .mapNotNull { key -> settled.storedValue(key, request.setsRelation())?.let { key to it } }.toMap()
    val held = request.namedVersion()
    val unknown = request.comparedChange()?.keys.orEmpty().any { it !in seen && it !in over && it !in stored }
    val moved = settled.version?.takeIf { unknown && held != null && held == settled.against }
    return (if (moved == null) this else naming(moved)).copy(before = seen + stored, over = over - stored.keys)
}

/** [this] write against [version] of its item, or without a condition for `null`. */
private fun QueuedWrite.naming(version: String?): QueuedWrite {
    val request = toRequest().againstVersion(version)
    return copy(body = request.body, query = request.query.map { (name, value) -> listOf(name, value) })
}

/**
 * [this] refused write as it is sent again, over the server's values [replaced] that the person was shown; as it was
 * when it was refused for another reason.
 */
internal fun QueuedWrite.seeing(replaced: Map<String, JsonElement>): QueuedWrite {
    val seen = before?.takeIf { replaced.isNotEmpty() } ?: return this
    return naming(null).copy(before = seen + replaced, over = over - replaced.keys)
}

/**
 * The version [answer] says this write left its item in, when a later change may replace whatever the item holds there:
 * a create or a change the [personal] tenant answered, and in a space one made on a version alone, which is a create
 * nobody changed since or a change that names the version it replaces and went out [alone] on it. `null` for any other
 * write, whose answer may hold what other members wrote.
 */
internal fun ApiRequest.versionLeft(answer: ApiResponse.Success, personal: Boolean, alone: Boolean): String? {
    val version = parseJsonObject(answer.body)?.text("version")
    return when (QueuedRoute.of(method, path)) {
        QueuedRoute.CREATE_ITEM -> version?.takeIf { personal || it == FIRST_VERSION }
        QueuedRoute.PATCH_ITEM -> version?.takeIf { personal || (alone && namedVersion() != null) }
        else -> null
    }
}

/** What [answer] of the server tells of this write that later changes of the item need. */
internal fun ApiRequest.stored(answer: ApiResponse.Success): StoredAnswer {
    val from = namedVersion()?.takeIf { comparedChange() != null }
    val values = storedValues(answer)
    return StoredAnswer(
        values = if (space == null) emptyMap() else values,
        against = from,
        version = from?.let { parseJsonObject(answer.body)?.text("version") },
        personal = if (space == null) values else emptyMap(),
    )
}

/** The version of an item nobody changed since it was created. */
internal const val FIRST_VERSION = "1"

/** What the acknowledged own writes of one item tell, in whichever tenant they are shown. */
internal class Acknowledged(private val writes: List<SettledWrite>) {
    /** The version the last of them that tells left ([SettledWrite.left]). */
    val version: String? get() = writes.lastOrNull { it.left != null }?.left

    /** What the server stored for each of [keys] at the newest of them that tells, none for a key it only found set. */
    fun stored(keys: Set<String>): Map<String, JsonElement> = keys.mapNotNull { key ->
        writes.asReversed().filterNot { key in it.found }
            .firstNotNullOfOrNull { it.storedValue(key, relation = false) ?: it.personal[key] }
            ?.let { key to it }
    }.toMap()
}

/** The [Acknowledged] writes of [item]; the keys asked for are its properties. */
internal fun QueueState?.acknowledgedOf(item: String?): Acknowledged =
    Acknowledged(this?.settled?.filter { it.write.itemId(ids) == item }.orEmpty())

/** What own changes made of an item one after the other: its [version] after the last and what the server [stored]. */
internal class Followed(val version: String, val stored: Map<String, JsonElement>)

/**
 * The person's own writes of [item] in [space] that [queue] holds: those that wait and those the server acknowledged. The
 * keys asked for are properties of the item or, with [relation], its relations.
 */
internal class OwnWrites(private val queue: QueueState, item: String, space: String?, val relation: Boolean) {
    private val waiting = queue.writes.filter { it.shownIn == space && it.itemId(queue.ids) == item }
    private val settled = queue.settled.filter { it.write.shownIn == space && it.write.itemId(queue.ids) == item }

    /** The last write that waits and sets [key]; one that creates the item sets every key. */
    fun waitingFor(key: String): QueuedWrite? = waiting.lastOrNull { it.fills(relation) || it.sent(key) != null }

    /** Whether an acknowledged write set [key]. */
    fun settled(key: String): Boolean = settled.any { it.write.fills(relation) || it.write.sent(key) != null }

    /** What the server stored for [key] when it acknowledged the last write numbered above [after] that tells. */
    fun newestStored(key: String, after: Long): JsonElement? =
        settled.lastOrNull { it.seq > after && it.storedValue(key, relation) != null }?.storedValue(key, relation)

    /** What the server stored for the writes acknowledged after [seq], a later one over the ones before it. */
    fun storedAfter(seq: Long): Map<String, JsonElement> =
        settled.filter { it.seq > seq }.fold(emptyMap()) { all, write -> all + write.stored }

    /** What the server stored for the last acknowledged write that set [key] to exactly [value]. */
    fun storedFor(key: String, value: JsonElement): JsonElement? =
        settled.lastOrNull { it.write.sent(key)?.sameAs(value) == true }?.storedValue(key, relation)

    /**
     * What the acknowledged writes made of the item in [version], each against the version the one before it left;
     * `null` when none was made against it.
     */
    fun followed(version: String): Followed? = settled.fold(null) { last: Followed?, write ->
        val next = write.version?.takeIf { write.against == (last?.version ?: version) }
        if (next == null) last else Followed(next, last?.stored.orEmpty() + write.stored)
    }

    /** Whether [version] is the time one of these writes was queued, which the device answers in place of a version. */
    fun madeUp(version: String): Boolean = (waiting + settled.map { it.write }).any { it.queuedAt == version }

    /** The value this write sets [key] to, `null` when it does not set it. */
    private fun QueuedWrite.sent(key: String): JsonElement? {
        val request = toRequest().resolved(queue.ids)
        if (newId == null) return request.comparedChange()?.get(key)
        return parseJsonObject(request.body)?.objectAt("properties")?.get(key) ?: request.sentRelations()[key]
    }
}
