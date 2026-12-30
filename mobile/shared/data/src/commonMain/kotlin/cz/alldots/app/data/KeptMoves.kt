package cz.alldots.app.data

import cz.alldots.app.domain.MovedItem
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi

private const val MOVES_BUFFER = 64
private const val MOVE_STEPS = 3

/** One move as it is kept: of the item [item], or with `null` of everything, out of the tenant [from]. */
internal data class MovedFrom(val item: String?, val from: String?)

/** The moves the device knew at one moment. */
internal class KnownMoves(private val moves: Map<MovedFrom, MovedTo>) {
    /** The tenant the item [itemId] of the tenant [space] is in, `space` itself when no move of it is known. */
    fun tenantOf(itemId: String, space: String?): String? {
        var tenant = space
        repeat(MOVE_STEPS) {
            val next = moves[MovedFrom(itemId, tenant)] ?: moves[MovedFrom(null, tenant)] ?: return tenant
            tenant = next.space
        }
        return tenant
    }
}

/**
 * Where the items the device learned to have moved are now, in memory only: what must outlive the process is on the
 * queued write and in the place of the page file.
 */
@OptIn(ExperimentalAtomicApi::class)
internal class KeptMoves {
    private val moves = AtomicReference<Map<MovedFrom, MovedTo>>(emptyMap())
    private val mutableItems = MutableSharedFlow<MovedItem>(
        extraBufferCapacity = MOVES_BUFFER,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )

    /** Each move once it is learned, and again as [told] says. */
    val items: Flow<MovedItem> = mutableItems.asSharedFlow()

    /** The moves known now, for a request or a screen that has to tell later which of them it started with. */
    fun known(): KnownMoves = KnownMoves(moves.load())

    /** The tenant the item [itemId] of the tenant [space] is in now, `space` itself when no move of it is known. */
    fun tenantOf(itemId: String, space: String?): String? = known().tenantOf(itemId, space)

    private val unsettledItems = AtomicReference<Set<SpaceItem>>(emptySet())
    private val settlingItems = AtomicReference<Set<SpaceItem>>(emptySet())

    /**
     * The items that moved out of a space and whose old copies are still kept, as the read where they are now has not
     * been answered.
     */
    val unsettled: Set<SpaceItem> get() = unsettledItems.load()

    /** [item] is back in its space: nothing of it there is an old copy. */
    fun cameBack(item: SpaceItem) {
        unsettledItems.update { it - item }
    }

    /** Marks that [item] is being settled, and answers whether nothing else is doing that. */
    fun settling(item: SpaceItem): Boolean {
        unsettledItems.update { it + item }
        return item !in settlingItems.update { it + item }
    }

    /** The attempt to settle [item] ended; with [settled] the old copies are gone. */
    fun settleEnded(item: SpaceItem, settled: Boolean) {
        if (settled) unsettledItems.update { it - item }
        settlingItems.update { it - item }
    }

    /** Records that the item [itemId] moved from [from] to [to], and answers whether that is news. */
    fun moved(itemId: String, from: String?, to: String?): Boolean {
        if (from == to) return false
        val before = record { known ->
            known - MovedFrom(itemId, to) + (MovedFrom(itemId, from) to MovedTo(to))
        }
        val news = before[MovedFrom(itemId, from)] != MovedTo(to)
        if (news) mutableItems.tryEmit(MovedItem(itemId, tenant(from), tenant(to)))
        return news
    }

    /** Tells once more that the item [itemId] is in [to], for a screen that reads it after the move was learned. */
    fun told(itemId: String, from: String?, to: String?) {
        mutableItems.tryEmit(MovedItem(itemId, tenant(from), tenant(to)))
    }

    /** As [moved], for everything of the space [space], whose shared project [projectId] came back. */
    fun returned(space: String, to: String?, projectId: String): Boolean {
        if (space == to) return false
        val before = record { known ->
            known.filterValues { it.space != space } + (MovedFrom(null, space) to MovedTo(to))
        }
        val news = before[MovedFrom(null, space)] != MovedTo(to)
        if (news) mutableItems.tryEmit(MovedItem(projectId, Tenant.Space(space), tenant(to), everything = true))
        return news
    }

    fun clear() {
        moves.store(emptyMap())
        unsettledItems.store(emptySet())
        settlingItems.store(emptySet())
    }

    /** Applies [change] and answers the moves as they were before it. */
    private fun record(change: (Map<MovedFrom, MovedTo>) -> Map<MovedFrom, MovedTo>): Map<MovedFrom, MovedTo> {
        while (true) {
            val current = moves.load()
            if (moves.compareAndSet(current, change(current))) return current
        }
    }
}

private fun tenant(space: String?): Tenant = space?.let { Tenant.Space(it) } ?: Tenant.Personal

/** Applies [change] to the set and answers what it was before. */
@OptIn(ExperimentalAtomicApi::class)
private fun AtomicReference<Set<SpaceItem>>.update(change: (Set<SpaceItem>) -> Set<SpaceItem>): Set<SpaceItem> {
    while (true) {
        val current = load()
        if (compareAndSet(current, change(current))) return current
    }
}
