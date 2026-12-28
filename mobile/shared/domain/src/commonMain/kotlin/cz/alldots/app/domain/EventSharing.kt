package cz.alldots.app.domain

import cz.alldots.app.core.EventShareRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.SpaceRole

/** The event a space holds after a personal event moved into it: its [eventId] in the space [spaceId]. */
data class SharedEvent(val spaceId: String, val eventId: String)

/** How a request to move an event into a space ended: [Shared], or [Refused] for a reason the person can read. */
sealed interface EventShareOutcome {
    data class Shared(val event: SharedEvent) : EventShareOutcome

    data class Refused(val refusal: EventShareRefusal) : EventShareOutcome
}

/** Moving an event of the person's own calendar into a space. */
interface EventSharingRepository {
    /**
     * Moves the personal event [eventId] (the whole series for an occurrence of one) into the space [spaceId], under
     * the space's project [projectId] when there is one; with [privateDetails] the space keeps neither its description
     * nor its link.
     */
    suspend fun share(
        eventId: String,
        spaceId: String,
        projectId: String?,
        privateDetails: Boolean,
    ): RepositoryResult<EventShareOutcome>
}

/**
 * What the Podrobnosti sheet of a personal event needs to share it: the spaces the person may write to, the projects
 * of one of them ([projectsOf] reads the catalog bound to that space), and the request that moves the event.
 */
class EventSharing(
    private val spaces: SpacesRepository,
    private val events: EventSharingRepository,
    private val projectsOf: (String) -> CatalogRepository,
) {
    /** The spaces the person is an owner or an editor of, without those of a shared project. */
    suspend fun writableSpaces(): RepositoryResult<List<Space>> =
        spaces.spaces().map { all -> all.filter { it.role != SpaceRole.VIEWER && it.project == null } }

    suspend fun projects(spaceId: String): RepositoryResult<List<ProjectRef>> = projectsOf(spaceId).projects()

    suspend fun share(
        eventId: String,
        spaceId: String,
        projectId: String?,
        privateDetails: Boolean,
    ): RepositoryResult<EventShareOutcome> = events.share(eventId, spaceId, projectId, privateDetails)
}
