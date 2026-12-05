package cz.alldots.app.data

import cz.alldots.app.core.MonthPattern
import cz.alldots.app.core.RepeatFrequency
import cz.alldots.app.core.RepeatRule
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

private const val MONTHS_IN_YEAR = 12

/** The body of `PUT /api/tasks/:id/recurrence` for [rule]: `{mode, rule}` in the server's rule schema. */
internal fun RepeatRule.toRecurrenceBody(): JsonObject = buildJsonObject {
    put("mode", if (afterCompletion && frequency != RepeatFrequency.DATES) "floating" else "fixed")
    put("rule", if (afterCompletion && frequency != RepeatFrequency.DATES) floatingRule() else fixedRule())
}

private fun RepeatRule.floatingRule(): JsonObject = buildJsonObject {
    when (frequency) {
        RepeatFrequency.DAILY -> {
            put("unit", "days")
            put("n", interval)
            if (skipWeekends) put("skipWeekends", true)
        }
        RepeatFrequency.WEEKLY -> {
            put("unit", "weeks")
            put("n", interval)
        }
        RepeatFrequency.MONTHLY, RepeatFrequency.DATES -> {
            put("unit", "months")
            put("n", interval)
        }
        // The server counts a floating year in months.
        RepeatFrequency.YEARLY -> {
            put("unit", "months")
            put("n", interval * MONTHS_IN_YEAR)
        }
    }
    putEnd(this@floatingRule)
}

private fun RepeatRule.fixedRule(): JsonObject = buildJsonObject {
    when (frequency) {
        RepeatFrequency.DAILY -> {
            put("kind", "days")
            if (skipWeekends) put("skipWeekends", true)
        }
        RepeatFrequency.WEEKLY -> {
            put("kind", "weekdays")
            putJsonArray("days") { weekdays.sorted().forEach { add(JsonPrimitive(WEEKDAYS[it - 1])) } }
        }
        RepeatFrequency.MONTHLY -> monthly(this@fixedRule)
        RepeatFrequency.YEARLY -> yearly(this@fixedRule)
        RepeatFrequency.DATES -> {
            put("kind", "dates")
            putJsonArray("dates") { dates.sorted().forEach { add(JsonPrimitive(it)) } }
        }
    }
    if (frequency != RepeatFrequency.DATES) {
        if (interval > 1) put("interval", interval)
        putEnd(this@fixedRule)
    }
}

private fun kotlinx.serialization.json.JsonObjectBuilder.monthly(rule: RepeatRule) {
    when (rule.monthPattern) {
        MonthPattern.DAYS -> {
            put("kind", "monthDates")
            putJsonArray("dates") { rule.monthDays.sortedWith(lastDayLast).forEach { add(JsonPrimitive(it)) } }
            if (rule.skipWeekends) put("skipWeekends", true)
        }
        MonthPattern.WEEKDAY -> {
            put("kind", "nthWeekday")
            put("n", rule.ordinal ?: 1)
            put("weekday", WEEKDAYS[(rule.weekday ?: 1) - 1])
        }
        MonthPattern.WORKDAY -> {
            put("kind", "monthWorkday")
            put("n", if (rule.ordinal == -1) -1 else 1)
        }
    }
}

private fun kotlinx.serialization.json.JsonObjectBuilder.yearly(rule: RepeatRule) {
    val ordinal = rule.ordinal
    if (ordinal != null) {
        put("kind", "yearNthWeekday")
        put("month", rule.month ?: 1)
        put("n", ordinal)
        put("weekday", WEEKDAYS[(rule.weekday ?: 1) - 1])
    } else {
        put("kind", "yearDates")
        put("month", rule.month ?: 1)
        put("day", rule.day ?: 1)
    }
}

private fun kotlinx.serialization.json.JsonObjectBuilder.putEnd(rule: RepeatRule) {
    rule.until?.let { put("until", it) }
    rule.count?.let { put("count", it) }
}

/** Month days in calendar order, the last day (-1) after them. */
private val lastDayLast = compareBy<Int> { if (it == -1) Int.MAX_VALUE else it }

/** The rule of a stored `recurrence` (`{preset, mode, rule}`), or `null` when it has a shape the app cannot read. */
internal fun JsonObject.toRepeatRule(): RepeatRule? {
    val rule = this["rule"] as? JsonObject ?: return null
    return when (text("mode")) {
        "fixed" -> rule.fixedRepeatRule()
        "floating" -> rule.floatingRepeatRule()
        else -> null
    }?.let { it.copy(until = rule.text("until"), count = rule.ruleInt("count")) }
}

private fun JsonObject.floatingRepeatRule(): RepeatRule? {
    val n = ruleInt("n") ?: return null
    val frequency = when (text("unit")) {
        "days" -> RepeatFrequency.DAILY
        "weeks" -> RepeatFrequency.WEEKLY
        "months" -> if (n % MONTHS_IN_YEAR == 0) RepeatFrequency.YEARLY else RepeatFrequency.MONTHLY
        else -> return null
    }
    val interval = if (frequency == RepeatFrequency.YEARLY) n / MONTHS_IN_YEAR else n
    return RepeatRule(frequency, interval, afterCompletion = true, skipWeekends = bool("skipWeekends"))
}

private fun JsonObject.fixedRepeatRule(): RepeatRule? {
    val interval = ruleInt("interval") ?: 1
    return when (text("kind")) {
        "days" -> RepeatRule(RepeatFrequency.DAILY, interval, skipWeekends = bool("skipWeekends"))
        "weekdays" -> RepeatRule(RepeatFrequency.WEEKLY, interval, weekdays = weekdayList("days") ?: return null)
        "monthDates" -> RepeatRule(
            RepeatFrequency.MONTHLY,
            interval,
            monthPattern = MonthPattern.DAYS,
            monthDays = intList("dates") ?: return null,
            skipWeekends = bool("skipWeekends"),
        )
        "nthWeekday" -> RepeatRule(
            RepeatFrequency.MONTHLY,
            interval,
            monthPattern = MonthPattern.WEEKDAY,
            ordinal = ruleInt("n") ?: return null,
            weekday = ruleWeekday(text("weekday")) ?: return null,
        )
        "monthWorkday" -> RepeatRule(
            RepeatFrequency.MONTHLY,
            interval,
            monthPattern = MonthPattern.WORKDAY,
            ordinal = ruleInt("n") ?: return null,
        )
        "yearDates" -> RepeatRule(
            RepeatFrequency.YEARLY,
            interval,
            month = ruleInt("month") ?: return null,
            day = ruleInt("day") ?: return null,
        )
        "yearNthWeekday" -> RepeatRule(
            RepeatFrequency.YEARLY,
            interval,
            month = ruleInt("month") ?: return null,
            ordinal = ruleInt("n") ?: return null,
            weekday = ruleWeekday(text("weekday")) ?: return null,
        )
        "dates" -> RepeatRule(RepeatFrequency.DATES, dates = textList("dates") ?: return null)
        else -> null
    }
}

private fun ruleWeekday(name: String?): Int? = WEEKDAYS.indexOf(name).takeIf { it >= 0 }?.plus(1)

private fun JsonObject.ruleInt(key: String): Int? = (this[key] as? JsonPrimitive)?.intOrNull

private fun JsonObject.bool(key: String): Boolean = (this[key] as? JsonPrimitive)?.booleanOrNull == true

private fun JsonObject.array(key: String): List<JsonElement>? = (this[key] as? JsonArray)?.toList()

private fun JsonObject.intList(key: String): List<Int>? =
    array(key)?.map { (it as? JsonPrimitive)?.intOrNull ?: return null }

private fun JsonObject.textList(key: String): List<String>? =
    array(key)?.map { (it as? JsonPrimitive)?.takeIf { value -> value.isString }?.contentOrNull ?: return null }

private fun JsonObject.weekdayList(key: String): List<Int>? =
    textList(key)?.map { ruleWeekday(it) ?: return null }
