package cz.alldots.app.domain

import cz.alldots.app.core.SpaceRefusal
import cz.alldots.app.core.SpaceRole

/** The project a shared space holds. */
data class SpaceProject(val id: String, val name: String)

/**
 * A shared space the person is an active member of, with their [role] in it; [locale] is `cs` or `en`. [project] is
 * the project the space holds, `null` for a space made by hand.
 */
data class Space(
    val id: String,
    val role: SpaceRole,
    val timezone: String,
    val name: String,
    val locale: String,
    val project: SpaceProject? = null,
)

/** Whether a member belongs to the space now, left it, or was removed from it. */
enum class SpaceMemberState { ACTIVE, LEFT, REMOVED }

/** A member of a space; [displayName] is empty when the person has none. */
data class SpaceMember(
    val userId: String,
    val displayName: String,
    val email: String,
    val role: SpaceRole,
    val state: SpaceMemberState,
)

/** An invitation of a space that no one answered yet, as its owner sees it. */
data class SpaceInvitation(
    val id: String,
    val email: String,
    val role: SpaceRole,
    val createdAt: String,
    val expiresAt: String,
)

/**
 * An invitation addressed to the person, which they accept or decline. [project] is the project it invites to, `null`
 * for a space made by hand; [spaceName] is empty when the server names neither.
 */
data class SpaceInvitationOffer(
    val id: String,
    val spaceName: String,
    val inviterName: String,
    val role: SpaceRole,
    val createdAt: String,
    val expiresAt: String,
    val project: SpaceProject? = null,
)

/** What an accepted invitation gave the person access to. */
data class AcceptedInvitation(val spaceId: String, val project: SpaceProject)

/**
 * The person's switch of a space, [writeThrough]: whether other members' changes of an event bound to their calendar
 * reach it, and how many events of the space live in their connected calendar ([connectedEvents]).
 */
data class CalendarWriteThrough(val writeThrough: Boolean, val connectedEvents: Int)

/** The fields of a space's profile to change; a `null` field stays as it is. */
data class SpaceProfileChange(
    val name: String? = null,
    val timezone: String? = null,
    val locale: String? = null,
)

/** The calendar feed link of the person in a space: whether it is [active] and, when it is, since when ([createdAt]). */
data class SpaceFeedLink(val active: Boolean, val createdAt: String?)

/** The link a person has just made: its full [url], which the server shows only once, and when it was made. */
data class SpaceFeedLinkCreated(val url: String, val createdAt: String)

/** How a request about a space ended when the server may refuse it: [Done] with its answer, or [Refused]. */
sealed interface SpaceOutcome<out T> {
    data class Done<out T>(val value: T) : SpaceOutcome<T>

    data class Refused(val refusal: SpaceRefusal) : SpaceOutcome<Nothing>
}

/**
 * The spaces of the person, their members and invitations. Every request about one space answers a [SpaceOutcome]:
 * a known refusal is a value of its own, any other failure stays its [cz.alldots.app.core.FailureKind].
 */
@Suppress("TooManyFunctions") // One port holds every route of the spaces API.
interface SpacesRepository {
    /** The spaces the person is an active member of, sorted by name; what the content of a space is read from. */
    suspend fun spaces(): RepositoryResult<List<Space>>

    suspend fun create(name: String): RepositoryResult<SpaceOutcome<Space>>

    /** Owner only. */
    suspend fun update(spaceId: String, change: SpaceProfileChange): RepositoryResult<SpaceOutcome<Space>>

    /** Owner only; the server deletes the space only when [name] is its current name. */
    suspend fun delete(spaceId: String, name: String): RepositoryResult<SpaceOutcome<Unit>>

    /** Every member the space ever had, whatever their [SpaceMember.state], as the device may keep them. */
    suspend fun members(spaceId: String): RepositoryResult<SpaceOutcome<List<SpaceMember>>>

    /** The same members as [members] answers, always asked of the server. */
    suspend fun currentMembers(spaceId: String): RepositoryResult<SpaceOutcome<List<SpaceMember>>>

    /** Owner only. */
    suspend fun invitations(spaceId: String): RepositoryResult<SpaceOutcome<List<SpaceInvitation>>>

    /** Owner only. The server answers the same whether or not [email] has an account. */
    suspend fun invite(spaceId: String, email: String, role: SpaceRole): RepositoryResult<SpaceOutcome<Unit>>

    /** Owner only. */
    suspend fun revoke(spaceId: String, invitationId: String): RepositoryResult<SpaceOutcome<Unit>>

    /** Owner only; [role] is [SpaceRole.EDITOR] or [SpaceRole.VIEWER]. */
    suspend fun changeRole(spaceId: String, userId: String, role: SpaceRole): RepositoryResult<SpaceOutcome<Unit>>

    /** Owner only. */
    suspend fun remove(spaceId: String, userId: String): RepositoryResult<SpaceOutcome<Unit>>

    /** Owner only; the former owner becomes an editor. */
    suspend fun transferOwnership(spaceId: String, userId: String): RepositoryResult<SpaceOutcome<Unit>>

    /** The person's own calendar feed link of the space, whatever their role in it. */
    suspend fun feedLink(spaceId: String): RepositoryResult<SpaceOutcome<SpaceFeedLink>>

    /** Makes the person's calendar feed link of the space, replacing the one they had, which stops working. */
    suspend fun replaceFeedLink(spaceId: String): RepositoryResult<SpaceOutcome<SpaceFeedLinkCreated>>

    /** Ends the person's calendar feed link of the space. */
    suspend fun revokeFeedLink(spaceId: String): RepositoryResult<SpaceOutcome<Unit>>

    /** The person's switch and how many events of the space it is about. */
    suspend fun writeThrough(spaceId: String): RepositoryResult<SpaceOutcome<CalendarWriteThrough>>

    /** Owner or editor only: sets the person's switch of the space and answers it. */
    suspend fun setWriteThrough(spaceId: String, on: Boolean): RepositoryResult<SpaceOutcome<CalendarWriteThrough>>

    suspend fun leave(spaceId: String): RepositoryResult<SpaceOutcome<Unit>>

    suspend fun offers(): RepositoryResult<List<SpaceInvitationOffer>>

    /** Answers the space and the project, or `null` when the server does not name them. */
    suspend fun accept(invitationId: String): RepositoryResult<SpaceOutcome<AcceptedInvitation?>>

    suspend fun decline(invitationId: String): RepositoryResult<SpaceOutcome<Unit>>
}
