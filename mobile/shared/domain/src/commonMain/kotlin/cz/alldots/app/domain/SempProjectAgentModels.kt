package cz.alldots.app.domain

/** The four parts of a project's AGENT.md. */
data class SempGuidance(val purpose: String, val allowed: String, val notAllowed: String, val general: String)

/** Guidance moved onto a newer version; [lost] when a part changed in it gave way to the newer version's. */
data class SempGuidanceRebase(val guidance: SempGuidance, val lost: Boolean)

/**
 * This guidance, written over [from], as written over [onto]: each part changed here stays, every other part and each
 * one that both changed differently is [onto]'s.
 */
fun SempGuidance.rebased(from: SempGuidance, onto: SempGuidance): SempGuidanceRebase {
    var lost = false
    fun part(read: (SempGuidance) -> String): String {
        val mine = read(this)
        val newer = read(onto)
        val keeps = mine != read(from) && newer == read(from)
        if (!keeps && mine != read(from) && mine != newer) lost = true
        return if (keeps) mine else newer
    }
    val moved = SempGuidance(
        purpose = part(SempGuidance::purpose),
        allowed = part(SempGuidance::allowed),
        notAllowed = part(SempGuidance::notAllowed),
        general = part(SempGuidance::general),
    )
    return SempGuidanceRebase(moved, lost)
}

/**
 * The instructions others left for the agent of a project that was shared, waiting to be accepted or discarded;
 * [text] is one Markdown text with the headings the server composes.
 */
data class SempProposedGuidance(val text: String, val version: Int, val savedByName: String?)

/**
 * The guidance with the version it was read at; [updatedAt] is `null` when the project has none yet. [proposed] is
 * what waits for the person, `null` when nothing does.
 */
data class SempGuidanceDocument(
    val guidance: SempGuidance,
    val updatedAt: String?,
    val proposed: SempProposedGuidance? = null,
)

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

    /** Accepts or discards what is proposed and answers the instructions as they are then. */
    suspend fun answerProposal(projectId: String, accept: Boolean): RepositoryResult<SempGuidanceDocument>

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
