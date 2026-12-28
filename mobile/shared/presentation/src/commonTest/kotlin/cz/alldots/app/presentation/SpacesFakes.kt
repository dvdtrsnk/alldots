package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRefusal
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.AcceptedInvitation
import cz.alldots.app.domain.CalendarWriteThrough
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpaceFeedLink
import cz.alldots.app.domain.SpaceFeedLinkCreated
import cz.alldots.app.domain.SpaceInvitation
import cz.alldots.app.domain.SpaceInvitationOffer
import cz.alldots.app.domain.SpaceMember
import cz.alldots.app.domain.SpaceMemberState
import cz.alldots.app.domain.SpaceOutcome
import cz.alldots.app.domain.SpaceProfileChange
import cz.alldots.app.domain.SpaceProject
import cz.alldots.app.domain.SpacesRepository
import kotlinx.coroutines.CancellationException

val FAMILY = Space("s1", SpaceRole.OWNER, "Europe/Prague", "Rodina", "cs")
val TEAM = Space("s2", SpaceRole.VIEWER, "UTC", "Tým", "en")

fun member(id: String, name: String, role: SpaceRole, state: SpaceMemberState = SpaceMemberState.ACTIVE) =
    SpaceMember(id, name, "$id@example.com", role, state)

fun offer(id: String, space: String = "Klub", project: SpaceProject? = null) =
    SpaceInvitationOffer(id, space, "Jana", SpaceRole.EDITOR, "c", "e", project)

/**
 * A server that keeps the spaces in memory and does what the real one does with each write. [refusal] and [failure]
 * make the next writes fail; [spacesStep] replaces the answer of the list of spaces. [keptMembers], when set, are what
 * the device answers [members] with instead of the server's.
 */
class FakeSpaces(
    var spaces: List<Space> = listOf(FAMILY, TEAM),
    var offers: List<SpaceInvitationOffer> = emptyList(),
    var members: List<SpaceMember> = listOf(
        member("u1", "Jana", SpaceRole.OWNER),
        member("u2", "", SpaceRole.EDITOR),
        member("u3", "Eva", SpaceRole.VIEWER),
        member("u4", "Karel", SpaceRole.VIEWER, SpaceMemberState.LEFT),
    ),
    var invitations: List<SpaceInvitation> =
        listOf(SpaceInvitation("i1", "a@example.com", SpaceRole.EDITOR, "c", "e")),
) : SpacesRepository {
    var feedLink = SpaceFeedLink(active = false, createdAt = null)
    var feedLinkRead: RepositoryResult<SpaceOutcome<SpaceFeedLink>>? = null
    var writeThrough = false
    var connectedEvents = 0
    var offersFailure: FailureKind? = null
    var acceptGate: (suspend () -> Unit)? = null
    var offersStep: (suspend () -> RepositoryResult<List<SpaceInvitationOffer>>)? = null
    var offerReads = 0
        private set
    var keptMembers: List<SpaceMember>? = null
    var refusal: SpaceRefusal? = null
    var failure: FailureKind? = null
    var spacesStep: (suspend () -> RepositoryResult<List<Space>>)? = null
    val writes = mutableListOf<String>()
    private var feedLinkMade = 0
    var spaceReadCancellations = 0
        private set

    private fun <T> write(call: String, apply: () -> T): RepositoryResult<SpaceOutcome<T>> {
        writes += call
        val failed = failure
        val refused = refusal
        return when {
            failed != null -> RepositoryResult.Failure(failed)
            refused != null -> RepositoryResult.Content(SpaceOutcome.Refused(refused))
            else -> RepositoryResult.Content(SpaceOutcome.Done(apply()))
        }
    }

    override suspend fun spaces(): RepositoryResult<List<Space>> {
        val step = spacesStep ?: return RepositoryResult.Content(spaces.sortedBy { it.name })
        return try {
            step()
        } catch (cancelled: CancellationException) {
            spaceReadCancellations += 1
            throw cancelled
        }
    }

    override suspend fun create(name: String) = write("create $name") {
        Space("new-${spaces.size}", SpaceRole.OWNER, "UTC", name, "en").also { spaces = spaces + it }
    }

    override suspend fun update(spaceId: String, change: SpaceProfileChange) = write("update $spaceId $change") {
        val changed = spaces.first { it.id == spaceId }.let {
            it.copy(
                name = change.name ?: it.name,
                timezone = change.timezone ?: it.timezone,
                locale = change.locale ?: it.locale,
            )
        }
        spaces = spaces.map { if (it.id == spaceId) changed else it }
        changed
    }

    override suspend fun delete(spaceId: String, name: String) = write("delete $spaceId $name") {
        spaces = spaces.filterNot { it.id == spaceId }
    }

    override suspend fun members(spaceId: String): RepositoryResult<SpaceOutcome<List<SpaceMember>>> =
        keptMembers?.let { RepositoryResult.Content(SpaceOutcome.Done(it)) } ?: currentMembers(spaceId)

    override suspend fun currentMembers(spaceId: String): RepositoryResult<SpaceOutcome<List<SpaceMember>>> {
        if (spaces.none { it.id == spaceId }) {
            return RepositoryResult.Content(SpaceOutcome.Refused(SpaceRefusal.NOT_FOUND))
        }
        return RepositoryResult.Content(SpaceOutcome.Done(members))
    }

    override suspend fun invitations(spaceId: String): RepositoryResult<SpaceOutcome<List<SpaceInvitation>>> =
        RepositoryResult.Content(SpaceOutcome.Done(invitations))

    override suspend fun invite(spaceId: String, email: String, role: SpaceRole) =
        write("invite $spaceId $email ${role.name}") {
            invitations = invitations + SpaceInvitation("i-$email", email, role, "c", "e")
        }

    override suspend fun revoke(spaceId: String, invitationId: String) = write("revoke $spaceId $invitationId") {
        invitations = invitations.filterNot { it.id == invitationId }
    }

    override suspend fun changeRole(spaceId: String, userId: String, role: SpaceRole) =
        write("role $spaceId $userId ${role.name}") {
            members = members.map { if (it.userId == userId) it.copy(role = role) else it }
        }

    override suspend fun remove(spaceId: String, userId: String) = write("remove $spaceId $userId") {
        members = members.map { if (it.userId == userId) it.copy(state = SpaceMemberState.REMOVED) else it }
    }

    override suspend fun transferOwnership(spaceId: String, userId: String) = write("transfer $spaceId $userId") {
        members = members.map {
            when {
                it.userId == userId -> it.copy(role = SpaceRole.OWNER)
                it.role == SpaceRole.OWNER -> it.copy(role = SpaceRole.EDITOR)
                else -> it
            }
        }
        spaces = spaces.map { if (it.id == spaceId) it.copy(role = SpaceRole.EDITOR) else it }
    }

    override suspend fun feedLink(spaceId: String): RepositoryResult<SpaceOutcome<SpaceFeedLink>> =
        feedLinkRead ?: RepositoryResult.Content(SpaceOutcome.Done(feedLink))

    override suspend fun replaceFeedLink(spaceId: String) = write("feedLink $spaceId") {
        feedLinkMade += 1
        feedLink = SpaceFeedLink(active = true, createdAt = "2026-12-20T10:00:0$feedLinkMade.000Z")
        SpaceFeedLinkCreated("https://s.example/api/calendar/feeds/token$feedLinkMade", feedLink.createdAt.orEmpty())
    }

    override suspend fun revokeFeedLink(spaceId: String) = write("revokeFeedLink $spaceId") {
        feedLink = SpaceFeedLink(active = false, createdAt = null)
    }

    override suspend fun writeThrough(spaceId: String): RepositoryResult<SpaceOutcome<CalendarWriteThrough>> =
        RepositoryResult.Content(SpaceOutcome.Done(CalendarWriteThrough(writeThrough, connectedEvents)))

    override suspend fun setWriteThrough(spaceId: String, on: Boolean) = write("writeThrough $spaceId $on") {
        writeThrough = on
        CalendarWriteThrough(on, connectedEvents)
    }

    override suspend fun leave(spaceId: String) = write("leave $spaceId") {
        spaces = spaces.filterNot { it.id == spaceId }
    }

    override suspend fun offers(): RepositoryResult<List<SpaceInvitationOffer>> {
        offerReads += 1
        offersStep?.let { return it() }
        return offersFailure?.let { RepositoryResult.Failure(it) } ?: RepositoryResult.Content(offers)
    }

    override suspend fun accept(invitationId: String): RepositoryResult<SpaceOutcome<AcceptedInvitation?>> {
        acceptGate?.invoke()
        return answer("accept $invitationId", invitationId) { found ->
            spaces = spaces + Space("from-$invitationId", found.role, "UTC", found.spaceName, "cs", found.project)
            found.project?.let { AcceptedInvitation("from-$invitationId", it) }
        }
    }

    override suspend fun decline(invitationId: String): RepositoryResult<SpaceOutcome<Unit>> =
        answer("decline $invitationId", invitationId) {}

    /** An invitation the server no longer holds is refused as unknown; an answered one is gone. */
    private fun <T> answer(
        call: String,
        invitationId: String,
        apply: (SpaceInvitationOffer) -> T,
    ): RepositoryResult<SpaceOutcome<T>> {
        val found = offers.firstOrNull { it.id == invitationId }
        if (found == null) {
            writes += call
            return RepositoryResult.Content(SpaceOutcome.Refused(SpaceRefusal.NOT_FOUND))
        }
        return write(call) {
            val result = apply(found)
            offers = offers.filterNot { it.id == invitationId }
            result
        }
    }
}
