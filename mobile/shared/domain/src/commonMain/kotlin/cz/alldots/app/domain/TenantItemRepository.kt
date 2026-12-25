package cz.alldots.app.domain

import cz.alldots.app.core.ItemKind

/**
 * The item repository of a screen of the tenant [own] that shows items of several: each call goes to the repository of
 * the tenant that holds the item when the call is made.
 */
class TenantItemRepository(
    private val of: (Tenant) -> ItemRepository,
    private val tenants: ItemTenants,
    private val own: Tenant,
) : ItemRepository {
    private fun holding(itemId: String): ItemRepository = of(tenants.of(itemId, own))

    override suspend fun load(kind: ItemKind, id: String): RepositoryResult<WorkItem> = holding(id).load(kind, id)

    override suspend fun update(item: WorkItem, change: ItemChange, over: ItemChange?): RepositoryResult<WorkItem> =
        holding(item.id).update(item, change, over)

    override suspend fun delete(kind: ItemKind, id: String): RepositoryResult<Unit> = holding(id).delete(kind, id)

    override suspend fun restore(id: String): RepositoryResult<Unit> = holding(id).restore(id)

    override suspend fun deleteFollowing(item: WorkItem): RepositoryResult<Unit> =
        holding(item.id).deleteFollowing(item)

    override suspend fun updateFollowing(
        item: WorkItem,
        change: ItemChange,
        over: ItemChange?,
    ): RepositoryResult<WorkItem> = holding(item.id).updateFollowing(item, change, over)
}
