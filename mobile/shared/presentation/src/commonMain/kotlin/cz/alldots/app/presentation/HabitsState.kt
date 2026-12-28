package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind

enum class HabitsPhase { LOADING, CONTENT, ERROR }

/** What a scheduled day came to; a day the schedule does not give has no mark and is not listed. */
enum class HabitMark { DONE, SKIPPED, MISSED, PENDING }

/**
 * Where a list of habits puts one: [TODAY] a running habit with a day to do today or an earlier one still open, [RUNNING]
 * any other running one.
 */
enum class HabitSection { TODAY, RUNNING, ENDED }

data class HabitDayItem(val date: String, val mark: HabitMark)

/**
 * One habit. Rates are shares from 0 to 1 and `null` before a day is judged; [weekdayRates] has seven entries,
 * Monday first. [todayMark] is set when today is a scheduled day. [openDay] is the day [HabitsAction.Complete] would
 * complete, `null` when nothing is open or the habit ended. [days] are the scheduled days of the loaded year, oldest
 * first.
 */
data class HabitItem(
    val seriesId: String,
    val name: String?,
    val ended: Boolean,
    val currentStreak: Int,
    val bestStreak: Int,
    val doneCount: Int,
    val rate30: Double?,
    val rate90: Double?,
    val rateAll: Double?,
    val weekdayRates: List<Double?>,
    val lastDoneOn: String?,
    val todayMark: HabitMark?,
    val openDay: String?,
    val currentItemId: String?,
    val days: List<HabitDayItem>,
    /** The shared space the habit's series lives in; `null` for the person's own tenant. */
    val spaceId: String? = null,
) {
    val section: HabitSection
        get() = when {
            ended -> HabitSection.ENDED
            todayMark != null || openDay != null -> HabitSection.TODAY
            else -> HabitSection.RUNNING
        }
}

/**
 * The habits screen. [today] is the day the server judged on. [completing] holds the series whose completion is
 * being saved; [writeFailed] tells that the last change was not saved and [writeFailure] why (`null` when unknown), until
 * [HabitsAction.DismissFailure]. [doneToday] counts the habits of [HabitSection.TODAY] whose day of today is done.
 */
data class HabitsState(
    val phase: HabitsPhase = HabitsPhase.LOADING,
    val failure: FailureKind? = null,
    val refreshing: Boolean = false,
    val today: String = "",
    val habits: List<HabitItem> = emptyList(),
    val completing: Set<String> = emptySet(),
    val writeFailed: Boolean = false,
    val writeFailure: FailureKind? = null,
) {
    val doneToday: Int
        get() = habits.count { it.section == HabitSection.TODAY && it.todayMark == HabitMark.DONE }
}
