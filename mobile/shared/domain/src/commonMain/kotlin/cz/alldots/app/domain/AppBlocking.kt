package cz.alldots.app.domain

import cz.alldots.app.core.AppBlockingRules
import cz.alldots.app.core.AppBlockingSettings
import cz.alldots.app.core.AppBlockingStats
import cz.alldots.app.core.FailureKind
import kotlin.time.Clock
import kotlin.time.Duration.Companion.minutes
import kotlin.time.ExperimentalTime
import kotlin.time.Instant

/** The App blocking settings and the pauses it records, of the signed-in person. */
interface AppBlockingRepository {
    /** The settings the server holds. */
    suspend fun settings(): RepositoryResult<AppBlockingSettings>

    suspend fun saveSettings(settings: AppBlockingSettings): RepositoryResult<Unit>

    /**
     * Records that a pause before opening [appName], whose stable key is [appKey], began on [day], and answers the id
     * of the pause.
     */
    suspend fun startPause(appName: String, appKey: String, day: CalendarDay): RepositoryResult<String>

    /** Records how long the pause [pauseId] lasted and whether the app was opened after it. */
    suspend fun endPause(pauseId: String, waitedSeconds: Int, openedTarget: Boolean): RepositoryResult<Unit>

    /**
     * The server stamps (ISO instants) of the most recent pauses before the app [appKey] that ended with the app
     * opened, newest first, at most a handful.
     */
    suspend fun recentOpenings(appKey: String): RepositoryResult<List<String>>

    /** What every recorded pause adds up to. */
    suspend fun stats(): RepositoryResult<AppBlockingStats>
}

class LoadAppBlockingSettings(private val repository: AppBlockingRepository) {
    suspend operator fun invoke(): RepositoryResult<AppBlockingSettings> = repository.settings()
}

class LoadAppBlockingStats(private val repository: AppBlockingRepository) {
    suspend operator fun invoke(): RepositoryResult<AppBlockingStats> = repository.stats()
}

/** Writes the settings, refusing a wait outside [AppBlockingRules] before anything is sent. */
class SaveAppBlockingSettings(private val repository: AppBlockingRepository) {
    suspend operator fun invoke(settings: AppBlockingSettings): RepositoryResult<Unit> =
        if (
            AppBlockingRules.isValidWait(settings.waitSeconds) &&
            AppBlockingRules.isValidReturn(settings.returnMinutes)
        ) {
            repository.saveSettings(settings)
        } else {
            RepositoryResult.Failure(FailureKind.INVALID_DATA)
        }
}

/**
 * Records the start of a pause; [day] is `YYYY-MM-DD`. A blank app name, a blank or too long app key, or a day that is
 * no calendar day is refused.
 */
class StartAppBlockingPause(private val repository: AppBlockingRepository) {
    suspend operator fun invoke(appName: String, appKey: String, day: String): RepositoryResult<String> {
        val calendarDay = CalendarDay.parse(day)
        val name = appName.trim()
        val key = appKey.trim()
        val keyFits = key.isNotEmpty() && key.length <= AppBlockingRules.MAX_APP_KEY_LENGTH
        return if (calendarDay == null || name.isEmpty() || !keyFits) {
            RepositoryResult.Failure(FailureKind.INVALID_DATA)
        } else {
            repository.startPause(name, key, calendarDay)
        }
    }
}

/**
 * Whether the person was let through to the app [appKey] within the return window: the server holds a pause for it
 * that ended with the app opened, stamped no more than `returnMinutes` before [nowMillis] (the device clock, epoch milliseconds). The window is off (`false`
 * without asking about pauses) when the settings hold 0. A stamp is read on the server's clock and compared with
 * the device's, so a stamp up to [CLOCK_SKEW_TOLERANCE_MINUTES] ahead of the device still counts and a later one, or
 * one that is no instant, does not.
 */
@OptIn(ExperimentalTime::class)
class WasAppOpenedRecently(
    private val repository: AppBlockingRepository,
    private val nowMillis: () -> Long = { Clock.System.now().toEpochMilliseconds() },
) {
    suspend operator fun invoke(appKey: String): RepositoryResult<Boolean> {
        val key = appKey.trim()
        if (key.isEmpty()) return RepositoryResult.Failure(FailureKind.INVALID_DATA)
        return when (val settings = repository.settings()) {
            is RepositoryResult.Failure -> settings
            is RepositoryResult.Content -> when {
                settings.value.returnMinutes <= 0 -> RepositoryResult.Content(false)
                else -> openedWithin(key, settings.value.returnMinutes)
            }
        }
    }

    private suspend fun openedWithin(key: String, minutes: Int): RepositoryResult<Boolean> =
        when (val openings = repository.recentOpenings(key)) {
            is RepositoryResult.Failure -> openings
            is RepositoryResult.Content -> {
                val current = Instant.fromEpochMilliseconds(nowMillis())
                RepositoryResult.Content(openings.value.any { isWithin(it, current, minutes) })
            }
        }

    private fun isWithin(stamp: String, current: Instant, minutes: Int): Boolean {
        val opened = Instant.parseOrNull(stamp) ?: return false
        val age = current - opened
        return age <= minutes.minutes && age >= -CLOCK_SKEW_TOLERANCE_MINUTES.minutes
    }

    private companion object {
        const val CLOCK_SKEW_TOLERANCE_MINUTES = 2
    }
}

/** Records the end of a pause; a blank id or a wait outside `0..MAX_WAITED_SECONDS` is refused. */
class EndAppBlockingPause(private val repository: AppBlockingRepository) {
    suspend operator fun invoke(pauseId: String, waitedSeconds: Int, openedTarget: Boolean): RepositoryResult<Unit> =
        if (pauseId.isBlank() || waitedSeconds !in 0..AppBlockingRules.MAX_WAITED_SECONDS) {
            RepositoryResult.Failure(FailureKind.INVALID_DATA)
        } else {
            repository.endPause(pauseId, waitedSeconds, openedTarget)
        }
}
