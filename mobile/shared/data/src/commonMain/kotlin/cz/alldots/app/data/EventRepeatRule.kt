package cz.alldots.app.data

import cz.alldots.app.core.RepeatFrequency
import cz.alldots.app.core.RepeatRule
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private const val DAYS_IN_WEEK = 7

/**
 * The rule of an event's `recurrence`, which is a fixed rule itself, ending on [until] (the series' `recurrenceEnd`);
 * every weekday once a week reads as every day. `null` for a shape the app cannot read.
 */
internal fun JsonObject.toEventRepeatRule(until: String?): RepeatRule? {
    val rule = JsonObject(mapOf("mode" to JsonPrimitive("fixed"), "rule" to this)).toRepeatRule() ?: return null
    val everyDay = rule.frequency == RepeatFrequency.WEEKLY && rule.interval == 1 &&
        rule.weekdays.toSet().size == DAYS_IN_WEEK
    return if (everyDay) RepeatRule(RepeatFrequency.DAILY, until = until) else rule.copy(until = until)
}
