package cz.alldots.app.data

import io.ktor.http.HttpMethod
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject

private const val SCHEMA_PATH = "/api/schema"

/** The kept `GET /api/schema` of the tenant [space] names, or `null` when it is not kept. */
internal suspend fun OfflineStore.keptSchema(account: String, space: String?): JsonObject? =
    answers.answer(account, ApiRequest(HttpMethod.Get, SCHEMA_PATH, space = space).key())
        ?.let { parseJsonObject(it.body) }

/** The database ids of [this] schema, by canonical key; none without one. */
internal fun JsonObject?.databases(): Map<String, String> {
    val databases = this?.get("databases") as? JsonArray ?: emptyList()
    return databases.mapNotNull { element ->
        val database = element as? JsonObject
        val key = database?.text("key")
        val id = database?.text("databaseId")
        if (key != null && id != null) key to id else null
    }.toMap()
}
