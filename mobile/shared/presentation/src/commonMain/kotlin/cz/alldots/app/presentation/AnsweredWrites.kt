package cz.alldots.app.presentation

import cz.alldots.app.core.TaskStatus
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.inverse
import kotlin.reflect.KClass

/**
 * What the answered writes of a screen, and the reads that came meanwhile, left while later writes wait for their turn,
 * by the id the screen names an item with. A later write is made against the version of the last of them, which may hold
 * what another member wrote, so it has to say what its person saw instead.
 */
internal class AnsweredWrites {
    private val left = mutableMapOf<String, WorkItem>()
    private val own = mutableMapOf<Pair<String, KClass<out ItemChange>>, ItemChange>()

    /** The write of [change] to the item [id] was answered with [item]. */
    fun record(id: String, change: ItemChange, item: WorkItem) {
        left[id] = item
        own[id to change.place] = change
    }

    /** The screen took [items] from a read while writes wait. */
    fun read(items: List<WorkItem>) {
        left += items.associateBy { it.id }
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

/** Changes of one kind write the same place of an item; done and won't do are both its status. */
private val ItemChange.place: KClass<out ItemChange>
    get() = if (this is ItemChange.WontDo) ItemChange.Done::class else this::class

/** Whether [this] repeats in another way than [other]. */
internal fun WorkItem.repeatsOtherwise(other: WorkItem): Boolean =
    repeat != other.repeat || repeatRule != other.repeatRule

/**
 * The change that sets what this item holds where [change] writes: also the end of its series, and a status that no
 * single write puts back.
 */
internal fun WorkItem.holding(change: ItemChange): ItemChange? = when {
    change is ItemChange.SeriesEnd -> ItemChange.SeriesEnd(seriesEnd)
    change is ItemChange.Done || change is ItemChange.WontDo -> when (status) {
        TaskStatus.NOT_DONE -> ItemChange.Done(false)
        TaskStatus.DONE -> ItemChange.Done(true)
        TaskStatus.WONT_DO -> ItemChange.WontDo
        TaskStatus.MISSED -> null
    }
    else -> inverse(change)
}
