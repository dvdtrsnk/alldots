package cz.alldots.app.data

import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.PropertyOption
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.spaceId

/** What the device remembers of one tenant, for one signed-in session and one membership of its space. */
internal class TenantState(api: AuthenticatedApi) {
    val reads = HttpCollectionReads(api)
    val writes: CollectionWrites = HttpCollectionWrites(api, reads)

    /** The copies of the person's own items, kept with the personal tenant. */
    var copies: CopyList? = null

    /** The parent of every project of the tenant read since the last read from the start. */
    var parents = mutableMapOf<String, String?>()

    /** The options of a select property that the space has, by database key and property key. */
    val options = mutableMapOf<Pair<String, String>, List<PropertyOption>>()

    /** The ids of this tenant a relation choice of the filter sheet stands for, by choice and shown id. */
    val relationIds = mutableMapOf<String, MutableMap<String, MutableSet<String>>>()
}

/**
 * The one owner of what is remembered of each tenant: it is dropped when the session is another one and when the space
 * was lost since.
 */
internal class TenantStates(private val api: (Tenant) -> AuthenticatedApi) {
    private class Held(val session: StoredSession?, val epoch: Int, val state: TenantState)

    private val held = mutableMapOf<Tenant, Held>()

    fun of(tenant: Tenant): TenantState {
        val tenantApi = api(tenant)
        val session = tenantApi.session()
        val epoch = tenant.spaceId?.let(tenantApi::spaceEpoch) ?: 0
        held[tenant]?.takeIf { it.session == session && it.epoch == epoch }?.let { return it.state }
        return TenantState(tenantApi).also { held[tenant] = Held(session, epoch, it) }
    }

    /** What is still valid of every tenant remembered. */
    fun all(): List<TenantState> = held.keys.toList().map(::of)
}
