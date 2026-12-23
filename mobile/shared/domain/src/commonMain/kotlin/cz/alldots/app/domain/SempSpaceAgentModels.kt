package cz.alldots.app.domain

import cz.alldots.app.core.SempDatabaseAccess
import cz.alldots.app.core.SempServerSync

/** A database of a space with what a project's agent may do with it. */
data class SempDatabaseGrant(val databaseId: String, val name: String, val access: SempDatabaseAccess)

/** A tool server (MCP); [url] is `null` for one that is not reached over the network. */
data class SempMcpServer(
    val id: String,
    val name: String,
    val active: Boolean,
    val url: String?,
    val sync: SempServerSync,
)

/** How connecting a server ended; [NOT_COPYABLE] is a server that cannot be copied into a space. */
enum class SempServerConnect { CONNECTED, NOT_COPYABLE }

/**
 * What the owner of a space manages for its agents: the databases an agent of a project may use, and the tool servers
 * of the space. The server refuses the requests of the space to every other member.
 */
interface SempSpaceAgentRepository {
    suspend fun databases(projectId: String): RepositoryResult<List<SempDatabaseGrant>>

    suspend fun setDatabaseAccess(
        projectId: String,
        databaseId: String,
        access: SempDatabaseAccess,
    ): RepositoryResult<Unit>

    /** The tool servers of the space. */
    suspend fun servers(): RepositoryResult<List<SempMcpServer>>

    /** The person's own tool servers, which [connect] copies from. */
    suspend fun ownServers(): RepositoryResult<List<SempMcpServer>>

    /** Copies the person's own server [ownServerId], its credential included, into the space. */
    suspend fun connect(ownServerId: String): RepositoryResult<SempServerConnect>

    /** Reads the tools of the space's server [serverId] again. */
    suspend fun sync(serverId: String): RepositoryResult<Unit>

    /** Moves the space's server [serverId] to the trash, from where the server deletes it with its credential later. */
    suspend fun disconnect(serverId: String): RepositoryResult<Unit>
}
