package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.SempApproval
import cz.alldots.app.domain.SempApprovalExecution
import cz.alldots.app.domain.SempApprovalRisk
import cz.alldots.app.domain.SempApprovalSource
import cz.alldots.app.domain.SempApprovalStatus

/** How much a request can hurt, as the server classifies it. */
enum class SempRisk { IRREVERSIBLE, OUTBOUND, BREAKS_LINK, WRITE }

/** Where a request came from: a chat, an automatic task, or an app that calls Semp over MCP. */
enum class SempOrigin { CHAT, TICK, MCP }

/**
 * Where a request stands. [APPROVING] and [REJECTING] are a decision on its way to the server; [QUEUED] is approved
 * and waiting to be carried out; [CONFLICT] is approved but not carried out because the data changed meanwhile.
 */
enum class SempDecisionState { PENDING, APPROVING, REJECTING, QUEUED, EXECUTED, REJECTED, CONFLICT }

/**
 * One approval request. The description is a template [descriptionKey] with its [descriptionParams] (names and
 * counts), never rendered text; the app writes it in its own language. [decisionFailed] is set when the last try to
 * decide it did not reach the server. A request of a space the person owns has its [spaceId] and [spaceName], and no
 * thread: its run is what the person can open.
 */
data class SempApprovalItem(
    val id: String,
    val descriptionKey: String?,
    val descriptionParams: Map<String, String>,
    val callLabel: String?,
    val argumentKeys: List<String>,
    val risk: SempRisk,
    val origin: SempOrigin,
    val threadId: String?,
    val threadTitle: String?,
    val heartbeatName: String?,
    val projectName: String?,
    val requestedAt: String,
    val runId: String,
    val breaksLink: Boolean,
    val decision: SempDecisionState,
    val conflictKey: String?,
    val decisionFailed: Boolean = false,
    val decisionFailure: FailureKind? = null,
    val spaceId: String? = null,
    val spaceName: String? = null,
)

internal fun SempApproval.toItem(): SempApprovalItem = SempApprovalItem(
    id = id,
    descriptionKey = description?.key,
    descriptionParams = description?.params.orEmpty(),
    callLabel = call.label ?: toolName,
    argumentKeys = call.argumentKeys,
    risk = when (risk) {
        SempApprovalRisk.IRREVERSIBLE -> SempRisk.IRREVERSIBLE
        SempApprovalRisk.OUTBOUND -> SempRisk.OUTBOUND
        SempApprovalRisk.BREAKS_LINK -> SempRisk.BREAKS_LINK
        SempApprovalRisk.WRITE -> SempRisk.WRITE
    },
    origin = when (source) {
        SempApprovalSource.CHAT -> SempOrigin.CHAT
        SempApprovalSource.TICK -> SempOrigin.TICK
        SempApprovalSource.MCP -> SempOrigin.MCP
    },
    threadId = threadId,
    threadTitle = threadTitle,
    heartbeatName = heartbeatName,
    projectName = projectName,
    requestedAt = requestedAt,
    runId = runId,
    breaksLink = breaksLink,
    decision = decisionState(),
    conflictKey = conflictKey,
    spaceId = space?.id,
    spaceName = space?.name,
)

private fun SempApproval.decisionState(): SempDecisionState = when (status) {
    SempApprovalStatus.PENDING -> SempDecisionState.PENDING
    SempApprovalStatus.REJECTED -> SempDecisionState.REJECTED
    SempApprovalStatus.APPROVED -> when (execution) {
        SempApprovalExecution.QUEUED, SempApprovalExecution.NOT_RUN -> SempDecisionState.QUEUED
        SempApprovalExecution.SUCCEEDED -> SempDecisionState.EXECUTED
        SempApprovalExecution.CONFLICT -> SempDecisionState.CONFLICT
    }
}
