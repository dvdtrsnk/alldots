package cz.alldots.app.domain

/** The alarm sounds the settings offer; the wire names are `morning`, `birds`, `piano` and `vibrateOnly`. */
enum class SleepSound { MORNING, BIRDS, PIANO, VIBRATE_ONLY }

/** The moment of a night a shortcut trigger is counted from. */
enum class SleepTriggerAnchor { BEDTIME, ALARM }

/**
 * What the shortcut of a trigger does: a [CUSTOM] trigger's shortcut is the person's own, a [SLEEP_MODE_ON] one turns
 * the Sleep Focus on.
 */
enum class SleepTriggerKind { CUSTOM, SLEEP_MODE_ON }

/**
 * One notification the person asked for around their bedtime or alarm so that an Apple Shortcut can react to it.
 * [offsetMinutes] is negative before the anchor and positive after it; [code] is the short text the notification
 * carries and the shortcut's trigger filters on.
 */
data class SleepShortcutTrigger(
    val id: String,
    val anchor: SleepTriggerAnchor,
    val offsetMinutes: Int,
    val code: String,
    val kind: SleepTriggerKind,
)

/**
 * The sleep settings item. Which values the goal and the reminder lead time may take is decided by [SleepRules]. The
 * wake fields say whether only a scanned one of [wakeCodes] stops a sleep alarm, [turnsOffSleepFocus] whether the
 * Sleep Focus is turned off when the alarm stops, and [shortcutTriggers] are the notifications posted for Shortcuts.
 */
data class SleepSettings(
    val itemId: String,
    val enabled: Boolean,
    val showInCalendar: Boolean,
    val muteSemp: Boolean,
    val alarmSound: SleepSound,
    val alarmSnooze: Boolean,
    val goalMinutes: Int,
    val prepReminder: Boolean,
    val prepReminderMinutes: Int,
    val wakeRequiresCode: Boolean = false,
    val wakeCodes: List<String> = emptyList(),
    val turnsOffSleepFocus: Boolean = false,
    val shortcutTriggers: List<SleepShortcutTrigger> = emptyList(),
)

/** One sleep plan. [wakeDays] are ISO weekday numbers, 1 for Monday up to 7 for Sunday, of the days you wake up. */
data class SleepPlan(
    val id: String,
    val name: String,
    val wakeDays: Set<Int>,
    val bed: ClockTime,
    val wake: ClockTime,
    val alarm: Boolean,
    val position: Int,
)

/** One planned night as the server resolves it: [night] is the date of the evening the night starts. */
data class SleepNight(
    val night: CalendarDay,
    val planId: String?,
    val planName: String?,
    val bed: ClockTime,
    val wake: ClockTime,
    val alarm: Boolean,
    val changed: Boolean,
    val durationMinutes: Int,
    val skippedTriggerIds: List<String> = emptyList(),
)

/** Everything the sleep sheets read: the settings, the plans in order and, when a night was asked for, that night. */
data class SleepOverview(val settings: SleepSettings, val plans: List<SleepPlan>, val night: SleepNight?)

/** A change of the settings: each field that is not `null` is written. */
data class SleepSettingsChange(
    val enabled: Boolean? = null,
    val showInCalendar: Boolean? = null,
    val muteSemp: Boolean? = null,
    val alarmSound: SleepSound? = null,
    val alarmSnooze: Boolean? = null,
    val goalMinutes: Int? = null,
    val prepReminder: Boolean? = null,
    val prepReminderMinutes: Int? = null,
    val wakeRequiresCode: Boolean? = null,
    val wakeCodes: List<String>? = null,
    val turnsOffSleepFocus: Boolean? = null,
    val shortcutTriggers: List<SleepShortcutTrigger>? = null,
)

/** The settings after this change: the fields it names are replaced. */
fun SleepSettingsChange.applyTo(settings: SleepSettings): SleepSettings = settings.copy(
    enabled = enabled ?: settings.enabled,
    showInCalendar = showInCalendar ?: settings.showInCalendar,
    muteSemp = muteSemp ?: settings.muteSemp,
    alarmSound = alarmSound ?: settings.alarmSound,
    alarmSnooze = alarmSnooze ?: settings.alarmSnooze,
    goalMinutes = goalMinutes ?: settings.goalMinutes,
    prepReminder = prepReminder ?: settings.prepReminder,
    prepReminderMinutes = prepReminderMinutes ?: settings.prepReminderMinutes,
    wakeRequiresCode = wakeRequiresCode ?: settings.wakeRequiresCode,
    wakeCodes = wakeCodes ?: settings.wakeCodes,
    turnsOffSleepFocus = turnsOffSleepFocus ?: settings.turnsOffSleepFocus,
    shortcutTriggers = shortcutTriggers ?: settings.shortcutTriggers,
)

/** The change that turns [base] into these settings: the fields that differ. */
fun SleepSettings.differencesFrom(base: SleepSettings): SleepSettingsChange = SleepSettingsChange(
    enabled = enabled.takeIf { it != base.enabled },
    showInCalendar = showInCalendar.takeIf { it != base.showInCalendar },
    muteSemp = muteSemp.takeIf { it != base.muteSemp },
    alarmSound = alarmSound.takeIf { it != base.alarmSound },
    alarmSnooze = alarmSnooze.takeIf { it != base.alarmSnooze },
    goalMinutes = goalMinutes.takeIf { it != base.goalMinutes },
    prepReminder = prepReminder.takeIf { it != base.prepReminder },
    prepReminderMinutes = prepReminderMinutes.takeIf { it != base.prepReminderMinutes },
    wakeRequiresCode = wakeRequiresCode.takeIf { it != base.wakeRequiresCode },
    wakeCodes = wakeCodes.takeIf { it != base.wakeCodes },
    turnsOffSleepFocus = turnsOffSleepFocus.takeIf { it != base.turnsOffSleepFocus },
    shortcutTriggers = shortcutTriggers.takeIf { it != base.shortcutTriggers },
)

/** A change of one plan: each field that is not `null` is written. */
data class SleepPlanChange(
    val name: String? = null,
    val wakeDays: Set<Int>? = null,
    val bed: ClockTime? = null,
    val wake: ClockTime? = null,
    val alarm: Boolean? = null,
)

/** A plan to create. */
data class NewSleepPlan(
    val name: String,
    val wakeDays: Set<Int>,
    val bed: ClockTime,
    val wake: ClockTime,
    val alarm: Boolean,
    val position: Int,
)

/**
 * A change of the exception of one night: each field that is not `null` is written, and [reset] sets every field
 * back to "follow the plan". [skippedTriggerIds] is the whole list of shortcut triggers turned off for the night; a
 * reset leaves it alone.
 */
data class SleepNightChange(
    val bed: ClockTime? = null,
    val wake: ClockTime? = null,
    val alarm: Boolean? = null,
    val reset: Boolean = false,
    val skippedTriggerIds: List<String>? = null,
)
