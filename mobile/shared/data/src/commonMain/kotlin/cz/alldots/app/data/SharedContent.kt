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

    val tenants: ItemTenants = ItemTenants(personal::session)

    internal val reads: TenantReads = TenantReads(api)

    internal val states: TenantStates = TenantStates(api)

    internal val copies: SharedCopies = SharedCopies(personal, states)

    /** The ids the copies of the person's own people, companies, files and health records have in shared projects. */
    suspend fun copyIds(): Set<String> = copies.copies(anew = true).copies.mapTo(mutableSetOf()) { it.copyId }

    /** The reads of the person's own tenant, for what another tenant's screen needs of it. */
    internal val personalReads: CollectionReads = HttpCollectionReads(personal)

    /** The writes of [tenant] over its own api and schema. */
    fun writesOf(tenant: Tenant): CollectionWrites = states.of(tenant).writes

    /**
     * The shared projects of the person as a screen of [screen] needs them, none when they cannot be listed. Where the
     * last list of the spaces read holds none, or says that [screen] is a space made by hand, nothing is asked.
     */
    internal suspend fun projects(screen: Tenant = Tenant.Personal): List<SharedProject> =
        (listed(screen) as? RepositoryResult.Content)?.value.orEmpty()

    /** Whether there is surely no shared project to show: none is held, or [screen] is a space known to hold none. */
    private fun holdsNoProject(screen: String?): Boolean {
        val spaces = personal.spaces.sharedProjectSpaces ?: return false
        val byHand = screen != null && personal.spaces.active?.contains(screen) == true && screen !in spaces
        return spaces.isEmpty() || byHand
    }

    /** [projects] as a write needs them: a list that fails is not one without shared projects. */
    internal suspend fun listed(screen: Tenant = Tenant.Personal): RepositoryResult<List<SharedProject>> {
        val none = personal.spaces.active?.isEmpty() == true || holdsNoProject(screen.spaceId)
        if (none) return RepositoryResult.Content(emptyList())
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
