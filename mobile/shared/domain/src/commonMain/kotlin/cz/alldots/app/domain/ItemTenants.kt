package cz.alldots.app.domain

import cz.alldots.app.core.StoredSession
import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi

/**
 * Which tenant holds which item, as far as the reads of the window told in the current [session]: nothing told in one
 * session is answered in another. Safe to use from any thread.
 */
@OptIn(ExperimentalAtomicApi::class)
class ItemTenants(private val session: () -> StoredSession? = { null }) {
    private class Told(val session: StoredSession?, val items: Map<String, Tenant>)

    private val told = AtomicReference(Told(null, emptyMap()))

    /** The tenant of [itemId]; [own], the tenant of the asking screen, for an item nobody told of. */
    fun of(itemId: String, own: Tenant = Tenant.Personal): Tenant = current(told.load())[itemId] ?: own

    /** The items are in [tenant] now, whatever was said of them before. */
    fun learn(itemIds: Collection<String>, tenant: Tenant) = change { it + itemIds.associateWith { tenant } }

    /** Forgets every item of the space [spaceId]. */
    fun forget(spaceId: String) = change { items -> items.filterValues { it != Tenant.Space(spaceId) } }

    private fun current(last: Told): Map<String, Tenant> =
        if (last.session == session()) last.items else emptyMap()

    private fun change(next: (Map<String, Tenant>) -> Map<String, Tenant>) {
        while (true) {
            val last = told.load()
            if (told.compareAndSet(last, Told(session(), next(current(last))))) return
        }
    }
}
