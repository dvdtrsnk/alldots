package cz.alldots.app.data

import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.PropertyOption
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.spaceId
import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi

/**
 * What the device remembers of one tenant, for one signed-in session and one membership of its space. The screens and
 * the warm-up use it from their own threads, so each part is an atomic reference to a value that never changes.
 */
@OptIn(ExperimentalAtomicApi::class)
internal class TenantState(api: AuthenticatedApi) {
    val reads = HttpCollectionReads(api)
    val writes: CollectionWrites = HttpCollectionWrites(api, reads)

    /** The copies of the person's own items, kept with the personal tenant. */
    val copies = AtomicReference<CopyList?>(null)

    /** The parent of every project of the tenant read since the last read from the start. */
    val parents = AtomicReference<Map<String, String?>>(emptyMap())

    /** The options of a select property that the space has, by database key and property key. */
    val options = AtomicReference<Map<Pair<String, String>, List<PropertyOption>>>(emptyMap())

    /** The ids of this tenant a relation choice of the filter sheet stands for, by choice and shown id. */
    val relationIds = AtomicReference<Map<String, Map<String, Set<String>>>>(emptyMap())
}

/** Replaces the value by [next] of it, again where another thread changed it meanwhile. */
@OptIn(ExperimentalAtomicApi::class)
internal inline fun <T> AtomicReference<T>.change(next: (T) -> T) {
    while (true) {
        val current = load()
        if (compareAndSet(current, next(current))) return
    }
}

/**
 * The one owner of what is remembered of each tenant: it is dropped when the session is another one and when the space
 * was lost since. Safe to use from any thread.
 */
@OptIn(ExperimentalAtomicApi::class)
internal class TenantStates(private val api: (Tenant) -> AuthenticatedApi) {
    private class Held(val session: StoredSession?, val epoch: Int, val state: TenantState)

    private val held = AtomicReference<Map<Tenant, Held>>(emptyMap())

    fun of(tenant: Tenant): TenantState {
        val tenantApi = api(tenant)
        val session = tenantApi.session()
        val epoch = tenant.spaceId?.let(tenantApi::spaceEpoch) ?: 0
        while (true) {
            val current = held.load()
            current[tenant]?.takeIf { it.session == session && it.epoch == epoch }?.let { return it.state }
            val made = Held(session, epoch, TenantState(tenantApi))
            if (held.compareAndSet(current, current + (tenant to made))) return made.state
        }
    }

    /** What is still valid of every tenant remembered. */
    fun all(): List<TenantState> = held.load().keys.map(::of)
}
