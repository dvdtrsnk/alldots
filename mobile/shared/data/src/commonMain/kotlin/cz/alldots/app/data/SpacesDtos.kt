package cz.alldots.app.data

import cz.alldots.app.domain.AcceptedInvitation
import cz.alldots.app.domain.CalendarWriteThrough
import cz.alldots.app.domain.SpaceInvitationOffer
import cz.alldots.app.domain.SpaceProject
import kotlinx.serialization.Serializable

/** `GET /api/spaces`. */
@Serializable
internal data class SpacesDto(val spaces: List<SpaceDto>)

@Serializable
internal data class SpaceDto(
    val id: String,
    val role: String,
    val timezone: String,
    val locale: String,
    val project: SpaceProjectDto,
)

/** The project a space holds, as a space, an invitation and an acceptance name it. */
@Serializable
internal data class SpaceProjectDto(val id: String, val name: String)

/** `GET /api/spaces/:spaceId/members`. */
@Serializable
internal data class SpaceMembersDto(val members: List<SpaceMemberDto>)

@Serializable
internal data class SpaceMemberDto(
    val userId: String,
    val displayName: String? = null,
    val email: String?,
    val role: String,
    val state: String,
)

/** `GET /api/spaces/:spaceId/invitations`. */
@Serializable
internal data class SpaceInvitationsDto(val invitations: List<SpaceInvitationDto>)

@Serializable
internal data class SpaceInvitationDto(
    val id: String,
    val email: String,
    val role: String,
    val createdAt: String,
    val expiresAt: String,
)

/** `GET /api/space-invitations`. */
@Serializable
internal data class SpaceInvitationOffersDto(val invitations: List<SpaceInvitationOfferDto>)

@Serializable
internal data class SpaceInvitationOfferDto(
    val id: String,
    val project: SpaceProjectDto,
    val inviterName: String,
    val role: String,
    val createdAt: String,
    val expiresAt: String,
)

/** `POST /api/space-invitations/:id/accept`. */
@Serializable
internal data class SpaceAcceptanceDto(val spaceId: String, val project: SpaceProjectDto)

/** `GET /api/spaces/:spaceId/api/calendar/feed-link`. */
@Serializable
internal data class SpaceFeedLinkDto(val active: Boolean, val createdAt: String? = null)

/** `GET` and `PUT /api/spaces/:spaceId/api/calendar/write-through`. */
@Serializable
internal data class WriteThroughDto(val writeThrough: Boolean, val connectedEvents: Int)

/** `POST /api/spaces/:spaceId/api/calendar/feed-link`: the path of the link, shown once. */
@Serializable
internal data class SpaceFeedLinkCreatedDto(val path: String, val createdAt: String)

internal fun WriteThroughDto.toSwitch() = CalendarWriteThrough(writeThrough, connectedEvents)

internal fun SpaceProjectDto.toProject() = SpaceProject(id, name)

internal fun SpaceAcceptanceDto.toAccepted() = AcceptedInvitation(spaceId, project.toProject())

internal fun SpaceInvitationOfferDto.toOffer(): SpaceInvitationOffer? = role.toRole()?.let {
    SpaceInvitationOffer(id, inviterName, it, createdAt, expiresAt, project.toProject())
}
