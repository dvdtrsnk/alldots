package cz.alldots.app.domain

import cz.alldots.app.core.StoredSession
import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi

/**
 * Which tenant holds which item, as far as the reads of the window told. What was told in one [session] is not answered
 * in another. Safe to use from any thread.
 */
@OptIn(ExperimentalAtomicApi::class)
class ItemTenants(private val session: () -> StoredSession? = { null }) {
    private data class Told(val session: StoredSession?, val tenant: Tenant)

    private data class Role(val session: StoredSession?, val readsOnly: Boolean)

    private val items = AtomicReference<Map<String, Told>>(emptyMap())
    private val roles = AtomicReference<Map<Tenant, Role>>(emptyMap())

    /** The tenant of [itemId]; [own], the tenant of the asking screen, for an item nobody told of. */
    fun of(itemId: String, own: Tenant = Tenant.Personal): Tenant = known(itemId) ?: own

    /** The tenant of [itemId], `null` for an item nobody told of. */
    fun known(itemId: String): Tenant? = items.load()[itemId]?.takeIf { it.session == session() }?.tenant

    /** The session to take before a request, for the [learn] of what it answers. */
    fun asking(): StoredSession? = session()

    /** The items are in [tenant] now, whatever was said of them before. */
    fun learn(itemIds: Collection<String>, tenant: Tenant) = stamp(itemIds, Told(session(), tenant))

    /** As [learn], for the answer to a request started in [asked]; one that ended since tells nothing. */
    fun learn(itemIds: Collection<String>, tenant: Tenant, asked: StoredSession?) {
        if (asked == session()) stamp(itemIds, Told(asked, tenant))
    }

    /** Whether the person was last told to only read [tenant]; `false` for one nobody told the role of. */
    fun readsOnly(tenant: Tenant): Boolean = roles.load()[tenant]?.takeIf { it.session == session() }?.readsOnly == true

    /** What the person may do in [tenant], as the answer to a request started in [asked] has it. */
    fun learnRole(tenant: Tenant, readsOnly: Boolean, asked: StoredSession? = asking()) {
        if (asked == session()) roles.change { it + (tenant to Role(asked, readsOnly)) }
    }

    /** Forgets every item of the space [spaceId] and the role in it. */
    fun forget(spaceId: String) {
        items.change { told -> told.filterValues { it.tenant != Tenant.Space(spaceId) } }
        roles.change { it - Tenant.Space(spaceId) }
    }

    private fun stamp(itemIds: Collection<String>, told: Told) = items.change { it + itemIds.associateWith { told } }

    private fun <T> AtomicReference<T>.change(next: (T) -> T) {
        while (true) {
            val current = load()
            if (compareAndSet(current, next(current))) return
        }
    }
}
