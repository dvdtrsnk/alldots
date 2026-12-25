package cz.alldots.app.domain

import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi

/** Which tenant holds which item, as far as the reads of the window told. Safe to use from any thread. */
@OptIn(ExperimentalAtomicApi::class)
class ItemTenants {
    private val known = AtomicReference<Map<String, Tenant>>(emptyMap())

    /** The tenant of [itemId]; [own], the tenant of the asking screen, for an item nobody told of. */
    fun of(itemId: String, own: Tenant = Tenant.Personal): Tenant = known.load()[itemId] ?: own

    /** The items are in [tenant] now, whatever was said of them before. */
    fun learn(itemIds: Collection<String>, tenant: Tenant) = change { it + itemIds.associateWith { tenant } }

    /** Forgets every item of the space [spaceId]. */
    fun forget(spaceId: String) = change { items -> items.filterValues { it != Tenant.Space(spaceId) } }

    private fun change(next: (Map<String, Tenant>) -> Map<String, Tenant>) {
        while (true) {
            val current = known.load()
            if (known.compareAndSet(current, next(current))) return
        }
    }
}
