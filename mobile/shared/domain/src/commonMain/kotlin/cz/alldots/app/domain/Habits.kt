package cz.alldots.app.domain

/** What a scheduled day of a habit came to; a day the schedule does not give is not listed at all. */
enum class HabitDayState { DONE, SKIPPED, MISSED, PENDING }

/** One scheduled day, [date] as `YYYY-MM-DD`. */
data class HabitDay(val date: String, val state: HabitDayState)

/**
 * The numbers of one habit. A rate is a share from 0 to 1, `null` before any day is judged; [weekdayRates] has seven
 * entries, Monday first. [today] is the state of today when it is a scheduled day.
 */
data class HabitStats(
    val currentStreak: Int,
    val bestStreak: Int,
    val doneCount: Int,
    val rate30: Double?,
    val rate90: Double?,
    val rateAll: Double?,
    val weekdayRates: List<Double?>,
    val lastDoneOn: String?,
    val today: HabitDayState?,
)

/**
 * A recurring task series the person tracks. [ended] habits keep their history; [currentItemId] is the open
 * occurrence of a running one. [days] lists the scheduled days of the loaded window, oldest first.
 */
data class Habit(
    val seriesId: String,
    val name: String?,
    val ended: Boolean,
    val enabledOn: String,
    val endedOn: String?,
    val currentItemId: String?,
    val stats: HabitStats,
    val days: List<HabitDay>,
) {
    /** The scheduled day that can still be completed: the latest day whose occurrence is open. */
    val openDay: String? get() = if (ended) null else days.lastOrNull { it.state == HabitDayState.PENDING }?.date
}

/** The habits of the person, [today] being the day the server judged them on. */
data class Habits(val today: String, val habits: List<Habit>)

/** The days of history the Habits screen loads: a year, which the detail of a habit shows and a card cuts to 12 weeks. */
const val HABITS_HISTORY_DAYS = 365

interface HabitsRepository {
    /** Every habit with the scheduled days of the last [days] days. */
    suspend fun load(days: Int): RepositoryResult<Habits>

    /** Completes the occurrence of [seriesId] on [day]. */
    suspend fun complete(seriesId: String, day: String): RepositoryResult<Unit>

    /** Starts or stops tracking the series as a habit. */
    suspend fun setTracked(seriesId: String, tracked: Boolean): RepositoryResult<Unit>

    /** Whether the series is tracked as a habit, running or ended. */
    suspend fun isTracked(seriesId: String): RepositoryResult<Boolean>
}
