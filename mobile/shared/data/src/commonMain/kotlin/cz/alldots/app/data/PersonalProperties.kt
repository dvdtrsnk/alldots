package cz.alldots.app.data

import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpMethod
import kotlinx.serialization.json.JsonObject
import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi

/**
 * The keys of the personal properties of each database of a space, by the database's key, from the space's schema. A
 * member of a space writes them with `PUT /api/items/:id/personal`; a write that names one in an item write is refused.
 * The personal tenant has none to split: its writes name every property in one item write, so no schema is read for it.
 */
@OptIn(ExperimentalAtomicApi::class)
internal class PersonalProperties(private val api: AuthenticatedApi) {
    private val kept = AtomicReference<Map<String, Set<String>>?>(null)

    /** The personal keys among [properties] of a database with the key [databaseKey]; none outside a space. */
    suspend fun split(databaseKey: String?, properties: JsonObject): Split {
        if (api.spaceId == null || databaseKey == null) return Split(JsonObject(emptyMap()), properties)
        val personal = keys()[databaseKey].orEmpty()
        val own = properties.filterKeys { it in personal }
        return Split(JsonObject(own), JsonObject(properties - own.keys))
    }

    private suspend fun keys(): Map<String, Set<String>> =
        kept.load() ?: read()?.also { kept.store(it) } ?: emptyMap()

    private suspend fun read(): Map<String, Set<String>>? {
        val schema = (api.send(HttpMethod.Get, "/api/schema").decode<SchemaDto>() as? RepositoryResult.Content)?.value
        return schema?.databases?.mapNotNull { database ->
            database.key?.let { key -> key to database.properties.filter { it.personal }.map { it.key }.toSet() }
        }?.toMap()
    }

    /** [personal] is what the personal route takes, [shared] what the item write takes. */
    class Split(val personal: JsonObject, val shared: JsonObject)
}
