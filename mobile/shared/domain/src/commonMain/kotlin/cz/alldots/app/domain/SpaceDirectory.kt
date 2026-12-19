package cz.alldots.app.domain

/**
 * Who the members of one space are, from its members list, and which of them is the signed-in person. The list names
 * every member the space ever had, so a former member that is still named by an assignment or an attribution is in it.
 */
class SpaceDirectory(
    private val spaceId: String,
    private val spaces: SpacesRepository,
    private val signedIn: () -> String?,
) {
    /** The user id of the signed-in person, `null` while nobody is signed in. */
    val me: String? get() = signedIn()

    /** Every member the space ever had; `null` when the list could not be read. */
    suspend fun members(): List<SpaceMember>? = when (val read = spaces.members(spaceId)) {
        is RepositoryResult.Content -> (read.value as? SpaceOutcome.Done)?.value
        is RepositoryResult.Failure -> null
    }
}
