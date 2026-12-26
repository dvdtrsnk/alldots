package cz.alldots.app.data

import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.ItemMoveRepository
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.NoSharedProjects
import cz.alldots.app.domain.PersonalLinksRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.ReturnedPagesRepository
import cz.alldots.app.domain.SharedCopiesRepository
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

    /** The ids the copies of the person's own people, companies, files and health records have in shared projects. */
    suspend fun copyIds(): Set<String> = copies.copies(anew = true).copies.mapTo(mutableSetOf()) { it.copyId }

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
    internal suspend fun projects(): List<SharedProject> {
        if (personal.spaces.active?.isEmpty() == true) return emptyList()
        return (sharedProjects.sharedProjects() as? RepositoryResult.Content)?.value.orEmpty()
    }

    val catalog: CatalogRepository = MergedCatalogRepository(
        HttpCatalogRepository(ItemsApi(personal)),
        sharedProjects,
        reads,
        tenants,
        personalReads,
    )

    val moves: ItemMoveRepository = HttpItemMoveRepository(api, tenants)

    private val tenantReads = mutableMapOf<Tenant, CollectionReads>()

    /** The reads of [tenant] over its own api and schema. */
    private fun readsOf(tenant: Tenant): CollectionReads =
        tenantReads.getOrPut(tenant) { HttpCollectionReads(api(tenant)) }

    /** The person's own items as shared projects hold them, and the ways one gets there and out. */
    val sharedCopies: SharedCopiesRepository =
        HttpSharedCopiesRepository(api, ::readsOf, ::writesOf, copies, tenants)

    val returnedPages: ReturnedPagesRepository = HttpReturnedPagesRepository(personal)
    val personalLinks: PersonalLinksRepository = HttpPersonalLinksRepository(personal)
}
