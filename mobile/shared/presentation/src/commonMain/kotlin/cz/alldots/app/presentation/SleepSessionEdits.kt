package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.SleepDrafts
import cz.alldots.app.domain.SleepNight
import cz.alldots.app.domain.SleepNightChange
import cz.alldots.app.domain.SleepSettingsChange
import cz.alldots.app.domain.SleepTriggerRules
import cz.alldots.app.domain.applyTo
import cz.alldots.app.domain.differencesFrom

internal fun SleepSession.setSwitch(target: SleepSwitch, on: Boolean) {
    val change = when (target) {
        SleepSwitch.ENABLED -> SleepSettingsChange(enabled = on)
        SleepSwitch.MUTE_SEMP -> SleepSettingsChange(muteSemp = on)
        SleepSwitch.ALARM_SNOOZE -> SleepSettingsChange(alarmSnooze = on)
        SleepSwitch.PREP_REMINDER -> SleepSettingsChange(prepReminder = on)
        SleepSwitch.TURNS_OFF_SLEEP_FOCUS -> SleepSettingsChange(turnsOffSleepFocus = on)
    }
    changeSettings(change)
}

/** Shows [triggers] at once, unless the settings cannot hold them; they are written by [commitSettings]. */
internal fun SleepSession.setShortcutTriggers(triggers: List<SleepTriggerItem>) {
    val domain = triggers.map { it.toDomain() }
    if (SleepTriggerRules.isValid(domain)) {
        changeSettings(SleepSettingsChange(shortcutTriggers = domain))
    } else {
        fail(FailureKind.REJECTED)
    }
}

/** Goes back to the overview and writes the picked value. */
internal fun SleepSession.pick(change: SleepSettingsChange) {
    goTo(SleepScreen.MAIN)
    changeSettings(change)
}

/** Shows the change at once, also while a write runs; it is written by [commitSettings]. */
private fun SleepSession.changeSettings(change: SleepSettingsChange) {
    val current = overview ?: return
    overview = current.copy(settings = change.applyTo(current.settings))
    publish()
}

/**
 * Writes the settings that differ from the server's, and undoes them when the write fails, but not what the person
 * changed after them. While a write runs, it compares again when that write is over, so a commit never writes what the
 * running write already wrote.
 */
internal fun SleepSession.commitSettings() {
    val current = overview ?: return
    val saved = savedSettings ?: return
    if (saving) {
        afterWrite { commitSettings() }
    } else {
        val change = current.settings.differencesFrom(saved)
        if (change != SleepSettingsChange()) {
            write(
                onFailed = {
                    overview = overview?.let { shown ->
                        shown.copy(settings = shown.settings.differencesFrom(current.settings).applyTo(saved))
                    }
                },
                // No longer a change to be written: a write the server refuses later must not go on showing.
                onDone = { _: Unit -> savedSettings = current.settings },
            ) {
                useCases.settings(current.settings, change)
            }
        }
    }
}

internal fun SleepSession.discardSettings() {
    val current = overview ?: return
    val saved = savedSettings ?: return
    overview = current.copy(settings = saved)
    publish()
}

/**
 * Puts the night back to its plan, after the write that runs now. What the person sets while the reset waits or runs
 * stays, as a change of the night the plan gives.
 */
internal fun SleepSession.resetNight() {
    val day = nightDay ?: return
    if (screen != SleepScreen.NIGHT) return
    val before = nightDraft?.current
    write(
        waits = true,
        onDone = { night: SleepNight? ->
            val planned = SleepDrafts.ofNight(night, overview?.plans.orEmpty())
            val later = { edit: SleepDraftEdit? -> edit?.takeIf { it.current != before }?.copy(original = planned) }
            nightDraft = later(nightDraft)
            waitingNight = later(waitingNight)
        },
    ) { useCases.night(day, SleepNightChange(reset = true)) }
}

/** Goes to [target]; the night view opens only for a sheet that was opened for a night. */
internal fun SleepSession.open(target: SleepScreen) {
    if (overview == null) return
    val allowed = target != SleepScreen.NIGHT || nightDay != null
    if (!allowed || saving) return
    goTo(target)
}

internal fun SleepSession.back() {
    val previous = when (screen) {
        rootScreen -> null
        SleepScreen.MAIN -> SleepScreen.NIGHT
        SleepScreen.NIGHT, SleepScreen.REMIND, SleepScreen.SOUND, SleepScreen.GOAL -> SleepScreen.MAIN
    }
    if (previous != null) goTo(previous)
}

/** Runs [action] when the write that runs now is over, in turn with the writes that wait. */
internal fun SleepSession.afterWrite(action: () -> Unit) {
    waiting.addLast(action)
}
