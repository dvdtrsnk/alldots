package cz.alldots.app.presentation

import cz.alldots.app.core.SempDatabaseAccess
import cz.alldots.app.domain.RepositoryResult

/** What the person who manages the agent sees of it; [failed] when a part could not be read. */
internal class SempManagedParts(
    val servers: List<SempToolServer>,
    val databases: List<SempDatabaseRow>,
    val failed: Boolean,
)

/**
 * What the person who manages a project's agent decides: the tools it may use and, in a space, the databases it may use
 * and the tool servers the space is connected to ([SempAgentServersFlow]). A tool and a database switch at once and go
 * back when the server refuses them. Nothing is requested once [mayManage] says no.
 */
internal class SempAgentToolsFlow(
    private val projectId: String,
    private val cases: SempProjectAgentCases,
    private val host: FlowHost<SempProjectAgentState, SempProjectAgentEffect>,
    private val count: WriteCount,
    private val mayManage: () -> Boolean,
) {
    private val servers = cases.space?.let { SempAgentServersFlow(it, ::readServers, host, count) }

    private val tools = SwitchWrites<Boolean>(
        scope = host.scope,
        count = count,
        show = { id, granted ->
            host.update { state ->
                state.copy(servers = state.servers.withGrants { if (it.registrationId == id) granted else it.granted })
            }
        },
        failed = ::changeFailed,
        write = { id, granted -> ifManaging { cases.edit.setGrant(projectId, id, granted) } },
    )

    private val databases = cases.space?.let { space ->
        SwitchWrites<SempDatabaseAccess>(
            scope = host.scope,
            count = count,
            show = { id, access ->
                host.update { state ->
                    state.copy(databases = state.databases.map { if (it.id == id) it.copy(access = access) else it })
                }
            },
            failed = ::changeFailed,
            write = { id, access -> ifManaging { space.setDatabaseAccess(projectId, id, access) } },
        )
    }

    fun onAction(action: SempProjectAgentAction.Manage) {
        when (action) {
            is SempProjectAgentAction.SetTool -> setTool(action.registrationId, action.granted)
            is SempProjectAgentAction.SetDatabase -> setDatabase(action.databaseId, action.access)
            is SempProjectAgentAction.SyncServer -> servers?.sync(action.serverId)
            is SempProjectAgentAction.DisconnectServer -> servers?.disconnect(action.serverId)
            SempProjectAgentAction.ChooseServer -> servers?.choose()
            SempProjectAgentAction.CloseServerChoice -> servers?.closeChoice()
            is SempProjectAgentAction.ConnectServer -> servers?.connect(action.ownServerId)
        }
    }

    suspend fun read(): SempManagedParts {
        val servers = readServers()
        val granted = cases.space?.let { space -> ifManaging { space.databases(projectId) } }
        return SempManagedParts(
            servers = servers.orEmpty(),
            databases = (granted as? RepositoryResult.Content)?.value.orEmpty().map { it.toRow().chosen() },
            failed = servers == null || (cases.space != null && granted !is RepositoryResult.Content),
        )
    }

    /** The tools by server, in a space with every server connected to it; `null` when they cannot be read. */
    private suspend fun readServers(): List<SempToolServer>? {
        val grants = (ifManaging { cases.load.grants(projectId) } as? RepositoryResult.Content)?.value
        val connected = cases.space?.let { space -> ifManaging { space.servers() } }
        val listed = when {
            grants == null -> null
            cases.space == null -> grants.toServers()
            else -> (connected as? RepositoryResult.Content)?.value?.withTools(grants)
        }
        return listed?.withGrants { tools.value(it.registrationId, it.granted) }
    }

    /** Runs [request] while the person manages the agent; the server refuses it to every other member. */
    private suspend fun <T> ifManaging(request: suspend () -> RepositoryResult<T>): RepositoryResult<T>? =
        if (mayManage()) guarded { request() } else null

    private fun setTool(id: String, granted: Boolean) {
        val row = host.state.servers.flatMap { it.tools }.firstOrNull { it.registrationId == id } ?: return
        tools.set(id, row.granted, granted)
    }

    private fun setDatabase(id: String, access: SempDatabaseAccess) {
        val row = host.state.databases.firstOrNull { it.id == id } ?: return
        databases?.set(id, row.access, access)
    }

    /** This row with the access the person chose last. */
    private fun SempDatabaseRow.chosen() = copy(access = databases?.value(id, access) ?: access)

    private fun changeFailed() = host.update { it.copy(changeFailed = true) }
}
