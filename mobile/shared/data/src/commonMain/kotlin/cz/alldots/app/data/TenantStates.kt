package cz.alldots.app.data

import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.PropertyOption
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.spaceId
import kotlinx.coroutines.sync.Mutex
import kotlin.concurrent.atomics.AtomicInt
import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlin.concurrent.atomics.incrementAndFetch

/** The [items] a read of the projects answered; [asked] is the moment it was sent. */
internal class RememberedProjects(val asked: Int, val items: List<ItemDto>)

/**
 * What the device remembers of one tenant, for one signed-in session and one membership of its space. The screens and
 * the warm-up use it from their own threads, so each part is an atomic reference to a value that never changes.
 */
@OptIn(ExperimentalAtomicApi::class)
internal class TenantState(api: AuthenticatedApi) {
    val reads = HttpCollectionReads(api)
    val writes: CollectionWrites = HttpCollectionWrites(api, reads)

    /** The copies of the person's own items, kept with the personal tenant. */
    val copies = AtomicReference(KeptCopies())
    private val moments = AtomicInt(0)

    /** Held by the one read of [copies] a list or a page waits for. */
    val reading = Mutex()

    /** The next moment of this tenant, which orders the reads and the changes of [copies]. */
    fun moment(): Int = moments.incrementAndFetch()

    /** The projects of a space as the latest read asked for them, `null` before the first one. */
    val projects = AtomicReference<RememberedProjects?>(null)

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

/** The options the spaces have, by database key and property key, as known from what was read of them. */
@OptIn(ExperimentalAtomicApi::class)
internal fun TenantStates.options(): Map<Pair<String, String>, List<List<PropertyOption>>> =
    all().flatMap { it.options.load().entries }.groupBy({ it.key }, { it.value })

/** [this] with the options of [options] its properties lack, after its own. */
internal fun CollectionDatabase.withSpaceOptions(
    options: Map<Pair<String, String>, List<List<PropertyOption>>>,
): CollectionDatabase = copy(
    properties = properties.map { property ->
        val more = options[key.orEmpty() to property.key].orEmpty().flatten().distinctBy { it.key }
            .filter { option -> property.options.none { it.key == option.key } }
        if (more.isEmpty()) property else property.copy(options = property.options + more)
    },
)
