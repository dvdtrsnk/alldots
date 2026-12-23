package cz.alldots.app.domain

/** Where an approval request came from. */
enum class SempApprovalSource { CHAT, TICK, MCP }

/** How much a request can hurt, as the server's closed key. */
enum class SempApprovalRisk { IRREVERSIBLE, OUTBOUND, BREAKS_LINK, WRITE }

enum class SempApprovalStatus { PENDING, APPROVED, REJECTED }

/** What came of an approved request. [NOT_RUN] is a request not approved (yet). */
enum class SempApprovalExecution { NOT_RUN, QUEUED, SUCCEEDED, CONFLICT }

/** What the server snapshotted about a request: a template key and its parameters, never rendered text. */
data class SempApprovalDescription(val key: String, val params: Map<String, String>)

/** What the request calls: a generic operation, an MCP tool or a module tool, with only the names of its arguments. */
data class SempApprovalCall(val label: String?, val argumentKeys: List<String>)

/** The shared space a request belongs to: the one the run that asked for it works in. */
data class SempApprovalSpace(val id: String, val name: String)

/**
 * One request; its [id] is unique across the tenants. [decidedAt] is `null` while it waits, and [space] is `null` for
 * a request of the person's own tenant.
 */
data class SempApproval(
    val id: String,
    val toolName: String,
    val risk: SempApprovalRisk,
    val requestedAt: String,
    val description: SempApprovalDescription?,
    val call: SempApprovalCall,
    val runId: String,
    val projectName: String?,
    val source: SempApprovalSource,
    val threadId: String?,
    val threadTitle: String?,
    val heartbeatName: String?,
    val breaksLink: Boolean,
    val status: SempApprovalStatus,
    val execution: SempApprovalExecution,
    val conflictKey: String?,
    val decidedAt: String? = null,
    val space: SempApprovalSpace? = null,
)

data class SempApprovalsPage(val rows: List<SempApproval>, val nextCursor: String?)

/** The approval requests of one tenant. */
interface SempApprovalRepository {
    /** The requests that wait ([pending] `true`) or that were decided, newest first. */
    suspend fun list(pending: Boolean, cursor: String?): RepositoryResult<SempApprovalsPage>

    suspend fun pendingCount(): RepositoryResult<Int>

    /** One request in any status. */
    suspend fun get(approvalId: String): RepositoryResult<SempApproval>

    /** One request as the server has it at the moment, past what the device keeps. */
    suspend fun current(approvalId: String): RepositoryResult<SempApproval>

    /**
     * Approves or rejects [approvalId]; the answer is the server's, the request as it stands after the decision. A
     * decision that cannot reach the server fails and is not kept for later.
     */
    suspend fun decide(approvalId: String, approve: Boolean): RepositoryResult<SempApproval>
}
