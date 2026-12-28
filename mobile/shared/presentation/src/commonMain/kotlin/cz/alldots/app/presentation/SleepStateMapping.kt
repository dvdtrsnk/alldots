package cz.alldots.app.presentation

import cz.alldots.app.domain.SleepNight
import cz.alldots.app.domain.SleepPlan
import cz.alldots.app.domain.SleepRules
import cz.alldots.app.domain.SleepSettings
import cz.alldots.app.domain.SleepShortcutTrigger
import cz.alldots.app.domain.SleepSound
import cz.alldots.app.domain.SleepTriggerAnchor
import cz.alldots.app.domain.SleepTriggerKind

internal fun SleepPlan.toItem(): SleepPlanItem = SleepPlanItem(
    id = id,
    name = name,
    wakeDays = wakeDays.sorted(),
    bedMinutes = bed.minutes,
    wakeMinutes = wake.minutes,
    durationMinutes = SleepRules.durationMinutes(bed, wake),
    alarm = alarm,
)

internal fun SleepNight.toItem(settings: SleepSettings): SleepNightItem = SleepNightItem(
    night = night.toString(),
    planName = planName,
    bedMinutes = bed.minutes,
    wakeMinutes = wake.minutes,
    durationMinutes = durationMinutes,
    alarm = alarm,
    changed = changed,
    reminderMinutes = if (settings.prepReminder) {
        SleepRules.reminderTime(bed, settings.prepReminderMinutes).minutes
    } else {
        null
    },
    skippedTriggerIds = skippedTriggerIds,
)

internal fun SleepSound.toPresentation(): SleepAlarmSound = when (this) {
    SleepSound.MORNING -> SleepAlarmSound.MORNING
    SleepSound.BIRDS -> SleepAlarmSound.BIRDS
    SleepSound.PIANO -> SleepAlarmSound.PIANO
    SleepSound.VIBRATE_ONLY -> SleepAlarmSound.VIBRATE_ONLY
}

internal fun SleepAlarmSound.toDomain(): SleepSound = when (this) {
    SleepAlarmSound.MORNING -> SleepSound.MORNING
    SleepAlarmSound.BIRDS -> SleepSound.BIRDS
    SleepAlarmSound.PIANO -> SleepSound.PIANO
    SleepAlarmSound.VIBRATE_ONLY -> SleepSound.VIBRATE_ONLY
}

internal fun SleepShortcutTrigger.toItem(): SleepTriggerItem = SleepTriggerItem(
    id = id,
    moment = when (anchor) {
        SleepTriggerAnchor.BEDTIME -> SleepTriggerMoment.BEDTIME
        SleepTriggerAnchor.ALARM -> SleepTriggerMoment.ALARM
    },
    offsetMinutes = offsetMinutes,
    code = code,
    type = when (kind) {
        SleepTriggerKind.CUSTOM -> SleepTriggerType.CUSTOM
        SleepTriggerKind.SLEEP_MODE_ON -> SleepTriggerType.SLEEP_MODE_ON
    },
)

internal fun SleepTriggerItem.toDomain(): SleepShortcutTrigger = SleepShortcutTrigger(
    id = id,
    anchor = when (moment) {
        SleepTriggerMoment.BEDTIME -> SleepTriggerAnchor.BEDTIME
        SleepTriggerMoment.ALARM -> SleepTriggerAnchor.ALARM
    },
    offsetMinutes = offsetMinutes,
    code = code,
    kind = when (type) {
        SleepTriggerType.CUSTOM -> SleepTriggerKind.CUSTOM
        SleepTriggerType.SLEEP_MODE_ON -> SleepTriggerKind.SLEEP_MODE_ON
    },
)
