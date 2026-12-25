package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.Habit
import cz.alldots.app.domain.HabitDay
import cz.alldots.app.domain.HabitDayState
import cz.alldots.app.domain.HabitStats
import cz.alldots.app.domain.Habits
import cz.alldots.app.domain.HabitsRepository
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpMethod
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val HABIT_WEEKDAYS = 7

/** `GET /api/habits`. The `schedule` of a habit is not read: the days already say what was scheduled. */
@Serializable
internal data class HabitsDto(val today: String, val habits: List<HabitDto> = emptyList())

@Serializable
internal data class HabitDto(
    val seriesId: String,
    val name: String? = null,
    val status: String,
    val enabledOn: String,
    val endedOn: String? = null,
    val currentItemId: String? = null,
    val stats: HabitStatsDto,
    val days: List<HabitDayDto> = emptyList(),
)

@Serializable
internal data class HabitStatsDto(
    val currentStreak: Int,
    val bestStreak: Int,
    val doneCount: Int,
    val rate30: Double? = null,
    val rate90: Double? = null,
    val rateAll: Double? = null,
    val weekdayRates: List<Double?> = emptyList(),
    val lastDoneOn: String? = null,
    val today: String? = null,
)

@Serializable
internal data class HabitDayDto(val date: String, val state: String)

/**
 * The habits of `GET /api/habits`, completed through the occurrence of the series and tracked or untracked with
 * `PUT` and `DELETE /api/tasks/series/:id/habit`. A habit with a state or status the app does not know is an
 * unreadable answer, not a guess.
 */
class HttpHabitsRepository internal constructor(private val items: ItemsApi) : HabitsRepository {
    constructor(api: AuthenticatedApi) : this(ItemsApi(api))

    override suspend fun load(days: Int): RepositoryResult<Habits> =
        items.send(HttpMethod.Get, "/api/habits", query = listOf("days" to days.toString())).decode<HabitsDto>()
            .toHabits()

    override suspend fun complete(seriesId: String, day: String): RepositoryResult<Unit> =
        items.send(
            HttpMethod.Post,
            "/api/tasks/series/$seriesId/occurrences/$day",
            body = buildJsonObject { put("status", "done") },
        ).ignoreBody()

    override suspend fun setTracked(seriesId: String, tracked: Boolean): RepositoryResult<Unit> =
        items.send(if (tracked) HttpMethod.Put else HttpMethod.Delete, "/api/tasks/series/$seriesId/habit")
            .ignoreBody()

    override suspend fun isTracked(seriesId: String): RepositoryResult<Boolean> =
        when (val response = items.send(HttpMethod.Get, "/api/habits/$seriesId", query = listOf("days" to "1"))) {
            is ApiResponse.Success -> RepositoryResult.Content(true)
            is ApiResponse.Failure ->
                if (response.kind == FailureKind.NOT_FOUND) {
                    RepositoryResult.Content(false)
                } else {
                    RepositoryResult.Failure(response.kind)
                }
        }
}

internal fun RepositoryResult<HabitsDto>.toHabits(): RepositoryResult<Habits> = when (this) {
    is RepositoryResult.Failure -> this
    is RepositoryResult.Content -> value.habits.map { it.toHabit() }.let { habits ->
        if (habits.any { it == null }) {
            RepositoryResult.Failure(FailureKind.INVALID_DATA)
        } else {
            RepositoryResult.Content(Habits(value.today, habits.filterNotNull()))
        }
    }
}

private fun HabitDto.toHabit(): Habit? {
    val ended = when (status) {
        "active" -> false
        "ended" -> true
        else -> null
    }
    val mapped = days.map { day -> day.state.toDayState()?.let { HabitDay(day.date, it) } }
    val statsToday = stats.today?.toDayState()
    val weekdaysKnown = stats.weekdayRates.isEmpty() || stats.weekdayRates.size == HABIT_WEEKDAYS
    val readable = ended != null && mapped.none { it == null } && weekdaysKnown &&
        (stats.today == null || statsToday != null)
    return if (!readable) {
        null
    } else {
        Habit(
            seriesId = seriesId,
            name = name,
            ended = ended == true,
            enabledOn = enabledOn,
            endedOn = endedOn,
            currentItemId = currentItemId,
            stats = HabitStats(
                currentStreak = stats.currentStreak,
                bestStreak = stats.bestStreak,
                doneCount = stats.doneCount,
                rate30 = stats.rate30,
                rate90 = stats.rate90,
                rateAll = stats.rateAll,
                weekdayRates = stats.weekdayRates.ifEmpty { List(HABIT_WEEKDAYS) { null } },
                lastDoneOn = stats.lastDoneOn,
                today = statsToday,
            ),
            days = mapped.filterNotNull(),
        )
    }
}

private fun String.toDayState(): HabitDayState? = when (this) {
    "done" -> HabitDayState.DONE
    "skipped" -> HabitDayState.SKIPPED
    "missed" -> HabitDayState.MISSED
    "pending" -> HabitDayState.PENDING
    else -> null
}
