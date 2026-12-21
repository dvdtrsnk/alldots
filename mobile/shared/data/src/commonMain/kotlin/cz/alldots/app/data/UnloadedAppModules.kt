package cz.alldots.app.data

import io.ktor.http.HttpMethod
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.concurrent.atomics.ExperimentalAtomicApi

private val DATABASE_READ = Regex("^/api/databases/([^/]+)/(query|facets)$")
private val ITEM_READ = Regex("^/api/items/([^/]+)(/related|/page)?$")

/**
 * What the offline layer shows of the databases the app modules own until the app modules are loaded. Until the first
 * list of an account has loaded in this process ([OfflineStore.loadedAppModules]) every app module counts as off, as it
 * does for a tenant that switched none on, because what the device kept may be of an app module that was switched off
 * elsewhere since it was read. The first list's drop ([LoadedAppModules]) removes the answers the server then holds
 * off, and the gate opens after it.
 *
 * [gate] is taken before a kept answer is read, and is `null` once the list is loaded. It does two things with a kept
 * answer. It holds it back when it belongs to a database an app module owns ([ClosedDatabases.filter]), and the read
 * goes to the server alone, whose answer (`404` for a closed app module) replaces the kept one. And it leaves out of
 * every other answer what names such a database, as the server's answer for an app module that is off leaves it out:
 * the catalog, the schema, the overview, the relation targets of an item, the related collections. The note pages the
 * device keeps ([OfflinePages]) take the gate too, for the server's copy of a page of an item in such a database
 * ([ClosedDatabases.holdsBackPage]); a page that holds a local text is the person's own and is not held back.
 */
@OptIn(ExperimentalAtomicApi::class)
internal class UnloadedAppModules(private val store: OfflineStore) {
    /**
     * Takes the list the device kept for [account] as the loaded one, unless a list of the account is loaded or none is
     * kept, and tells whether it did. Only a process without a connection does, as nothing else can load the list.
     */
    suspend fun adoptKept(account: String): Boolean {
        val current = store.loadedAppModules.load()
        val kept = if (current?.account != account) store.appModules.list(account) else null
        return kept != null &&
            store.loadedAppModules.compareAndSet(current, LoadedList(account, kept, store.answersClearedNow()))
    }

    /**
     * The gate for the reads of [account] that start now: `null` when a list of the account is loaded, so that nothing
     * is held back. The list is stored after the answers a switch removes are gone, so a gate taken before the kept
     * answer is read leaves no answer that the switch removed to be returned. The databases are those the catalogs the
     * device read named as owned by an app module ([KeptAppModules.ownedDatabases]), which the device keeps even when
     * its latest catalog, the server's answer for an app module that is off, no longer names them.
     */
    suspend fun gate(account: String): ClosedDatabases? =
        if (store.loadedAppModules.load()?.account == account) {
            null
        } else {
            ClosedDatabases(store, account, store.appModules.ownedDatabases(account))
        }
}

/** The databases the app modules own, as seen by a read made while the app modules are not loaded. */
internal class ClosedDatabases(
    private val store: OfflineStore,
    private val account: String,
    private val owned: OwnedDatabases,
) {
    /** The strings of an answer that mean a closed database may be named in it. */
    private val quoted: List<String> = (owned.ids + owned.keys + APP_MODULE_KEYS).map { "\"$it\"" }

    /**
     * What a read of [request] may be answered with out of [answer], the one kept for it: `null` when [answer] belongs to
     * a database an app module owns, else [answer] without what names such a database. An answer belongs to a database
     * when its request names it (`POST /api/databases/:id/query` and `/facets`) or reads an item of it
     * (`GET /api/items/:id` with `/related` and `/page`); the item's database is its own `databaseId`, or the one of a
     * kept copy of it. With no database known to be owned nothing is held back, and an item read whose database is not
     * known is, as the item may be in one.
     */
    suspend fun filter(request: ApiRequest, answer: KeptAnswer): KeptAnswer? = when {
        belongsToClosed(request, answer) -> null
        else -> withoutClosed(answer.body)?.let { body -> answer.copy(body = body, etag = null) } ?: answer
    }

    /** [item], a kept copy of an item, unless it is of a database an app module owns, without what names one. */
    fun filter(item: JsonObject): JsonObject? =
        if (item.text("databaseId").isIn(owned.ids)) null else item.withoutClosedValues()

    /**
     * Whether the page the device kept for an item, under any of [itemIds] (the id it was written under and the
     * server's), is the server's copy of an item in a database an app module owns. The database is the one of the
     * newest kept whole copy of the item. An item no kept answer places is not held back, unlike its `/page` and
     * `/related` reads: the page of an item the device made and the server has not answered for yet has no copy
     * to place it by, and it holds the text the person wrote.
     */
    suspend fun holdsBackPage(vararg itemIds: String): Boolean = itemIds.any { id ->
        store.answers.newestObject(account, id, whole = true)?.text("databaseId").isIn(owned.ids)
    }

    private suspend fun belongsToClosed(request: ApiRequest, answer: KeptAnswer): Boolean {
        val route = request.path.substringBefore('?')
        val database = DATABASE_READ.matchEntire(route)?.takeIf { request.method == HttpMethod.Post }
        val item = ITEM_READ.matchEntire(route)?.takeIf { request.method == HttpMethod.Get }
        return when {
            database != null -> database.groupValues[1] in owned.ids
            item != null && owned.ids.isNotEmpty() ->
                itemDatabase(item.groupValues[1], answer.takeIf { item.groupValues[2].isEmpty() })
                    ?.let { it in owned.ids } ?: true
            else -> false
        }
    }

    /** The database of the item [id]: the one its own [answer] names, else the one of the newest kept copy of it. */
    private suspend fun itemDatabase(id: String, answer: KeptAnswer?): String? =
        (answer?.let { decodedTree(it.body) } as? JsonObject)?.text("databaseId")
            ?: store.answers.newestObject(account, id, whole = true)?.text("databaseId")

    /** [body] without what names a closed database, or `null` when it names none. */
    private fun withoutClosed(body: String): String? {
        if (quoted.none { body.contains(it) }) return null
        val tree = decodedTree(body)
        return tree?.withoutClosed()?.takeIf { it != tree }?.toString()
    }

    /**
     * [this] without the element of any array that names a closed database: the databases of the catalog and the
     * schema, the collections of the overview, the relation targets of an item, the related collections, the relation
     * properties that point at one.
     */
    private fun JsonElement.withoutClosed(): JsonElement = when (this) {
        is JsonArray -> JsonArray(filterNot { it is JsonObject && it.namesClosed() }.map { it.withoutClosed() })
        is JsonObject -> withoutClosedValues()
        is JsonPrimitive -> this
    }

    private fun JsonObject.withoutClosedValues(): JsonObject =
        JsonObject(mapValues { (_, value) -> value.withoutClosed() })

    private fun JsonObject.namesClosed(): Boolean =
        text("databaseId").isIn(owned.ids) ||
            text("targetDatabaseId").isIn(owned.ids) ||
            (this["config"] as? JsonObject)?.text("targetDatabaseId").isIn(owned.ids) ||
            text("databaseKey").isIn(owned.keys) ||
            text("ownerModuleId").isIn(APP_MODULE_KEYS)
}

private fun String?.isIn(set: Set<String>): Boolean = this != null && this in set

private fun decodedTree(body: String): JsonElement? = try {
    Json.parseToJsonElement(body)
} catch (_: SerializationException) {
    null
} catch (_: IllegalArgumentException) {
    null
}
