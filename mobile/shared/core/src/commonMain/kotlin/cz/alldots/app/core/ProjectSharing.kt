package cz.alldots.app.core

/**
 * Why the server refused a request about the sharing of a project, for a reason the person can understand: the ones a
 * shared project has as well ([NOT_FOUND] to [VALIDATION_FAILED], see [SpaceRefusal]), the project cannot be shared
 * ([NOT_SHAREABLE]), it is being moved ([TRANSFER_RUNNING]), it is part of a shared one ([ALREADY_SHARED]) or it is
 * not shared ([NOT_SHARED]).
 */
enum class ProjectSharingRefusal {
    NOT_FOUND,
    OWNER_REQUIRED,
    OWNER_CANNOT_LEAVE,
    MEMBER_IS_OWNER,
    RATE_LIMITED,
    VALIDATION_FAILED,
    NOT_SHAREABLE,
    TRANSFER_RUNNING,
    ALREADY_SHARED,
    NOT_SHARED,
}

/**
 * Why a project cannot be shared now. With [EVENTS_NOT_SAVED] and [CALENDAR_SIGN_IN] the preview names the events that
 * stand in the way.
 */
enum class ProjectSharingBlock {
    TRANSFER_RUNNING,
    SYSTEM_PROJECT,
    PART_OF_SHARED,
    ACCOUNT_INACTIVE,
    EVENTS_NOT_SAVED,
    CALENDAR_SIGN_IN,
}

/**
 * What made a move of a project fail: events a connected calendar does not have ([EVENTS_NOT_SAVED]) or cannot save
 * before the person signs in to its account again ([CALENDAR_SIGN_IN]), or no room on the server for a copy of the
 * files ([STORAGE_FULL]). While events stand in the way a new try would end the same way.
 */
enum class ProjectTransferObstacle { EVENTS_NOT_SAVED, CALENDAR_SIGN_IN, STORAGE_FULL }

/** An event that stands in the way; [date] is its local day and [account] the address of its calendar's account. */
data class BlockingEvent(val id: String, val name: String?, val date: String?, val account: String?)

/** Which way a project is being moved: to its shared form ([SHARE]) or back to its owner ([RETURN]). */
enum class ProjectTransferDirection { SHARE, RETURN }

/** How far the files of a project being moved are copied; both are `0` when it has none. */
data class ProjectTransferProgress(val bytesDone: Long, val bytesTotal: Long)

/** A person to invite to a project, as an [SpaceRole.EDITOR] or a [SpaceRole.VIEWER]. */
data class ProjectInvitee(val email: String, val role: SpaceRole)

/**
 * What sharing a project does with its content: what the others will see ([shared]), the people and companies that
 * are copied to them ([copied]), what stays the owner's ([staysYours]) and what is not shared ([notShared]).
 * [connectedCalendarEvents] are the events among [ProjectSharedParts.events] that stay in a calendar of the owner's
 * connected account.
 */
data class ProjectSharingContents(
    val shared: ProjectSharedParts,
    val copied: ProjectCopiedParts,
    val staysYours: ProjectKeptParts,
    val notShared: ProjectUnsharedParts,
    val connectedCalendarEvents: Int,
)

/**
 * What the others will see; [fileBytes] is the size of the [files]. [mailThreads] are the conversations that go along,
 * whole and with their later messages; [lockedEvents] are those of the [events] whose title, time, place, repetition,
 * guests and deletion only the calendar they come from can change.
 */
data class ProjectSharedParts(
    val subprojects: Int,
    val tasks: Int,
    val pages: Int,
    val files: Int,
    val fileBytes: Long,
    val events: Int,
    val recordings: Int,
    val transcripts: Int,
    val databases: Int,
    val heartbeats: Int,
    val mailThreads: Int,
    val lockedEvents: Int,
    val hasAgentInstructions: Boolean,
)

/** The people, companies and health records linked to the project, which are copied; the first two with their contacts. */
data class ProjectCopiedParts(val people: Int, val companies: Int, val healthRecords: Int)

/** What stays the owner's: the links to their own things, and what the move leaves behind. */
data class ProjectKeptParts(
    val links: List<ProjectKeptLinks>,
    val trashedItems: Int,
    val hasOlderPageVersions: Boolean,
    val agentRuns: Int,
    val mcpTools: Int,
)

/**
 * [count] links of the owner from one of their databases: [databaseKey] for a system database, else [databaseName] for
 * one they made.
 */
data class ProjectKeptLinks(val databaseKey: String?, val databaseName: String?, val count: Int)

/** What is not shared at all; [sharedSubprojects] were shared on their own before and keep their own people. */
data class ProjectUnsharedParts(val sharedSubprojects: List<ProjectSharedApart>)

/** A subproject that is shared on its own. */
data class ProjectSharedApart(val projectId: String, val name: String)
