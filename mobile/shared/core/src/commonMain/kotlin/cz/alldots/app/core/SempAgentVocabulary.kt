package cz.alldots.app.core

/**
 * When an automatic task of a project's agent runs, for the kinds a person edits in the app. A time of day [at] is
 * `HH:MM` in the time zone of the tenant.
 */
sealed interface SempTaskRule {
    /** Every day at one time. */
    data class DailyTime(val at: String) : SempTaskRule

    /** On some days of the week; [weekdays] are ISO numbers, 1 (Monday) to 7 (Sunday). */
    data class Weekly(val weekdays: List<Int>, val at: String) : SempTaskRule

    /** Once in [days] days. */
    data class EveryDays(val days: Int, val at: String) : SempTaskRule

    /** Again and again, [minutes] apart. */
    data class Interval(val minutes: Int) : SempTaskRule
}

/** A field of an automatic task the server can refuse. */
enum class SempTaskField { NAME, RULE, TASK }

/** What a project's agent may do with a database of a space. [WRITE] includes reading. */
enum class SempDatabaseAccess { NONE, READ, WRITE }

/** How the last reading of a tool server's tools ended; [NEVER] when they were not read yet. */
enum class SempServerSync { OK, ERROR, NEVER }
