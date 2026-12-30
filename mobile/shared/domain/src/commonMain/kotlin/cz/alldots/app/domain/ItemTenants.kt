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

    private val items = AtomicReference<Map<String, Told>>(emptyMap())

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

    /** Forgets every item of the space [spaceId]. */
    fun forget(spaceId: String) = change { told -> told.filterValues { it.tenant != Tenant.Space(spaceId) } }

    private fun stamp(itemIds: Collection<String>, told: Told) = change { it + itemIds.associateWith { told } }

    private fun change(next: (Map<String, Told>) -> Map<String, Told>) {
        while (true) {
            val current = items.load()
            if (items.compareAndSet(current, next(current))) return
        }
    }
}
