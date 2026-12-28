package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind

/**
 * The person's own place of the project [projectId] of the shared space [spaceId]: the areas it is filed under, which
 * are option keys of their own projects' `tags`, and the project of theirs it stands below. [areas] `null` says
 * nothing about areas, an empty list says it has none.
 */
data class SharedProjectPlace(
    val projectId: String,
    val spaceId: String,
    val areas: List<String>?,
    val parentProjectId: String?,
)

/** A shared project of the person: the project [id] its [space] holds, and the places of it and its subprojects. */
data class SharedProject(
    val space: Space,
    val id: String,
    val name: String,
    val places: Map<String, SharedProjectPlace>,
) {
    /** The project of the person the shared one stands below, or `null` for a top-level one. */
    val parentId: String? get() = places[id]?.parentProjectId

    /**
     * The areas of the project [projectId] of this shared project: those of its own place, else those of the nearest
     * project above it, as [parentOf] names them inside the space, that has one, else none.
     */
    fun areasOf(projectId: String, parentOf: (String) -> String?): List<String> {
        val seen = mutableSetOf<String>()
        var current: String? = projectId
        while (current != null && seen.add(current)) {
            places[current]?.areas?.let { return it }
            current = parentOf(current)
        }
        return emptyList()
    }
}

/** One change of the place of a shared project; what it does not name stays as it is. */
sealed interface PlaceChange {
    data class Areas(val keys: List<String>) : PlaceChange

    data class Parent(val projectId: String?) : PlaceChange
}

/** The shared projects of the person and their places. */
interface SharedProjectsRepository {
    /** In the order of the spaces; when the places cannot be read, every project comes without one. */
    suspend fun sharedProjects(): RepositoryResult<List<SharedProject>>

    suspend fun setPlace(projectId: String, change: PlaceChange): RepositoryResult<SharedProjectPlace>
}

/** For an app that offers no spaces: there is no shared project, and no place to set. */
object NoSharedProjects : SharedProjectsRepository {
    override suspend fun sharedProjects(): RepositoryResult<List<SharedProject>> =
        RepositoryResult.Content(emptyList())

    override suspend fun setPlace(projectId: String, change: PlaceChange): RepositoryResult<SharedProjectPlace> =
        RepositoryResult.Failure(FailureKind.REJECTED)
}
