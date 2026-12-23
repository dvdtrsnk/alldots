package cz.alldots.app.presentation

import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempServerConnect
import cz.alldots.app.domain.SempSpaceAgentRepository
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * The tool servers of a space: reading the tools of one again, disconnecting one, and connecting one of the person's
 * own. The server answers first and the page shows it after. [read] answers the servers with their tools, `null` when
 * the person stopped managing them.
 */
internal class SempAgentServersFlow(
    private val space: SempSpaceAgentRepository,
    private val read: suspend () -> RepositoryResult<List<SempToolServer>>?,
    private val host: FlowHost<SempProjectAgentState, SempProjectAgentEffect>,
    private val count: WriteCount,
) {
    private var choiceJob: Job? = null

    /** Reads the tools of a server again. A failed read is shown on the server too, so the list is read after both. */
    fun sync(serverId: String) = onServer(serverId) {
        val result = guarded { space.sync(serverId) }
        currentCoroutineContext().ensureActive()
        count.add()
        val servers = count.settled(read)
        host.update {
            it.showing(servers, idle = serverId)
                .copy(changeFailed = it.changeFailed || result !is RepositoryResult.Content)
        }
    }

    fun disconnect(serverId: String) = onServer(serverId) {
        val result = guarded { space.disconnect(serverId) }
        currentCoroutineContext().ensureActive()
        if (result is RepositoryResult.Content) {
            count.add()
            host.update { state -> state.copy(servers = state.servers.filterNot { it.id == serverId }) }
        } else {
            host.update { it.copy(servers = it.servers.withBusy(serverId, false), changeFailed = true) }
        }
    }

    /** Runs [work] on a connected server that nothing else is being done with. */
    private fun onServer(serverId: String, work: suspend () -> Unit) {
        val connection = host.state.servers.firstOrNull { it.id == serverId }?.connection ?: return
        if (connection.busy) return
        host.update { it.copy(servers = it.servers.withBusy(serverId, true)) }
        host.scope.launch { work() }
    }

    fun choose() {
        choiceJob?.cancel()
        host.update { it.copy(choice = SempServerChoice()) }
        choiceJob = host.scope.launch {
            val result = guarded { space.ownServers() }
            currentCoroutineContext().ensureActive()
            val own = (result as? RepositoryResult.Content)?.value
            host.update { state ->
                state.copy(
                    choice = state.choice?.copy(
                        phase = if (own == null) ChoicesPhase.ERROR else ChoicesPhase.READY,
                        servers = own.orEmpty().map { SempServerOption(it.id, it.name, it.url) },
                    ),
                )
            }
        }
    }

    /** Closes the choice; one that is connecting a server stays until the server answered. */
    fun closeChoice() {
        host.update { state -> state.copy(choice = state.choice?.takeIf { it.connectingId != null }) }
    }

    fun connect(ownServerId: String) {
        val choice = host.state.choice
        if (choice == null || choice.connectingId != null || choice.servers.none { it.id == ownServerId }) return
        host.update { it.copy(choice = choice.copy(connectingId = ownServerId, failure = null)) }
        host.scope.launch {
            val answer = (guarded { space.connect(ownServerId) } as? RepositoryResult.Content)?.value
            currentCoroutineContext().ensureActive()
            when (answer) {
                SempServerConnect.CONNECTED -> {
                    count.add()
                    val servers = count.settled(read)
                    host.update { it.showing(servers).copy(choice = null) }
                }
                SempServerConnect.NOT_COPYABLE -> connectFailed(SempConnectFailure.NOT_COPYABLE)
                null -> connectFailed(SempConnectFailure.FAILED)
            }
        }
    }

    private fun connectFailed(failure: SempConnectFailure) {
        host.update { it.copy(choice = it.choice?.copy(connectingId = null, failure = failure)) }
    }
}

/**
 * This page with [servers] read again, each still busy that is, but the one that is [idle] now. Servers that could not
 * be read stay as they are, which the page says of a failure.
 */
private fun SempProjectAgentState.showing(
    servers: RepositoryResult<List<SempToolServer>>?,
    idle: String? = null,
): SempProjectAgentState {
    val busy = this.servers.filter { it.connection?.busy == true && it.id != idle }.map { it.id }
    val read = (servers as? RepositoryResult.Content)?.value
    val listed = read ?: idle?.let { this.servers.withBusy(it, false) } ?: this.servers
    return copy(
        servers = busy.fold(listed) { list, id -> list.withBusy(id, true) },
        partialFailure = partialFailure || servers is RepositoryResult.Failure,
    )
}

private fun List<SempToolServer>.withBusy(serverId: String, busy: Boolean): List<SempToolServer> = map { server ->
    if (server.id == serverId) server.copy(connection = server.connection?.copy(busy = busy)) else server
}
