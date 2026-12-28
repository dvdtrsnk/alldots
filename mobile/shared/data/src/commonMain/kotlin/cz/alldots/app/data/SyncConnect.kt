package cz.alldots.app.data

import cz.alldots.app.domain.RepositoryResult
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject

private const val CONNECT_PATH = "/api/sync/connect"
private const val PERSONAL_TENANT = "personal"
private val CURSOR = Regex("[0-9]{1,18}")

/** What `GET /api/sync/connect` answered: every tenant of the person, and the spaces of them as the list of spaces. */
internal class ConnectAnswer(val tenants: List<ConnectTenant>, val spaces: ApiResponse.Success)

/** The tenant of [space] (`null` for the personal one); [caughtUp] is `null` for a tenant the server could not read. */
internal class ConnectTenant(val space: String?, val caughtUp: CaughtUp?)

/** What a tenant changed since the cursor sent for it, and its schema: its version and database keys by id. */
internal class CaughtUp(
    val cursor: String,
    val reset: Boolean,
    val changes: List<SyncChangeDto>,
    val schemaVersion: String,
    val databaseKeys: Map<String, String>,
)

/** Everything a connect of the sync socket needs of every tenant, read by one request. */
internal class SyncConnect(private val api: AuthenticatedApi) {
    /**
     * Reads the tenants, each caught up since its cursor of [cursors] (`null` is the personal tenant), for at most
     * [timeoutMillis]. `null` for every answer that is not a readable `200`: one that does not hold the personal
     * tenant, or a space that does not match its tenant.
     */
    suspend fun read(cursors: Map<String?, String>, timeoutMillis: Long): ConnectAnswer? {
        val since = cursors.entries.sortedBy { it.key.orEmpty() }
            .joinToString(",") { (space, cursor) -> "${space ?: PERSONAL_TENANT}:$cursor" }
        val path = if (since.isEmpty()) CONNECT_PATH else "$CONNECT_PATH?since=$since"
        val answer = api.readFromServer(path, timeoutMillis) as? ApiResponse.Success
        val dto = (answer?.decode<ConnectDto>() as? RepositoryResult.Content)?.value
        return dto?.let { connectAnswer(answer.status, it.tenants) }
    }

    private fun connectAnswer(status: Int, listed: List<ConnectTenantDto>): ConnectAnswer? {
        val tenants = listed.mapNotNull { it.read() }
        val ids = tenants.map { it.space }
        if (tenants.size != listed.size || null !in ids || ids.distinct().size != ids.size) return null
        val spaces = JsonObject(mapOf("spaces" to JsonArray(listed.mapNotNull { it.space })))
        return ConnectAnswer(tenants, ApiResponse.Success(status, spaces.toString()))
    }

    private fun ConnectTenantDto.read(): ConnectTenant? {
        val id = tenant.takeUnless { it == PERSONAL_TENANT }
        val matches = if (id == null) space == null else space?.asSpace()?.id == id
        return when {
            !matches -> null
            error != null -> ConnectTenant(id, null)
            else -> caughtUp()?.let { ConnectTenant(id, it) }
        }
    }

    private fun ConnectTenantDto.caughtUp(): CaughtUp? {
        val cursor = cursor?.takeIf(CURSOR::matches) ?: return null
        return reset?.let { reset ->
            changes?.let { changes ->
                schema?.let { schema ->
                    val keys = schema.databases.mapNotNull { database -> database.key?.let { database.id to it } }
                    CaughtUp(cursor, reset, changes, schema.version, keys.toMap())
                }
            }
        }
    }

    private fun JsonObject.asSpace(): SpaceDto? = try {
        ApiJson.decodeFromJsonElement(SpaceDto.serializer(), this)
    } catch (_: SerializationException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    }
}

@Serializable
private data class ConnectDto(val tenants: List<ConnectTenantDto>)

@Serializable
private data class ConnectTenantDto(
    val tenant: String,
    val space: JsonObject? = null,
    val cursor: String? = null,
    val reset: Boolean? = null,
    val changes: List<SyncChangeDto>? = null,
    val schema: ConnectSchemaDto? = null,
    val error: ConnectErrorDto? = null,
)

@Serializable
private data class ConnectSchemaDto(val version: String, val databases: List<ConnectDatabaseDto>)

@Serializable
private data class ConnectDatabaseDto(val id: String, val key: String? = null)

@Serializable
private data class ConnectErrorDto(val code: String)
