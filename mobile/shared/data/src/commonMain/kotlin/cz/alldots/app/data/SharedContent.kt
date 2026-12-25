package cz.alldots.app.data

import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.ItemMoveRepository
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.NoSharedProjects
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
    personal: AuthenticatedApi,
    spaces: SpacesRepository,
    offersSpaces: Boolean,
    inSpace: (String) -> AuthenticatedApi,
) {
    private val api: (Tenant) -> AuthenticatedApi = { tenant -> tenant.spaceId?.let(inSpace) ?: personal }

    val sharedProjects: SharedProjectsRepository =
        if (offersSpaces) HttpSharedProjectsRepository(personal, spaces) else NoSharedProjects

    val tenants: ItemTenants = ItemTenants()

    internal val reads: TenantReads = TenantReads(api)

    val catalog: CatalogRepository = MergedCatalogRepository(
        HttpCatalogRepository(ItemsApi(personal)),
        sharedProjects,
        reads,
        tenants,
        HttpCollectionReads(personal),
    )

    val moves: ItemMoveRepository = HttpItemMoveRepository(api, tenants)
}
