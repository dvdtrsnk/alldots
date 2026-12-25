package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectCopiedParts
import cz.alldots.app.core.ProjectKeptLinks
import cz.alldots.app.core.ProjectKeptParts
import cz.alldots.app.core.ProjectSharedApart
import cz.alldots.app.core.ProjectSharedParts
import cz.alldots.app.core.ProjectSharingContents
import cz.alldots.app.core.ProjectUnsharedParts
import cz.alldots.app.domain.RepositoryResult
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.serializer

/**
 * Reads the sharing answers: unlike [ApiJson] it asks for every field, so a `null` that is left out is as unreadable
 * as any other missing field.
 */
private val SharingJson = Json { ignoreUnknownKeys = true }

/** Decodes a success body as [T] with every field required; an unreadable body is [FailureKind.INVALID_DATA]. */
internal inline fun <reified T> ApiResponse.decodeEveryField(): RepositoryResult<T> = when (this) {
    is ApiResponse.Failure -> RepositoryResult.Failure(kind)
    is ApiResponse.Success -> sharingBody(body, serializer<T>())
}

internal fun <T> sharingBody(body: String, serializer: KSerializer<T>): RepositoryResult<T> = try {
    RepositoryResult.Content(SharingJson.decodeFromString(serializer, body))
} catch (_: SerializationException) {
    RepositoryResult.Failure(FailureKind.INVALID_DATA)
} catch (_: IllegalArgumentException) {
    RepositoryResult.Failure(FailureKind.INVALID_DATA)
}

/** `GET /api/projects/:id/sharing` and the answers of a start and an end. */
@Serializable
internal data class ProjectSharingAnswerDto(val sharing: ProjectSharingDto)

@Serializable
internal data class ProjectSharingDto(
    val projectId: String,
    val rootProjectId: String,
    val rootProjectName: String,
    val state: String,
    val role: String,
    val spaceId: String?,
    val progress: ProjectTransferProgressDto?,
    val failure: ProjectTransferFailureDto?,
)

@Serializable
internal data class ProjectTransferProgressDto(val bytesDone: Long, val bytesTotal: Long)

@Serializable
internal data class ProjectTransferFailureDto(val direction: String, val errorCode: String)

/** `GET /api/projects/:id/sharing/preview`. */
@Serializable
internal data class ProjectSharingPreviewAnswerDto(val preview: ProjectSharingPreviewDto)

@Serializable
internal data class ProjectSharingPreviewDto(
    val projectId: String,
    val blocked: String?,
    val contents: ProjectSharingContentsDto?,
)

/** What a move of a project or an item does with its content. */
@Serializable
internal data class ProjectSharingContentsDto(
    val shared: ProjectSharedPartsDto,
    val copied: ProjectCopiedPartsDto,
    val staysYours: ProjectKeptPartsDto,
    val notShared: ProjectUnsharedPartsDto,
    val connectedCalendarEvents: Int,
)

@Serializable
internal data class ProjectSharedPartsDto(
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
    val hasAgentInstructions: Boolean,
)

@Serializable
internal data class ProjectCopiedPartsDto(val people: Int, val companies: Int)

@Serializable
internal data class ProjectKeptPartsDto(
    val links: List<ProjectKeptLinksDto>,
    val trashedItems: Int,
    val hasOlderPageVersions: Boolean,
    val agentRuns: Int,
    val mcpTools: Int,
)

@Serializable
internal data class ProjectKeptLinksDto(val databaseKey: String?, val databaseName: String?, val count: Int)

@Serializable
internal data class ProjectUnsharedPartsDto(
    val organizedByOthers: Int,
    val readOnlyCalendar: Int,
    val guestsInvited: Int,
    val sharedSubprojects: List<ProjectSharedApartDto>,
)

@Serializable
internal data class ProjectSharedApartDto(val projectId: String, val name: String)

internal fun ProjectSharingContentsDto.toContents(): ProjectSharingContents = ProjectSharingContents(
    shared = shared.toParts(),
    copied = ProjectCopiedParts(copied.people, copied.companies),
    staysYours = ProjectKeptParts(
        links = staysYours.links.map { ProjectKeptLinks(it.databaseKey, it.databaseName, it.count) },
        trashedItems = staysYours.trashedItems,
        hasOlderPageVersions = staysYours.hasOlderPageVersions,
        agentRuns = staysYours.agentRuns,
        mcpTools = staysYours.mcpTools,
    ),
    notShared = ProjectUnsharedParts(
        organizedByOthers = notShared.organizedByOthers,
        readOnlyCalendar = notShared.readOnlyCalendar,
        guestsInvited = notShared.guestsInvited,
        sharedSubprojects = notShared.sharedSubprojects.map { ProjectSharedApart(it.projectId, it.name) },
    ),
    connectedCalendarEvents = connectedCalendarEvents,
)

private fun ProjectSharedPartsDto.toParts() = ProjectSharedParts(
    subprojects = subprojects,
    tasks = tasks,
    pages = pages,
    files = files,
    fileBytes = fileBytes,
    events = events,
    recordings = recordings,
    transcripts = transcripts,
    databases = databases,
    heartbeats = heartbeats,
    hasAgentInstructions = hasAgentInstructions,
)
