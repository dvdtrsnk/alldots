package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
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
import cz.alldots.app.domain.SpacesRepository
import cz.alldots.app.domain.map
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * The spaces of the person, `GET /api/spaces` and the routes below it, and their invitations, `GET
 * /api/space-invitations` and its answers. The three reads are kept on the device ([OfflineRoutes]); [currentMembers]
 * reads the members past what is kept, and leaves that as it is. No write is queued, so without a connection a write
 * fails as unavailable. A refused [accept] or [decline] makes the kept answers stale, so the next read of the
 * invitations asks the server. A successful [accept] and [leave] read the list of spaces again before they return, whose
 * failure changes neither result.
 */
class HttpSpacesRepository(private val api: AuthenticatedApi) : SpacesRepository {

    override suspend fun spaces(): RepositoryResult<List<Space>> =
        api.send(HttpMethod.Get, "/api/spaces").decode<SpacesDto>().then { dto -> dto.spaces.mapAll { it.toSpace() } }

    override suspend fun create(name: String): RepositoryResult<SpaceOutcome<Space>> =
        api.send(HttpMethod.Post, "/api/spaces", body = buildJsonObject { put("name", name) }.toString())
            .spaceOutcome { decode<SpaceAnswerDto>().then { it.space.readSpace() } }

    override suspend fun update(spaceId: String, change: SpaceProfileChange): RepositoryResult<SpaceOutcome<Space>> {
        val body = buildJsonObject {
            change.name?.let { put("name", it) }
            change.timezone?.let { put("timezone", it) }
            change.locale?.let { put("locale", it) }
        }
        return api.send(HttpMethod.Patch, "/api/spaces/$spaceId", body = body.toString())
            .spaceOutcome { decode<SpaceAnswerDto>().then { it.space.readSpace() } }
    }

    override suspend fun delete(spaceId: String, name: String): RepositoryResult<SpaceOutcome<Unit>> =
        api.send(HttpMethod.Delete, "/api/spaces/$spaceId", body = buildJsonObject { put("name", name) }.toString())
            .spaceOutcome { ignoreBody() }

    override suspend fun members(spaceId: String): RepositoryResult<SpaceOutcome<List<SpaceMember>>> =
        membersIn(api.send(HttpMethod.Get, membersPath(spaceId)))

    override suspend fun currentMembers(spaceId: String): RepositoryResult<SpaceOutcome<List<SpaceMember>>> =
        membersIn(api.readFromServer(membersPath(spaceId)).also { api.offline?.observed(it) })

    private fun membersPath(spaceId: String) = "/api/spaces/$spaceId/members"

    private suspend fun membersIn(answer: ApiResponse): RepositoryResult<SpaceOutcome<List<SpaceMember>>> =
        answer.spaceOutcome {
            decode<SpaceMembersDto>().then { dto -> dto.members.mapAll { it.toMember() } }
        }

    override suspend fun invitations(spaceId: String): RepositoryResult<SpaceOutcome<List<SpaceInvitation>>> =
        api.send(HttpMethod.Get, "/api/spaces/$spaceId/invitations").spaceOutcome {
            decode<SpaceInvitationsDto>().then { dto -> dto.invitations.mapAll { it.toInvitation() } }
        }

    override suspend fun invite(spaceId: String, email: String, role: SpaceRole): RepositoryResult<SpaceOutcome<Unit>> {
        val body = buildJsonObject {
            put("email", email)
            put("role", role.wireName())
        }
        return api.send(HttpMethod.Post, "/api/spaces/$spaceId/invitations", body = body.toString())
            .spaceOutcome { ignoreBody() }
    }

    override suspend fun revoke(spaceId: String, invitationId: String): RepositoryResult<SpaceOutcome<Unit>> =
        api.send(HttpMethod.Post, "/api/spaces/$spaceId/invitations/$invitationId/revoke").spaceOutcome { ignoreBody() }

    override suspend fun changeRole(
        spaceId: String,
        userId: String,
        role: SpaceRole,
    ): RepositoryResult<SpaceOutcome<Unit>> =
        api.send(
            HttpMethod.Patch,
            "/api/spaces/$spaceId/members/$userId",
            body = buildJsonObject { put("role", role.wireName()) }.toString(),
        ).spaceOutcome { ignoreBody() }

    override suspend fun remove(spaceId: String, userId: String): RepositoryResult<SpaceOutcome<Unit>> =
        api.send(HttpMethod.Post, "/api/spaces/$spaceId/members/$userId/remove").spaceOutcome { ignoreBody() }

    override suspend fun transferOwnership(spaceId: String, userId: String): RepositoryResult<SpaceOutcome<Unit>> =
        api.send(
            HttpMethod.Post,
            "/api/spaces/$spaceId/ownership",
            body = buildJsonObject { put("userId", userId) }.toString(),
        ).spaceOutcome { ignoreBody() }

    override suspend fun feedLink(spaceId: String): RepositoryResult<SpaceOutcome<SpaceFeedLink>> =
        api.send(HttpMethod.Get, calendarPath(spaceId, "feed-link")).spaceOutcome {
            decode<SpaceFeedLinkDto>().then { RepositoryResult.Content(SpaceFeedLink(it.active, it.createdAt)) }
        }

    override suspend fun replaceFeedLink(spaceId: String): RepositoryResult<SpaceOutcome<SpaceFeedLinkCreated>> {
        val serverUrl = api.session()?.serverUrl ?: return RepositoryResult.Failure(FailureKind.UNAUTHORIZED)
        return api.send(HttpMethod.Post, calendarPath(spaceId, "feed-link")).spaceOutcome {
            decode<SpaceFeedLinkCreatedDto>().then {
                RepositoryResult.Content(SpaceFeedLinkCreated(serverUrl.trimEnd('/') + it.path, it.createdAt))
            }
        }
    }

    override suspend fun revokeFeedLink(spaceId: String): RepositoryResult<SpaceOutcome<Unit>> =
        api.send(HttpMethod.Delete, calendarPath(spaceId, "feed-link")).spaceOutcome { ignoreBody() }

    override suspend fun writeThrough(spaceId: String): RepositoryResult<SpaceOutcome<CalendarWriteThrough>> =
        api.send(HttpMethod.Get, calendarPath(spaceId, "write-through")).spaceOutcome {
            decode<WriteThroughDto>().map { it.toSwitch() }
        }

    override suspend fun setWriteThrough(
        spaceId: String,
        on: Boolean,
    ): RepositoryResult<SpaceOutcome<CalendarWriteThrough>> =
        api.send(
            HttpMethod.Put,
            calendarPath(spaceId, "write-through"),
            body = buildJsonObject { put("writeThrough", on) }.toString(),
        ).spaceOutcome { decode<WriteThroughDto>().map { it.toSwitch() } }

    override suspend fun leave(spaceId: String): RepositoryResult<SpaceOutcome<Unit>> {
        val left = api.send(HttpMethod.Post, "/api/spaces/$spaceId/leave").spaceOutcome { ignoreBody() }
        // Nothing else reads the list after a leave; what the device keeps of the space goes before this returns.
        if (left.isDone()) api.spaces.refresh(unlisted = spaceId)
        return left
    }

    override suspend fun offers(): RepositoryResult<List<SpaceInvitationOffer>> =
        api.send(HttpMethod.Get, "/api/space-invitations").decode<SpaceInvitationOffersDto>()
            .then { dto -> dto.invitations.mapAll { it.toOffer() } }

    override suspend fun accept(invitationId: String): RepositoryResult<SpaceOutcome<AcceptedInvitation?>> {
        val accepted = api.send(HttpMethod.Post, "/api/space-invitations/$invitationId/accept")
            // The server accepted whatever its body says, so one the app cannot read only names no project.
            .spaceOutcome {
                ignoreBody().map { (decode<SpaceAcceptanceDto>() as? RepositoryResult.Content)?.value?.toAccepted() }
            }
        if (accepted.isDone()) api.spaces.refresh()
        forgetIfRefused(accepted)
        return accepted
    }

    override suspend fun decline(invitationId: String): RepositoryResult<SpaceOutcome<Unit>> =
        api.send(HttpMethod.Post, "/api/space-invitations/$invitationId/decline")
            .spaceOutcome { ignoreBody() }
            .also { forgetIfRefused(it) }

    /** The invitation the server refused to answer may be gone, so what is kept of it is not to be shown again. */
    private suspend fun forgetIfRefused(answered: RepositoryResult<SpaceOutcome<*>>) {
        if (answered is RepositoryResult.Content && answered.value is SpaceOutcome.Refused) api.offline?.wrote()
    }
}

/** A route of the member's calendar in a space, which a space serves in its own form like any route of its calendar. */
private fun calendarPath(spaceId: String, route: String) = "/api/spaces/$spaceId/api/calendar/$route"

/** [this] mapped by [transform], which answers `null` for a row the app cannot read: then the whole list is unreadable. */
internal fun <T, R : Any> List<T>.mapAll(transform: (T) -> R?): RepositoryResult<List<R>> {
    val mapped = map(transform)
    return if (mapped.any { it == null }) {
        RepositoryResult.Failure(FailureKind.INVALID_DATA)
    } else {
        RepositoryResult.Content(mapped.filterNotNull())
    }
}

private fun RepositoryResult<SpaceOutcome<*>>.isDone(): Boolean =
    this is RepositoryResult.Content && value is SpaceOutcome.Done

private fun SpaceDto.readSpace(): RepositoryResult<Space> =
    toSpace()?.let { RepositoryResult.Content(it) } ?: RepositoryResult.Failure(FailureKind.INVALID_DATA)

internal fun SpaceRole.wireName(): String = when (this) {
    SpaceRole.OWNER -> "owner"
    SpaceRole.EDITOR -> "editor"
    SpaceRole.VIEWER -> "viewer"
}

internal fun String.toRole(): SpaceRole? = when (this) {
    "owner" -> SpaceRole.OWNER
    "editor" -> SpaceRole.EDITOR
    "viewer" -> SpaceRole.VIEWER
    else -> null
}

private fun String.toMemberState(): SpaceMemberState? = when (this) {
    "active" -> SpaceMemberState.ACTIVE
    "left" -> SpaceMemberState.LEFT
    "removed" -> SpaceMemberState.REMOVED
    else -> null
}

private fun SpaceDto.toSpace(): Space? =
    role.toRole()?.let { Space(id, it, timezone, name, locale, project?.toProject()) }

private fun SpaceMemberDto.toMember(): SpaceMember? {
    val memberRole = role.toRole()
    val memberState = state.toMemberState()
    return if (memberRole == null || memberState == null) {
        null
    } else {
        SpaceMember(userId, displayName.orEmpty(), email.orEmpty(), memberRole, memberState)
    }
}

private fun SpaceInvitationDto.toInvitation(): SpaceInvitation? =
    role.toRole()?.let { SpaceInvitation(id, email, it, createdAt, expiresAt) }
