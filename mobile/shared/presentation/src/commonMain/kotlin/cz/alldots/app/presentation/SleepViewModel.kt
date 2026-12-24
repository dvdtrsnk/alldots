package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.EditSleepNight
import cz.alldots.app.domain.EditSleepPlans
import cz.alldots.app.domain.EditSleepSettings
import cz.alldots.app.domain.LoadSleep
import cz.alldots.app.domain.SleepSettingsChange
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow

/**
 * The sleep sheet: the plan overview, one night and the pickers of the overview. [nightDay] is the evening the sheet
 * was opened for; with [startOnNight] the sheet opens on that night, which then is its root view. A plan is edited on
 * a draft ([SleepState.editor]) and a night on its own ([SleepState.nightDraft]): the dial, the days and the alarm
 * change the draft only, and it is written when it is confirmed. A change is written, then the whole overview is read
 * again, because the server moves wake days between plans and resolves the nights. A change of the settings is shown at
 * once and written only by [SleepAction.CommitSettings], or dropped by [SleepAction.DiscardSettings]. While a write
 * runs, a draft that is confirmed, a commit of the settings or of the night and the way back to the plan wait their
 * turn. After [SleepAction.FollowChanges] each event of [changes] reads the overview again. The screen has no effects:
 * the native sheet closes itself.
 */
class SleepViewModel internal constructor(
    nightDay: CalendarDay?,
    startOnNight: Boolean,
    loadSleep: LoadSleep,
    editSettings: EditSleepSettings,
    editPlans: EditSleepPlans,
    editNight: EditSleepNight,
    private val changes: Flow<Unit> = emptyFlow(),
) : ScreenViewModel<SleepState, SleepAction, Nothing>(SleepState()) {
    private val session = SleepSession(
        scope = viewModelScope,
        nightDay = nightDay,
        startOnNight = startOnNight,
        useCases = SleepUseCases(loadSleep, editSettings, editPlans, editNight),
        publishState = { next -> update { next } },
    )

    private var follows = false

    init {
        session.load()
    }

    private fun followChanges() {
        if (follows) return
        follows = true
        reloadOnChanges(changes) { session.reread() }
    }

    private fun endSettings(writes: Boolean) {
        if (writes) session.commitSettings() else session.discardSettings()
    }

    private fun onDraftAction(action: SleepAction.Draft) {
        when (action) {
            is SleepAction.Draft.EditPlan -> session.editPlan(action.planId)
            is SleepAction.Draft.MoveDial -> session.moveDial(action.handle, action.minutes)
            is SleepAction.Draft.ToggleDraftDay -> session.toggleDraftDay(action.day)
            is SleepAction.Draft.SetDraftAlarm -> session.setDraftAlarm(action.on)
            is SleepAction.Draft.ConfirmDraft -> session.confirmDraft(action.newPlanName)
            SleepAction.Draft.DeleteDraftPlan -> session.deleteDraftPlan()
            SleepAction.Draft.DiscardDraft -> session.discardDraft()
            SleepAction.Draft.CommitNight -> session.commitNight()
        }
    }

    private fun onTriggerAction(action: SleepAction.Triggers) {
        when (action) {
            is SleepAction.Triggers.Replace -> session.setShortcutTriggers(action.triggers)
            is SleepAction.Triggers.SetSkipped -> session.setTriggerSkipped(action.triggerId, action.skipped)
        }
    }

    override fun onAction(action: SleepAction) {
        if (isClosed) return
        when (action) {
            SleepAction.Retry -> session.load()
            SleepAction.FollowChanges -> followChanges()
            is SleepAction.Open -> session.open(action.screen)
            SleepAction.Back -> session.back()
            is SleepAction.SetSwitch -> session.setSwitch(action.target, action.on)
            is SleepAction.PickMinutes -> session.pick(action.toChange())
            is SleepAction.PickSound -> session.pick(SleepSettingsChange(alarmSound = action.sound.toDomain()))
            is SleepAction.Draft -> onDraftAction(action)
            is SleepAction.Triggers -> onTriggerAction(action)
            SleepAction.CommitSettings, SleepAction.DiscardSettings ->
                endSettings(writes = action == SleepAction.CommitSettings)
            SleepAction.ResetNight -> session.resetNight()
            SleepAction.DismissSaveFailure -> session.dismissSaveFailure()
        }
    }
}

private fun SleepAction.PickMinutes.toChange(): SleepSettingsChange = when (choice) {
    SleepMinutesChoice.REMINDER_LEAD -> SleepSettingsChange(prepReminderMinutes = minutes)
    SleepMinutesChoice.GOAL -> SleepSettingsChange(goalMinutes = minutes)
}
