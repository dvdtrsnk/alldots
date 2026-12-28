package cz.alldots.app.domain

/** How many habits there are, how many of the running ones have a day today, and how many of those are done. */
data class HabitCounts(val total: Int, val scheduledToday: Int, val doneToday: Int)

fun List<Habit>.counts(): HabitCounts {
    val today = filterNot { it.ended }.mapNotNull { it.stats.today }
    return HabitCounts(size, today.size, today.count { it == HabitDayState.DONE })
}
