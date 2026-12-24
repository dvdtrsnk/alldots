package cz.alldots.app.data

import cz.alldots.app.core.MonthPattern
import cz.alldots.app.core.RepeatFrequency
import cz.alldots.app.core.RepeatRule
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class RepeatRuleJsonTest {

    private fun json(text: String): JsonObject = Json.parseToJsonElement(text).jsonObject

    /** Each rule is sent as the server's `{mode, rule}`, and the stored recurrence reads back as the same rule. */
    private val cases: List<Pair<RepeatRule, String>> = listOf(
        RepeatRule(RepeatFrequency.DAILY, interval = 4, skipWeekends = true) to
            """{"mode":"fixed","rule":{"kind":"days","skipWeekends":true,"interval":4}}""",
        RepeatRule(RepeatFrequency.WEEKLY, interval = 2, weekdays = listOf(5, 1), count = 6) to
            """{"mode":"fixed","rule":{"kind":"weekdays","days":["mon","fri"],"interval":2,"count":6}}""",
        RepeatRule(RepeatFrequency.MONTHLY, monthDays = listOf(-1, 15), until = "2027-06-30") to
            """{"mode":"fixed","rule":{"kind":"monthDates","dates":[15,-1],"until":"2027-06-30"}}""",
        RepeatRule(RepeatFrequency.MONTHLY, monthPattern = MonthPattern.WEEKDAY, ordinal = -1, weekday = 5) to
            """{"mode":"fixed","rule":{"kind":"nthWeekday","n":-1,"weekday":"fri"}}""",
        RepeatRule(RepeatFrequency.MONTHLY, interval = 3, monthPattern = MonthPattern.WORKDAY, ordinal = 1) to
            """{"mode":"fixed","rule":{"kind":"monthWorkday","n":1,"interval":3}}""",
        RepeatRule(RepeatFrequency.YEARLY, month = 12, day = 24) to
            """{"mode":"fixed","rule":{"kind":"yearDates","month":12,"day":24}}""",
        RepeatRule(RepeatFrequency.YEARLY, month = 11, ordinal = 4, weekday = 4) to
            """{"mode":"fixed","rule":{"kind":"yearNthWeekday","month":11,"n":4,"weekday":"thu"}}""",
        RepeatRule(RepeatFrequency.DATES, dates = listOf("2026-12-24", "2026-12-10")) to
            """{"mode":"fixed","rule":{"kind":"dates","dates":["2026-12-10","2026-12-24"]}}""",
        RepeatRule(RepeatFrequency.DAILY, interval = 2, afterCompletion = true, skipWeekends = true) to
            """{"mode":"floating","rule":{"unit":"days","n":2,"skipWeekends":true}}""",
        RepeatRule(RepeatFrequency.YEARLY, afterCompletion = true, until = "2030-01-01") to
            """{"mode":"floating","rule":{"unit":"months","n":12,"until":"2030-01-01"}}""",
    )

    @Test
    fun eachRuleIsSentInTheServerSchemaAndReadsBackAsTheSameRule() {
        for ((rule, wire) in cases) {
            assertEquals(json(wire), rule.toRecurrenceBody(), "sent $rule")
            val read = json(wire).toRepeatRule()
            val expected = rule.copy(
                weekdays = rule.weekdays.sorted(),
                monthDays = rule.monthDays.sortedBy { if (it == -1) Int.MAX_VALUE else it },
                dates = rule.dates.sorted(),
            )
            assertEquals(expected, read, "read $wire")
        }
    }

    @Test
    fun aFloatingMonthRuleThatIsNotWholeYearsStaysMonthly() {
        val read = json("""{"mode":"floating","rule":{"unit":"months","n":18}}""").toRepeatRule()
        assertEquals(RepeatRule(RepeatFrequency.MONTHLY, interval = 18, afterCompletion = true), read)
    }

    @Test
    fun aRuleTheAppCannotReadIsNull() {
        for (wire in listOf(
            """{"preset":"daily"}""",
            """{"mode":"fixed","rule":{"kind":"lunar"}}""",
            """{"mode":"fixed","rule":{"kind":"weekdays","days":["mon","someday"]}}""",
            """{"mode":"floating","rule":{"unit":"hours","n":1}}""",
            """{"mode":"sometimes","rule":{"kind":"days"}}""",
            """{"mode":"fixed","rule":{"kind":"days","interval":0}}""",
            """{"mode":"fixed","rule":{"kind":"days","interval":2000000000}}""",
            """{"mode":"fixed","rule":{"kind":"days","count":0}}""",
            """{"mode":"fixed","rule":{"kind":"yearDates","month":13,"day":1}}""",
            """{"mode":"fixed","rule":{"kind":"yearDates","month":1,"day":32}}""",
            """{"mode":"fixed","rule":{"kind":"yearNthWeekday","month":0,"n":1,"weekday":"thu"}}""",
            """{"mode":"floating","rule":{"unit":"months","n":-12}}""",
            """{"mode":"fixed","rule":{"kind":"monthDates","dates":[15,0]}}""",
            """{"mode":"fixed","rule":{"kind":"monthDates","dates":[32]}}""",
            """{"mode":"fixed","rule":{"kind":"nthWeekday","n":0,"weekday":"fri"}}""",
            """{"mode":"fixed","rule":{"kind":"monthWorkday","n":6}}""",
        )) {
            assertNull(json(wire).toRepeatRule(), wire)
        }
    }
}
