package cz.alldots.app.data

import cz.alldots.app.core.MonthPattern
import cz.alldots.app.core.RepeatFrequency
import cz.alldots.app.core.RepeatRule
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull

/** A stored rule missing a field its kind needs, or holding one of the wrong type; read as no rule at all. */
private class MalformedRule : IllegalArgumentException("Malformed recurrence rule")

private fun <T : Any> T?.need(): T = this ?: throw MalformedRule()

/** The rule of a stored `recurrence` (`{preset, mode, rule}`), or `null` when it has a shape the app cannot read. */
internal fun JsonObject.toRepeatRule(): RepeatRule? {
    val rule = this["rule"] as? JsonObject
    val parsed = try {
        when (text("mode")) {
            "fixed" -> rule?.fixedRepeatRule()
            "floating" -> rule?.floatingRepeatRule()
            else -> null
        }
    } catch (_: MalformedRule) {
        null
    }
    return parsed?.copy(until = rule?.text("until"), count = rule?.ruleInt("count"))
}

/**
 * The rule of an event's `recurrence`, a fixed rule itself, ending on [until] (the series' `recurrenceEnd`); every
 * weekday once a week reads as every day. `null` for a shape the app cannot read.
 */
internal fun JsonObject.toEventRepeatRule(until: String?): RepeatRule? {
    val rule = try {
        fixedRepeatRule()
    } catch (_: MalformedRule) {
        null
    } ?: return null
    val everyDay = rule.frequency == RepeatFrequency.WEEKLY && rule.interval == 1 && rule.weekdays.toSet().size == DAYS
    return if (everyDay) RepeatRule(RepeatFrequency.DAILY, until = until) else rule.copy(until = until)
}

private const val DAYS = 7

private fun JsonObject.floatingRepeatRule(): RepeatRule {
    val n = ruleInt("n").need()
    val frequency = when (text("unit")) {
        "days" -> RepeatFrequency.DAILY
        "weeks" -> RepeatFrequency.WEEKLY
        "months" -> if (n % MONTHS_IN_YEAR == 0) RepeatFrequency.YEARLY else RepeatFrequency.MONTHLY
        else -> throw MalformedRule()
    }
    val interval = if (frequency == RepeatFrequency.YEARLY) n / MONTHS_IN_YEAR else n
    return RepeatRule(frequency, interval, afterCompletion = true, skipWeekends = bool("skipWeekends"))
}

private fun JsonObject.fixedRepeatRule(): RepeatRule? {
    val interval = ruleInt("interval") ?: 1
    return when (text("kind")) {
        "days" -> RepeatRule(RepeatFrequency.DAILY, interval, skipWeekends = bool("skipWeekends"))
        "weekdays" -> RepeatRule(RepeatFrequency.WEEKLY, interval, weekdays = weekdayList("days"))
        "monthDates" -> RepeatRule(
            RepeatFrequency.MONTHLY,
            interval,
            monthPattern = MonthPattern.DAYS,
            monthDays = intList("dates"),
            skipWeekends = bool("skipWeekends"),
        )
        "nthWeekday" -> RepeatRule(
            RepeatFrequency.MONTHLY,
            interval,
            monthPattern = MonthPattern.WEEKDAY,
            ordinal = ruleInt("n").need(),
            weekday = ruleWeekday(text("weekday")).need(),
        )
        "monthWorkday" -> RepeatRule(
            RepeatFrequency.MONTHLY,
            interval,
            monthPattern = MonthPattern.WORKDAY,
            ordinal = ruleInt("n").need(),
        )
        "yearDates" -> RepeatRule(
            RepeatFrequency.YEARLY,
            interval,
            month = ruleInt("month").need(),
            day = ruleInt("day").need(),
        )
        "yearNthWeekday" -> RepeatRule(
            RepeatFrequency.YEARLY,
            interval,
            month = ruleInt("month").need(),
            ordinal = ruleInt("n").need(),
            weekday = ruleWeekday(text("weekday")).need(),
        )
        "dates" -> RepeatRule(RepeatFrequency.DATES, dates = textList("dates"))
        else -> null
    }
}

private fun ruleWeekday(name: String?): Int? = WEEKDAYS.indexOf(name).takeIf { it >= 0 }?.plus(1)

private fun JsonObject.ruleInt(key: String): Int? = (this[key] as? JsonPrimitive)?.intOrNull

private fun JsonObject.bool(key: String): Boolean = (this[key] as? JsonPrimitive)?.booleanOrNull == true

private fun JsonObject.intList(key: String): List<Int> =
    (this[key] as? JsonArray).need().map { (it as? JsonPrimitive)?.intOrNull.need() }

private fun JsonObject.textList(key: String): List<String> =
    (this[key] as? JsonArray).need().map { element ->
        (element as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull.need()
    }

private fun JsonObject.weekdayList(key: String): List<Int> = textList(key).map { ruleWeekday(it).need() }
