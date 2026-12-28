package cz.alldots.app.data

import cz.alldots.app.domain.PlaceChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.SharedProjectPlace
import cz.alldots.app.domain.SharedProjectsRepository
import cz.alldots.app.domain.SpacesRepository
import cz.alldots.app.domain.map
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** `GET /api/shared-projects/places`. */
@Serializable
private data class PlacesDto(val places: List<PlaceDto>)

/** The answer of `PUT /api/shared-projects/:projectId/place`. */
@Serializable
private data class PlaceAnswerDto(val place: PlaceDto)

@Serializable
private data class PlaceDto(
    val projectId: String,
    val spaceId: String,
    val areas: List<String>?,
    val parentProjectId: String?,
) {
    fun toPlace() = SharedProjectPlace(projectId, spaceId, areas, parentProjectId)
}

/** The shared projects of the person: the spaces that hold one, with their places, over the personal [api]. */
internal class HttpSharedProjectsRepository(
    private val api: AuthenticatedApi,
    private val spaces: SpacesRepository,
) : SharedProjectsRepository {
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    override suspend fun sharedProjects(): RepositoryResult<List<SharedProject>> {
        val listed = when (val read = spaces.spaces()) {
            is RepositoryResult.Failure -> return read
            is RepositoryResult.Content -> read.value
        }
        // The places are of shared projects alone, so a person without one asks for none.
        if (listed.none { it.project != null }) return RepositoryResult.Content(emptyList())
        val places = api.send(HttpMethod.Get, "/api/shared-projects/places").decodeEveryField<PlacesDto>()
        val rows = (places as? RepositoryResult.Content)?.value?.places.orEmpty().groupBy { it.spaceId }
        return RepositoryResult.Content(
            listed.mapNotNull { space ->
                space.project?.let { project ->
                    val own = rows[space.id].orEmpty().associate { it.projectId to it.toPlace() }
                    SharedProject(space, project.id, project.name, own)
                }
            },
        )
    }

    override suspend fun setPlace(projectId: String, change: PlaceChange): RepositoryResult<SharedProjectPlace> {
        val body = buildJsonObject {
            when (change) {
                is PlaceChange.Areas -> put("areas", JsonArray(change.keys.map(::JsonPrimitive)))
                is PlaceChange.Parent -> put("parentProjectId", change.projectId)
            }
        }
        val path = "/api/shared-projects/${projectId.encodeURLPathPart()}/place"
        return api.send(HttpMethod.Put, path, body = body.toString())
            .decodeEveryField<PlaceAnswerDto>()
            .map { it.place.toPlace() }
    }
}
