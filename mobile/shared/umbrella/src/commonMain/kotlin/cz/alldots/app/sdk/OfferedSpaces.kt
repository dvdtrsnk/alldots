package cz.alldots.app.sdk

import cz.alldots.app.data.AuthenticatedApi
import cz.alldots.app.data.HttpSpacesRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpacesRepository

/**
 * The spaces repository the screens of the personal tenant take the person's spaces from: what they search, merge into
 * a calendar or a list, and offer as a destination. An app without screens of the shared spaces passes
 * [offersSpaces] off and gets a list without any, because an item of a space it cannot open in its tenant must not
 * be offered at all.
 */
internal fun AuthenticatedApi.offeredSpaces(offersSpaces: Boolean): SpacesRepository {
    val repository = HttpSpacesRepository(this)
    return if (offersSpaces) repository else NoSpacesListed(repository)
}

private class NoSpacesListed(repository: SpacesRepository) : SpacesRepository by repository {
    override suspend fun spaces(): RepositoryResult<List<Space>> = RepositoryResult.Content(emptyList())
}
