package cz.alldots.app.presentation

import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.holding
import kotlin.reflect.KClass

/** A tick or a skip of the task [id] that waits for its turn: it sets [wanted], and its person [saw] it so. */
internal class Tick(val id: String, val wanted: ItemChange, var saw: ItemChange)

/**
 * What the answered writes of a screen, and the reads that came meanwhile, left while later writes wait for their turn,
 * by the id the screen names an item with. A later write is made against the version of the last of them, which may hold
 * what another member wrote, so it has to say what its person saw instead.
 */
internal class AnsweredWrites {
    private val left = mutableMapOf<String, WorkItem>()
    private val own = mutableMapOf<Pair<String, KClass<out ItemChange>>, ItemChange>()

    private val ticks = mutableListOf<Tick>()

    /** The tasks whose last answered tick or skip the screen has read back. */
    private val readBack = mutableSetOf<String>()

    /** What the last answered tick or skip of the task [id] set, unless the screen shows it by now. */
    fun lastStatus(id: String): ItemChange? = own[id to ItemChange.Done::class]

    /**
     * A tick or a skip of the task [id], shown at [shown], waits. [wanted] makes what it sets of the status the person
     * sees: what their last tick or skip the screen does not show yet set, else [shown].
     */
    fun ticked(id: String, shown: ItemChange, wanted: (ItemChange) -> ItemChange): Tick {
        val answered = lastStatus(id)
        val waiting = ticks.lastOrNull { it.id == id }
        val seen = waiting?.wanted ?: answered ?: shown
        // Behind a waiting tick the person looks at their own tap, so what it was made to is what they saw.
        return Tick(id, wanted(seen), saw = answered ?: waiting?.saw ?: shown).also { ticks += it }
    }

    /**
     * The turn of [tick] is over. When it [wrote] its status, that is what the person saw for those that wait behind
     * it; one that failed or wrote nothing is forgotten.
     */
    fun ended(tick: Tick, wrote: Boolean) {
        ticks -= tick
        if (wrote) {
            own[tick.id to ItemChange.Done::class] = tick.wanted
            readBack -= tick.id
            ticks.filter { it.id == tick.id }.forEach { it.saw = tick.wanted }
        }
        own.forget(readBack, ticks)
    }

    /** The screen shows a read made after every write answered so far. */
    fun windowShown() {
        readBack += own.keys.filter { (_, place) -> place == ItemChange.Done::class }.map { (id, _) -> id }
        own.forget(readBack, ticks)
    }

    /** The write of [change] to the item [id] was answered with [item]. */
    fun record(id: String, change: ItemChange, item: WorkItem) {
        left[id] = item
        own[id to change.place] = change
    }

    /**
     * The screen took [items] from a read while writes wait. Where one holds something else than an own write set, the
     * person sees that from now on, so the own write is no longer what a later one replaces.
     */
    fun read(items: List<WorkItem>) {
        left += items.associateBy { it.id }
        own.entries.removeAll { (at, change) ->
            val held = left[at.first]?.holding(change)
            held != null && held != change
        }
    }

    /** The screen shows the item [id] as its last write left it, so the next one is made to what it shows. */
    fun taken(id: String) {
        left -= id
        own.keys.removeAll { (item, _) -> item == id }
    }

    /** The screen shows every item as it was left. */
    fun clear() {
        left.clear()
        own.clear()
    }

    /**
     * What the person saw where [change] of the item [id] writes, [shown] when they made it, if the last answer or read
     * left something else there; `null` when it did not. What an own write before it set there is what they saw: its
     * answer is read after the write, which another member may have come before. A target picked by one is always named,
     * as the item the screen shows does not hold it.
     */
    fun over(id: String, change: ItemChange, shown: ItemChange?): ItemChange? {
        val before = own[id to change.place]
        val now = left[id]?.holding(change)
        return if (before is ItemChange.OneTarget) before else (before ?: shown)?.takeIf { now != null && it != now }
    }

    /** Whether the last answer left the item [id] repeating otherwise than [shown] did, not by an own write. */
    fun repeatsOtherwise(id: String, shown: WorkItem): Boolean = left[id]?.repeatsOtherwise(shown) == true &&
        own.keys.none { (item, place) -> item == id && place == ItemChange.Repeat::class }
}

/** Forgets the status of each task of [readBack] that no tick or skip of [ticks] waits for. */
private fun MutableMap<Pair<String, KClass<out ItemChange>>, ItemChange>.forget(
    readBack: MutableSet<String>,
    ticks: List<Tick>,
) {
    val done = readBack.filter { id -> ticks.none { it.id == id } }.toSet()
    keys.removeAll { (id, place) -> place == ItemChange.Done::class && id in done }
    readBack -= done
}

/** Changes of one kind write the same place of an item; done and won't do are both its status. */
private val ItemChange.place: KClass<out ItemChange>
    get() = if (this is ItemChange.WontDo) ItemChange.Done::class else this::class

/** Whether [this] repeats in another way than [other]. */
internal fun WorkItem.repeatsOtherwise(other: WorkItem): Boolean =
    repeat != other.repeat || repeatRule != other.repeatRule
