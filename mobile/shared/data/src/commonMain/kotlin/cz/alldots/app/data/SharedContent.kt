package cz.alldots.app.data

import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.ItemMoveRepository
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.NoSharedProjects
import cz.alldots.app.domain.PersonalLinksRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.SharedProjectsRepository
import cz.alldots.app.domain.SpacesRepository
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.spaceId

/**
 * What a window needs to show the projects of several tenants and to move an item between them. [personal] is the api
 * of the person's own tenant and [inSpace] gives the api of a space, asked at the moment of each request. Nothing is
 * asked before a screen reads.
 */
class SharedContent(
    internal val personal: AuthenticatedApi,
    private val spaces: SpacesRepository,
    offersSpaces: Boolean,
    inSpace: (String) -> AuthenticatedApi,
) {
    internal val api: (Tenant) -> AuthenticatedApi = { tenant -> tenant.spaceId?.let(inSpace) ?: personal }

    val sharedProjects: SharedProjectsRepository =
        if (offersSpaces) HttpSharedProjectsRepository(personal, spaces) else NoSharedProjects

    val tenants: ItemTenants = ItemTenants()

    internal val reads: TenantReads = TenantReads(api)

    internal val copies: SharedCopies = SharedCopies(personal)

    /** The reads of the person's own tenant, for what another tenant's screen needs of it. */
    internal val personalReads: CollectionReads = HttpCollectionReads(personal)

    private val writes = mutableMapOf<Tenant, CollectionWrites>()

    /** The writes of [tenant] over its own api and schema. */
    fun writesOf(tenant: Tenant): CollectionWrites = writes.getOrPut(tenant) {
        val own = api(tenant)
        HttpCollectionWrites(own, HttpCollectionReads(own))
    }

    /**
     * The shared projects of the person, none when they cannot be listed. Where the last list of the spaces read holds
     * none, nothing is asked.
     */
    internal suspend fun projects(): List<SharedProject> =
        (listed() as? RepositoryResult.Content)?.value.orEmpty()

    /** [projects] as a write needs them: a list that fails is not one without shared projects. */
    internal suspend fun listed(): RepositoryResult<List<SharedProject>> {
        if (personal.spaces.active?.isEmpty() == true) return RepositoryResult.Content(emptyList())
        return sharedProjects.sharedProjects()
    }

    val catalog: CatalogRepository = MergedCatalogRepository(
        HttpCatalogRepository(ItemsApi(personal)),
        sharedProjects,
        reads,
        tenants,
        personalReads,
    )

    val moves: ItemMoveRepository = HttpItemMoveRepository(api, tenants)

    val personalLinks: PersonalLinksRepository = HttpPersonalLinksRepository(personal)
}
