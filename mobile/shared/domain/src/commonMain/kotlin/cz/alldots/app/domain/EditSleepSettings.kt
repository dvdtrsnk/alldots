package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.WakeSettings

/**
 * Writes a change of the sleep settings, after checking that the goal, the reminder lead, the wake codes and the
 * shortcut triggers are values it accepts.
 */
class EditSleepSettings(private val repository: SleepRepository) {
    suspend operator fun invoke(settings: SleepSettings, change: SleepSettingsChange): RepositoryResult<Unit> =
        if (change.isAcceptable()) {
            repository.updateSettings(settings.itemId, change)
        } else {
            RepositoryResult.Failure(FailureKind.REJECTED)
        }
}

private fun SleepSettingsChange.isAcceptable(): Boolean = listOf(
    goalMinutes == null || goalMinutes in SleepRules.GOALS,
    prepReminderMinutes == null || prepReminderMinutes in SleepRules.REMINDER_LEADS,
    wakeCodes == null || WakeCodes.isStorable(wakeCodes),
    shortcutTriggers == null || SleepTriggerRules.isValid(shortcutTriggers),
).all { it }

/**
 * Writes the wake settings (whether a scanned code stops a sleep alarm, and the codes) into the sleep settings the
 * server holds, so they follow the person to every device. Nothing is written when the server already has them.
 */
class EditWakeSettings(private val repository: SleepRepository, private val edit: EditSleepSettings) {
    suspend operator fun invoke(wake: WakeSettings): RepositoryResult<Unit> =
        when (val read = repository.overview(null)) {
            is RepositoryResult.Failure -> read
            is RepositoryResult.Content -> {
                val settings = read.value.settings
                val wanted = settings.copy(
                    wakeRequiresCode = wake.requiresCode,
                    wakeCodes = WakeCodes.normalize(wake.codes),
                )
                val change = wanted.differencesFrom(settings)
                if (change == SleepSettingsChange()) RepositoryResult.Content(Unit) else edit(settings, change)
            }
        }
}
