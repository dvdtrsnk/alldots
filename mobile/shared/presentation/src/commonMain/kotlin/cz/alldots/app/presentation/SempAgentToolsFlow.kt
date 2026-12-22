package cz.alldots.app.presentation

import cz.alldots.app.core.SempDatabaseAccess
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempSpaceAgentRepository
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** What the person who manages the agent sees of it; [failed] when a part could not be read. */
internal class SempManagedParts(
    val servers: List<SempToolServer>,
    val databases: List<SempDatabaseRow>,
    val failed: Boolean,
)

/**
 * What the person who manages a project's agent decides: the tools it may use and, in a space, the databases it may use
 * and the tool servers the space is connected to ([SempAgentServersFlow]). A tool and a database switch at once and go
 * back when the server refuses them.
 */
internal class SempAgentToolsFlow(
    private val projectId: String,
    private val cases: SempProjectAgentCases,
    private val host: FlowHost<SempProjectAgentState, SempProjectAgentEffect>,
) {
    private val servers = cases.space?.let { SempAgentServersFlow(it, ::readServers, host) }

    fun onAction(action: SempProjectAgentAction.Manage) {
        when (action) {
            is SempProjectAgentAction.SetTool -> setTool(action.registrationId, action.granted)
            is SempProjectAgentAction.SetDatabase ->
                cases.space?.let { setDatabase(it, action.databaseId, action.access) }
            is SempProjectAgentAction.SyncServer -> servers?.sync(action.serverId)
            is SempProjectAgentAction.DisconnectServer -> servers?.disconnect(action.serverId)
            SempProjectAgentAction.ChooseServer -> servers?.choose()
            SempProjectAgentAction.CloseServerChoice -> servers?.closeChoice()
            is SempProjectAgentAction.ConnectServer -> servers?.connect(action.ownServerId)
        }
    }

    suspend fun read(): SempManagedParts {
        val servers = readServers()
        val databases = cases.space?.let { space -> guarded { space.databases(projectId) } }
        return SempManagedParts(
            servers = servers.orEmpty(),
            databases = (databases as? RepositoryResult.Content)?.value.orEmpty().map { it.toRow() },
            failed = servers == null || (cases.space != null && databases !is RepositoryResult.Content),
        )
    }

    /** The tools by server, in a space with every server connected to it; `null` when they cannot be read. */
    private suspend fun readServers(): List<SempToolServer>? {
        val grants = (guarded { cases.load.grants(projectId) } as? RepositoryResult.Content)?.value
        val connected = cases.space?.let { space -> guarded { space.servers() } }
        return when {
            grants == null -> null
            cases.space == null -> grants.toServers()
            else -> (connected as? RepositoryResult.Content)?.value?.withTools(grants)
        }
    }

    private fun setTool(registrationId: String, granted: Boolean) {
        host.update { it.copy(servers = it.servers.withTool(registrationId, granted)) }
        host.scope.launch {
            val result = guarded { cases.edit.setGrant(projectId, registrationId, granted) }
            currentCoroutineContext().ensureActive()
            if (result !is RepositoryResult.Content) {
                host.update { it.copy(servers = it.servers.withTool(registrationId, !granted), changeFailed = true) }
            }
        }
    }

    private fun setDatabase(space: SempSpaceAgentRepository, databaseId: String, access: SempDatabaseAccess) {
        val before = host.state.databases.firstOrNull { it.id == databaseId }?.access ?: return
        showAccess(databaseId, access)
        host.scope.launch {
            val result = guarded { space.setDatabaseAccess(projectId, databaseId, access) }
            currentCoroutineContext().ensureActive()
            if (result !is RepositoryResult.Content) {
                showAccess(databaseId, before)
                host.update { it.copy(changeFailed = true) }
            }
        }
    }

    private fun showAccess(databaseId: String, access: SempDatabaseAccess) {
        host.update { state ->
            state.copy(databases = state.databases.map { if (it.id == databaseId) it.copy(access = access) else it })
        }
    }
}
