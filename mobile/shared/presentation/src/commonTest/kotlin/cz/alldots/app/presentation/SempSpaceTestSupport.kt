package cz.alldots.app.presentation

import cz.alldots.app.core.SempDatabaseAccess
import cz.alldots.app.core.SempServerSync
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempDatabaseGrant
import cz.alldots.app.domain.SempMcpServer
import cz.alldots.app.domain.SempServerConnect
import cz.alldots.app.domain.SempSpaceAgentRepository
import cz.alldots.app.domain.SpaceAccess
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.yield

fun sempServer(id: String, sync: SempServerSync = SempServerSync.OK, name: String = "Server $id") =
    SempMcpServer(id, name, active = true, url = "https://$id.example", sync = sync)

/** What the owner of a space manages; [calls] names every request in the order they came. */
class FakeSempSpaceAgentRepository : SempSpaceAgentRepository {
    val calls = mutableListOf<String>()
    var databasesAnswer: RepositoryResult<List<SempDatabaseGrant>> =
        RepositoryResult.Content(listOf(SempDatabaseGrant("d1", "Tasks", SempDatabaseAccess.READ)))

    /** The servers of the space; a connected one is added and a disconnected one removed. */
    var servers = listOf(sempServer("s1"))
    var serversFail = false

    /** Runs before the servers are answered, for a refusal the server also tells the access of the space. */
    var onServers: () -> Unit = {}

    /** Holds the answer of the servers, read before it, until it completes. */
    var serversGate: CompletableDeferred<Unit>? = null
    var ownServersAnswer: RepositoryResult<List<SempMcpServer>> =
        RepositoryResult.Content(listOf(sempServer("own1"), sempServer("own2")))
    var connectAnswer: RepositoryResult<SempServerConnect> = RepositoryResult.Content(SempServerConnect.CONNECTED)
    var writeAnswer: RepositoryResult<Unit> = sempContent()

    /** The answers of the next changes of a database's access, before [writeAnswer]; each change waits for its own. */
    val heldAccess = ArrayDeque<CompletableDeferred<RepositoryResult<Unit>>>()

    override suspend fun databases(projectId: String): RepositoryResult<List<SempDatabaseGrant>> {
        heldBack()?.let { return it }
        calls += "databases $projectId"
        return databasesAnswer
    }

    override suspend fun setDatabaseAccess(
        projectId: String,
        databaseId: String,
        access: SempDatabaseAccess,
    ): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        calls += "setDatabaseAccess $projectId $databaseId $access"
        return heldAccess.removeFirstOrNull()?.await() ?: writeAnswer
    }

    override suspend fun servers(): RepositoryResult<List<SempMcpServer>> {
        heldBack()?.let { return it }
        calls += "servers"
        onServers()
        val listed = servers
        serversGate?.await()
        return if (serversFail) sempFailure() else RepositoryResult.Content(listed)
    }

    override suspend fun ownServers(): RepositoryResult<List<SempMcpServer>> {
        heldBack()?.let { return it }
        calls += "ownServers"
        return ownServersAnswer
    }

    override suspend fun connect(ownServerId: String): RepositoryResult<SempServerConnect> {
        heldBack()?.let { return it }
        calls += "connect $ownServerId"
        if (connectAnswer == RepositoryResult.Content(SempServerConnect.CONNECTED)) {
            servers = servers + sempServer("copy-$ownServerId", SempServerSync.NEVER)
        }
        return connectAnswer
    }

    override suspend fun sync(serverId: String): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        calls += "sync $serverId"
        return writeAnswer
    }

    override suspend fun disconnect(serverId: String): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        calls += "disconnect $serverId"
        if (writeAnswer is RepositoryResult.Content) servers = servers.filterNot { it.id == serverId }
        return writeAnswer
    }
}

/**
 * The agent of a space whose member has [role], as the device keeps it and as the server says. [serverRole] is the one
 * a refresh past the kept list answers, and [serverReads] counts those.
 */
class SempSpaceFixture(role: SpaceRole?) {
    var keptRole: SpaceRole? = role
    var serverRole: SpaceRole? = role
    var serverReads = 0
    val owner = FakeSempSpaceAgentRepository()
    val access = SpaceAccess { fromServer ->
        if (fromServer) {
            serverReads += 1
            // A request suspends, so the page sees the refusal before the answer.
            yield()
        }
        if (fromServer) serverRole else keptRole
    }
    val space = SempSpace(access, owner)
}
