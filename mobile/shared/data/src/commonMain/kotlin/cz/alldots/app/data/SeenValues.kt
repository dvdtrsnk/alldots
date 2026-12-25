package cz.alldots.app.data

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** The single target of the relation [key] of this item, `null` when the item does not carry the relation. */
internal fun JsonObject.targetOf(key: String, hidden: Boolean = false): JsonElement? {
    val targets = objectAt("relations")?.get(key) as? JsonArray ?: return null
    val target = targets.firstOrNull { hidden || (it as? JsonObject)?.flag("hidden") != true }
    return target?.idOf()?.let(::JsonPrimitive) ?: JsonNull
}

/**
 * Finds the values the person saw where a write of a space writes ([QueuedWrite.before], [QueuedWrite.over]), as the
 * write is appended to [queue]; [naming] lists the kept answers naming an item, the newest first. It runs under one hold
 * of the store's lock with the append, so no acknowledgment falls between the two.
 */
internal class SeenValues(private val queue: QueueState, private val naming: (String) -> Sequence<KeptBody>) {
    private val read = HashMap<String, Sequence<KeptBody>>()

    /** The kept answers naming [item], each read from the disk once however many keys ask. */
    private fun kept(item: String): Sequence<KeptBody> = read.getOrPut(item) { naming(item).remembered() }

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
        val own = OwnWrites(queue, item, write.space, relation = request.setsRelation())
        val over = shown?.over?.resolvedValues(queue.ids).orEmpty()
        val values = change.keys.associateWith { key ->
            own.waitingFor(key)?.let { waiting -> Seen(waiting.before?.get(key), waiting.over[key]) }
                ?: over[key]?.let { passed -> own.storedFor(key, passed)?.let(::Seen) ?: Seen(over = passed) }
                ?: seenIn(item, key, named, own)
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

    /**
     * The properties of the item [itemId] of [space] in the newest answer kept of it, with what the own changes
     * acknowledged since wrote laid over them; `null` when nothing of it is kept.
     */
    fun lastKnown(itemId: String, space: String): JsonObject? {
        val item = queue.ids[itemId] ?: itemId
        val (properties, since) = kept(item).firstNotNullOfOrNull { body ->
            body.root.itemWithId(item, whole = true)?.objectAt("properties")?.let { it to body.since }
        } ?: return null
        return JsonObject(properties + OwnWrites(queue, item, space, relation = false).storedAfter(since))
    }

    /** What the kept answers hold for [key] of [item] in the version [named], under the own changes since. */
    private fun seenIn(item: String, key: String, named: String?, own: OwnWrites): Seen {
        val served = named?.takeUnless(own::madeUp)
        val first = !own.settled(key)
        // A read may have replaced the answer in the version named before the screen that shows it was told. When only
        // own changes lie between the two, the person saw what the newer one holds.
        val followed = served?.let(own::followed)
        val held = when (named) {
            null, served -> heldValue(item, key, served, own.relation, first)
                ?: followed?.let { heldValue(item, key, it.version, own.relation, first) }
            else -> null
        }
        val laidOver =
            if (held == null && served != null) followed?.stored?.get(key) else own.newestStored(key, held?.since ?: 0)
        return when {
            held != null && laidOver == null -> Seen(before = held.value, version = held.version)
            laidOver != null || served == null -> Seen(before = laidOver)
            // Nothing hides a newer value from the person: the version they name is the one they saw.
            else -> Seen(version = (followed?.version ?: served).takeIf { first })
        }
    }

    private class Held(val value: JsonElement, val version: String?, val since: Long)

    /**
     * The value of [key] in the kept answers of [item]. In the version [named], an item is preferred to an entry of the
     * calendar and, of several, the one read first, unless any will do ([first]); without one, the newest item kept.
     */
    private fun heldValue(item: String, key: String, named: String?, relation: Boolean, first: Boolean): Held? {
        val items = kept(item).mapNotNull { it.valueInItem(item, key, named, relation) }
        val entries = kept(item).mapNotNull { it.valueInEntry(item, key, named) }
        return when {
            named == null -> items.firstOrNull()
            first -> items.firstOrNull() ?: entries.firstOrNull()
            else -> items.minByOrNull { it.since } ?: entries.minByOrNull { it.since }
        }
    }

    private fun KeptBody.valueInItem(item: String, key: String, named: String?, relation: Boolean): Held? {
        val row = root.firstObject { it.isRow(item) && it.names(named) }
        val value = if (relation) row?.targetOf(key) else row?.objectAt("properties")?.let { it[key] ?: JsonNull }
        return value?.let { Held(it, row?.text("version"), since) }
    }

    private fun KeptBody.valueInEntry(item: String, key: String, named: String?): Held? =
        ENTRY_FIELDS[key]?.let { field ->
            root.firstObject { it.isEntry(item) && it.names(named) }
                ?.let { Held(it[field] ?: JsonNull, it.text("version"), since) }
        }

    /** Whether [this] is the item [id] itself and not a relation's target, which carries no version. */
    private fun JsonObject.isRow(id: String) =
        text("id") == id && this["databaseId"] is JsonPrimitive && text("version") != null

    private fun JsonObject.names(version: String?) = version == null || text("version") == version
}

/** [this] sequence read once: what one walk read, the next ones get from memory. */
private fun <T> Sequence<T>.remembered(): Sequence<T> {
    val rest = iterator()
    val known = mutableListOf<T>()
    return sequence {
        var next = 0
        while (next < known.size || rest.hasNext()) {
            if (next == known.size) known += rest.next()
            yield(known[next])
            next += 1
        }
    }
}
