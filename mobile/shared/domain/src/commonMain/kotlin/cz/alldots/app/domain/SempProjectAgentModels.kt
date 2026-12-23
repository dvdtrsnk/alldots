package cz.alldots.app.domain

/** The four parts of a project's AGENT.md. */
data class SempGuidance(val purpose: String, val allowed: String, val notAllowed: String, val general: String)

/**
 * This guidance, written over [from], as written over [onto]: each part changed here stays and every other part is
 * [onto]'s. `null` when both changed the same part differently.
 */
fun SempGuidance.rebased(from: SempGuidance, onto: SempGuidance): SempGuidance? {
    val reads = listOf(SempGuidance::purpose, SempGuidance::allowed, SempGuidance::notAllowed, SempGuidance::general)
    val parts = reads.mapNotNull { read ->
        when (read(from)) {
            read(this) -> read(onto)
            read(onto) -> read(this)
            else -> read(this).takeIf { it == read(onto) }
        }
    }
    return parts.takeIf { it.size == reads.size }?.let { (purpose, allowed, notAllowed, general) ->
        SempGuidance(purpose, allowed, notAllowed, general)
    }
}

/** The guidance with the version it was read at; [updatedAt] is `null` when the project has none yet. */
data class SempGuidanceDocument(val guidance: SempGuidance, val updatedAt: String?)

enum class SempDriftKind { PERMISSION, BEHAVIOR }

/** Something Semp does or is told that AGENT.md does not agree with. */
data class SempDriftFinding(
    val id: String,
    val kind: SempDriftKind,
    val claim: String,
    val blocking: Boolean,
    val suggestedAllowedLine: String?,
    val suggestedNotAllowedLine: String?,
)

data class SempDrift(val guidanceUpdatedAt: String?, val findings: List<SempDriftFinding>)

enum class SempDriftChoice { ALLOW, FORBID, DISMISS }

/** One tool the agent may be given in a project. */
data class SempToolGrant(
    val registrationId: String,
    val label: String,
    val toolName: String,
    val requiresApproval: Boolean,
    val granted: Boolean,
    val serverId: String,
    val serverName: String,
    val serverOnline: Boolean,
)

/** Writing the guidance conflicted with a newer version; [current] is what the server holds now. */
sealed interface SempGuidanceSave {
    data class Saved(val document: SempGuidanceDocument) : SempGuidanceSave
    data class Conflict(val current: SempGuidanceDocument) : SempGuidanceSave
}

interface SempProjectAgentRepository {
    /** The name of the project, `null` when it has none. */
    suspend fun projectName(projectId: String): RepositoryResult<String?>

    suspend fun guidance(projectId: String): RepositoryResult<SempGuidanceDocument>

    /** Saves the whole guidance against the version [expectedUpdatedAt] it was read at. */
    suspend fun saveGuidance(
        projectId: String,
        guidance: SempGuidance,
        expectedUpdatedAt: String?,
    ): RepositoryResult<SempGuidanceSave>

    suspend fun drift(projectId: String): RepositoryResult<SempDrift>

    suspend fun resolveDrift(
        projectId: String,
        findingId: String,
        choice: SempDriftChoice,
        expectedGuidanceUpdatedAt: String?,
    ): RepositoryResult<SempGuidanceSave>

    suspend fun grants(projectId: String): RepositoryResult<List<SempToolGrant>>

    suspend fun setGrant(projectId: String, registrationId: String, granted: Boolean): RepositoryResult<Unit>
}
