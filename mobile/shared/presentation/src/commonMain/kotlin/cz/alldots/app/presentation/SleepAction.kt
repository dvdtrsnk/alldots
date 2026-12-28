package cz.alldots.app.presentation

/** The switches of the overview. The alarm of a plan or a night is a switch of its draft ([SleepAction.SetDraftAlarm]). */
enum class SleepSwitch { ENABLED, MUTE_SEMP, ALARM_SNOOZE, PREP_REMINDER, TURNS_OFF_SLEEP_FOCUS }

/** The part of the snake on the sleep dial that a finger holds: one end of the night, or the whole of it. */
enum class SleepDialHandle { BED, WAKE, WHOLE }

enum class SleepMinutesChoice { REMINDER_LEAD, GOAL }

sealed interface SleepAction {
    data object Retry : SleepAction

    /**
     * Reads the sleep data again after every write of the window from now on, for a page that stays open beside
     * others. What is shown stays until the answer, and what the person is changing stays theirs.
     */
    data object FollowChanges : SleepAction

    /** Goes to [screen]. The night view opens only for a sheet that was opened for a night. */
    data class Open(val screen: SleepScreen) : SleepAction

    /** Goes one view back; the root view stays, the native sheet closes itself. */
    data object Back : SleepAction

    /** Changes a switch of the overview; the change is shown at once and written only by [CommitSettings]. */
    data class SetSwitch(val target: SleepSwitch, val on: Boolean) : SleepAction

    /**
     * Picks a reminder lead or a goal ([minutes]) on the picker that is open, and goes back to the overview; like a
     * switch it is written only by [CommitSettings].
     */
    data class PickMinutes(val choice: SleepMinutesChoice, val minutes: Int) : SleepAction

    /** Picks an alarm sound on the picker that is open, and goes back to the overview. */
    data class PickSound(val sound: SleepAlarmSound) : SleepAction

    /** What the person does to the draft of a plan or a night on the dial; the draft decides what each does. */
    sealed interface Draft : SleepAction {
        /**
         * Opens the editor on the plan [planId], or on a new plan for `null`. The editor is [SleepState.editor] until it
         * is confirmed or discarded. An id no plan has fails as not found.
         */
        data class EditPlan(val planId: String?) : Draft

        /**
         * Moves [handle] of the open draft (the editor, else the night's) to [minutes] after midnight, which snaps to
         * the dial's step and wraps around midnight; the other end of the night follows when the length would leave
         * its range.
         */
        data class MoveDial(val handle: SleepDialHandle, val minutes: Int) : Draft

        /** Switches a weekday (1 for Monday up to 7 for Sunday) of the plan in the editor; another number is refused. */
        data class ToggleDraftDay(val day: Int) : Draft

        /** Sets the alarm of the open draft. */
        data class SetDraftAlarm(val on: Boolean) : Draft

        /**
         * Writes the editor's draft as the plan it edits, or as a new plan named [newPlanName], which the native side
         * writes in its language.
         */
        data class ConfirmDraft(val newPlanName: String) : Draft

        /** Deletes the plan the editor edits, unless it is the last one. */
        data object DeleteDraftPlan : Draft

        /** Closes the editor without writing. */
        data object DiscardDraft : Draft

        /** Writes the night's draft as the exception of the night the sheet is open for. */
        data object CommitNight : Draft
    }

    /** What the person does to the shortcut triggers. */
    sealed interface Triggers : SleepAction {
        /**
         * Replaces the shortcut triggers with [triggers], all of them; like a switch the change is shown at once and
         * written only by [CommitSettings]. A list the settings cannot hold (too many, a repeated id, an offset beyond
         * eight hours, a blank code) is refused as a save failure.
         */
        data class Replace(val triggers: List<SleepTriggerItem>) : Triggers

        /**
         * Turns the shortcut trigger [triggerId] off for the night the sheet is open for ([skipped]), or on again.
         * Unlike a switch of the overview it is written at once, since the night view has no done button of its own.
         */
        data class SetSkipped(val triggerId: String, val skipped: Boolean) : Triggers
    }

    /** Writes the settings the person changed since they were read; nothing is written when none changed. */
    data object CommitSettings : SleepAction

    /** Drops the settings the person changed since they were read, so they show as the server has them. */
    data object DiscardSettings : SleepAction

    data object ResetNight : SleepAction
    data object DismissSaveFailure : SleepAction
}
