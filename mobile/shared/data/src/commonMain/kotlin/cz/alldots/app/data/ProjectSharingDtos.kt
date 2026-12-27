package cz.alldots.app.data

import cz.alldots.app.core.BlockingEvent
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectCopiedParts
import cz.alldots.app.core.ProjectKeptLinks
import cz.alldots.app.core.ProjectKeptParts
import cz.alldots.app.core.ProjectSharedApart
import cz.alldots.app.core.ProjectSharedParts
import cz.alldots.app.core.ProjectSharingContents
import cz.alldots.app.core.ProjectTransferObstacle
import cz.alldots.app.core.ProjectUnsharedParts
import cz.alldots.app.domain.RepositoryResult
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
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
internal data class ProjectTransferFailureDto(
    val direction: String,
    val errorCode: String,
    // A server that does not say why yet leaves both out.
    val reason: String? = null,
    val events: List<BlockingEventDto> = emptyList(),
)

@Serializable
internal data class BlockingEventDto(val id: String, val name: String?, val date: String?, val account: String?) {
    fun toEvent() = BlockingEvent(id, name, date, account)
}

/** `GET /api/projects/:id/sharing/preview`. */
@Serializable
internal data class ProjectSharingPreviewAnswerDto(val preview: ProjectSharingPreviewDto)

@Serializable
internal data class ProjectSharingPreviewDto(
    val projectId: String,
    val blocked: String?,
    val contents: ProjectSharingContentsDto?,
    val blockedEvents: List<BlockingEventDto> = emptyList(),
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
    val mailThreads: Int,
    val lockedEvents: Int,
    val hasAgentInstructions: Boolean,
)

@Serializable
internal data class ProjectCopiedPartsDto(val people: Int, val companies: Int, val healthRecords: Int)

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
internal data class ProjectUnsharedPartsDto(val sharedSubprojects: List<ProjectSharedApartDto>)

@Serializable
internal data class ProjectSharedApartDto(val projectId: String, val name: String)

internal fun ProjectSharingContentsDto.toContents(): ProjectSharingContents = ProjectSharingContents(
    shared = shared.toParts(),
    copied = ProjectCopiedParts(copied.people, copied.companies, copied.healthRecords),
    staysYours = ProjectKeptParts(
        links = staysYours.links.map { ProjectKeptLinks(it.databaseKey, it.databaseName, it.count) },
        trashedItems = staysYours.trashedItems,
        hasOlderPageVersions = staysYours.hasOlderPageVersions,
        agentRuns = staysYours.agentRuns,
        mcpTools = staysYours.mcpTools,
    ),
    notShared = ProjectUnsharedParts(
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
    mailThreads = mailThreads,
    lockedEvents = lockedEvents,
    hasAgentInstructions = hasAgentInstructions,
)

/** The obstacle a `reason` of the server names; `null` for none and for one the app does not know. */
internal fun String.toObstacle(): ProjectTransferObstacle? = when (this) {
    "eventsNotSaved" -> ProjectTransferObstacle.EVENTS_NOT_SAVED
    "calendarSignIn" -> ProjectTransferObstacle.CALENDAR_SIGN_IN
    "storageFull" -> ProjectTransferObstacle.STORAGE_FULL
    else -> null
}

/** The details of a refusal for events: `409 project_not_shareable` and `409 item_not_shareable`. */
@Serializable
private data class BlockingDetailsDto(val reason: String?, val events: List<BlockingEventDto>)

internal data class Blocking(val obstacle: ProjectTransferObstacle, val events: List<BlockingEvent>)

/** The events a refusal names and why they are in the way; `null` for a refusal that is not about events. */
internal fun ApiResponse.Failure.blocking(): Blocking? {
    val read = details()?.let {
        try {
            SharingJson.decodeFromJsonElement(BlockingDetailsDto.serializer(), it)
        } catch (_: SerializationException) {
            null
        }
    }
    val obstacle = read?.reason?.toObstacle()?.takeIf { it != ProjectTransferObstacle.STORAGE_FULL }
    return obstacle?.let { Blocking(it, read.events.map { event -> event.toEvent() }) }
}
