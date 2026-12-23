package cz.alldots.app.data

import cz.alldots.app.core.SempDatabaseAccess
import cz.alldots.app.core.SempServerSync
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempDatabaseGrant
import cz.alldots.app.domain.SempMcpServer
import cz.alldots.app.domain.SempServerConnect
import cz.alldots.app.domain.SempSpaceAgentRepository
import cz.alldots.app.domain.map
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val SERVERS_PATH = "/api/mcp-servers"
private const val NOT_COPYABLE_CODE = "mcp_server_not_copyable"

/** The server waits for the tool server, which may be slow to answer or not answer at all. */
private const val SYNC_TIMEOUT_MILLIS = 120_000L

@Serializable
internal data class SempDatabaseGrantsDto(val rows: List<SempDatabaseGrantDto>)

@Serializable
internal data class SempDatabaseGrantDto(val databaseId: String, val name: String, val access: String)

@Serializable
internal data class SempMcpServerDto(
    val id: String,
    val name: String,
    val active: Boolean = false,
    val url: String? = null,
    val syncStatus: String,
)

/**
 * What the owner of the space [spaceId] manages for its agents, over the space's [api]. The person's own servers and
 * the copy of one of them into the space are requests of the personal tenant, so a refusal of the copy is told to the
 * space's access here. A server is disconnected by moving its item to the trash, whose purge deletes the credential.
 * That write is not queued, because the person has to know whether the agents lost the server.
 */
class HttpSempSpaceAgentRepository(
    private val api: AuthenticatedApi,
    private val spaceId: String,
) : SempSpaceAgentRepository {

    override suspend fun databases(projectId: String): RepositoryResult<List<SempDatabaseGrant>> =
        api.send(HttpMethod.Get, grantsPath(projectId)).decode<SempDatabaseGrantsDto>().then { dto ->
            dto.rows.mapAll { row -> row.access.toAccess()?.let { SempDatabaseGrant(row.databaseId, row.name, it) } }
        }

    override suspend fun setDatabaseAccess(
        projectId: String,
        databaseId: String,
        access: SempDatabaseAccess,
    ): RepositoryResult<Unit> {
        val body = buildJsonObject {
            put("databaseId", databaseId)
            put("access", access.wireName())
        }
        return api.send(HttpMethod.Patch, grantsPath(projectId), body = body.toString()).ignoreBody()
    }

    override suspend fun servers(): RepositoryResult<List<SempMcpServer>> = serversOf(api)

    override suspend fun ownServers(): RepositoryResult<List<SempMcpServer>> = serversOf(api.personal)

    override suspend fun connect(ownServerId: String): RepositoryResult<SempServerConnect> {
        val body = buildJsonObject { put("spaceId", spaceId) }.toString()
        val answer = api.personal.send(HttpMethod.Post, "$SERVERS_PATH/$ownServerId/copy-to-space", body = body)
        if (answer is ApiResponse.Failure) {
            api.spaces.refused(answer, spaceId)
            if (answer.errorCode() == NOT_COPYABLE_CODE) return RepositoryResult.Content(SempServerConnect.NOT_COPYABLE)
        }
        return answer.ignoreBody().map { SempServerConnect.CONNECTED }
    }

    override suspend fun sync(serverId: String): RepositoryResult<Unit> =
        api.send(HttpMethod.Post, "$SERVERS_PATH/$serverId/sync", requestTimeoutMillis = SYNC_TIMEOUT_MILLIS)
            .ignoreBody()

    override suspend fun disconnect(serverId: String): RepositoryResult<Unit> =
        api.send(HttpMethod.Delete, "/api/items/$serverId", goesLast = true).ignoreBody()

    private suspend fun serversOf(tenant: AuthenticatedApi): RepositoryResult<List<SempMcpServer>> =
        tenant.send(HttpMethod.Get, SERVERS_PATH).decode<List<SempMcpServerDto>>().then { rows ->
            rows.mapAll { row ->
                row.syncStatus.toSync()?.let { SempMcpServer(row.id, row.name, row.active, row.url, it) }
            }
        }

    private fun grantsPath(projectId: String) = "/api/projects/$projectId/database-grants"
}

private fun String.toAccess(): SempDatabaseAccess? = when (this) {
    "none" -> SempDatabaseAccess.NONE
    "read" -> SempDatabaseAccess.READ
    "write" -> SempDatabaseAccess.WRITE
    else -> null
}

private fun SempDatabaseAccess.wireName(): String = when (this) {
    SempDatabaseAccess.NONE -> "none"
    SempDatabaseAccess.READ -> "read"
    SempDatabaseAccess.WRITE -> "write"
}

private fun String.toSync(): SempServerSync? = when (this) {
    "ok" -> SempServerSync.OK
    "error" -> SempServerSync.ERROR
    "never" -> SempServerSync.NEVER
    else -> null
}
