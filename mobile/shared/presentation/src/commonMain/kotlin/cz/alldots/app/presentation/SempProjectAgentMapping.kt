package cz.alldots.app.presentation

import cz.alldots.app.domain.SempDatabaseGrant
import cz.alldots.app.domain.SempDriftFinding
import cz.alldots.app.domain.SempDriftKind
import cz.alldots.app.domain.SempGuidance
import cz.alldots.app.domain.SempMcpServer
import cz.alldots.app.domain.SempProjectRun
import cz.alldots.app.domain.SempProjectTask
import cz.alldots.app.domain.SempRunStatus
import cz.alldots.app.domain.SempRunTrigger
import cz.alldots.app.domain.SempToolGrant
import cz.alldots.app.domain.SpaceAccess

/**
 * This state for the member of the space of [access], or for the person's own project without one: what they may do,
 * and nothing of what they may not.
 */
internal fun SempProjectAgentState.allowedBy(access: SpaceAccess?): SempProjectAgentState {
    val mayEdit = access == null || !access.readOnly.value
    val mayManage = access == null || access.owner.value
    return copy(
        inSpace = access != null,
        canEdit = mayEdit,
        canManage = mayManage,
        form = form.takeIf { mayEdit },
        servers = if (mayManage) servers else emptyList(),
        choice = choice.takeIf { mayManage },
        databases = if (mayManage) databases else emptyList(),
    )
}

internal fun SempGuidance.toSections() = SempSections(purpose, allowed, notAllowed, general)

internal fun SempGuidance.with(section: SempSection, text: String): SempGuidance = when (section) {
    SempSection.PURPOSE -> copy(purpose = text)
    SempSection.ALLOWED -> copy(allowed = text)
    SempSection.NOT_ALLOWED -> copy(notAllowed = text)
    SempSection.GENERAL -> copy(general = text)
}

/** A permission finding has no line to add; the person can only close it. */
internal fun SempDriftFinding.toFinding() = SempFinding(
    id = id,
    kind = when (kind) {
        SempDriftKind.PERMISSION -> SempFindingKind.PERMISSION
        SempDriftKind.BEHAVIOR -> SempFindingKind.BEHAVIOR
    },
    claim = claim,
    blocking = blocking,
    canAllow = kind == SempDriftKind.BEHAVIOR && suggestedAllowedLine != null,
    canForbid = kind == SempDriftKind.BEHAVIOR && suggestedNotAllowedLine != null,
)

/** The tools grouped by the server that offers them, in the order the servers first appear. */
internal fun List<SempToolGrant>.toServers(): List<SempToolServer> =
    groupBy { it.serverId }.map { (id, grants) ->
        SempToolServer(
            id = id,
            name = grants.first().serverName,
            online = grants.first().serverOnline,
            tools = grants.map { SempToolRow(it.registrationId, it.label, it.requiresApproval, it.granted) },
        )
    }

/**
 * The servers connected to a space with the tools of [grants], in the order they were connected, then any other
 * server that offers a tool.
 */
internal fun List<SempMcpServer>.withTools(grants: List<SempToolGrant>): List<SempToolServer> {
    val offering = grants.toServers()
    val connected = map { server ->
        val offered = offering.firstOrNull { it.id == server.id }
        SempToolServer(
            id = server.id,
            name = server.name,
            online = offered?.online ?: server.active,
            tools = offered?.tools.orEmpty(),
            connection = SempServerConnection(server.url, server.sync),
        )
    }
    return connected + offering.filter { offered -> none { it.id == offered.id } }
}

internal fun SempDatabaseGrant.toRow() = SempDatabaseRow(databaseId, name, access)

internal fun List<SempToolServer>.withTool(registrationId: String, granted: Boolean): List<SempToolServer> =
    map { server ->
        server.copy(
            tools = server.tools.map { if (it.registrationId == registrationId) it.copy(granted = granted) else it },
        )
    }

/** The row of a task; a task [inSpace] offers no thread. */
internal fun SempProjectTask.toRow(inSpace: Boolean) = SempTaskRow(
    id = id,
    name = name,
    ruleLabel = ruleLabel,
    enabled = enabled,
    threadId = threadId.takeUnless { inSpace },
    lastAt = lastAt,
    lastFailed = lastFailed,
    lastWaiting = lastWaiting,
    lastErrorSummary = lastErrorSummary,
    task = task,
    rule = rule,
)

internal fun SempProjectRun.toRow() = SempAgentRunRow(
    id = id,
    runId = runId,
    messageId = messageId,
    title = title,
    trigger = when (trigger) {
        SempRunTrigger.USER -> SempRunTriggerKind.USER
        SempRunTrigger.TICK -> SempRunTriggerKind.TICK
        SempRunTrigger.MCP -> SempRunTriggerKind.MCP
        SempRunTrigger.SUPERVISOR -> SempRunTriggerKind.SUPERVISOR
    },
    startedAt = startedAt,
    durationMs = durationMs,
    costUsd = costUsd,
    display = when (status) {
        SempRunStatus.RUNNING -> SempRunDisplay.RUNNING
        SempRunStatus.DONE -> SempRunDisplay.DONE
        SempRunStatus.WAITING_APPROVAL -> SempRunDisplay.WAITING_APPROVAL
        SempRunStatus.ERROR -> SempRunDisplay.ERROR
    },
    errorSummary = errorSummary,
)
