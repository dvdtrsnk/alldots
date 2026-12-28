package cz.alldots.app.core

/** What an item of the shared Podrobnosti sheet is: a task, or an event of the calendar. */
enum class ItemKind { TASK, EVENT }

/** The state of a task. [MISSED] is set by the server when a repeating task was not done on its day. */
enum class TaskStatus { NOT_DONE, DONE, WONT_DO, MISSED }

/**
 * How a task reminds of itself at its time: not at all, by a notification, or by a system alarm that rings through
 * silent mode and a Focus. It is the task's `notifications` and `alarm` switches together; an alarm without
 * notifications reminds of nothing.
 */
enum class TaskReminder { OFF, NOTIFICATION, ALARM }

/** A member's own answer to an event of a shared space: it is their value of the event's `response`, nobody else's. */
enum class EventResponse { ACCEPTED, TENTATIVE, DECLINED }

/**
 * Whether a member's own day holds an item of a shared space, which overrides the rule that decides it (a task
 * assigned to the member, every event) for that one item; no value means the rule decides.
 */
enum class TimelineVisibility { SHOWN, HIDDEN }

/** How a task repeats: one of the server's presets, or [CUSTOM], a rule the person composed (see [RepeatRule]). */
enum class TaskRepeat { NONE, DAILY, WEEKDAYS, WEEKLY, MONTHLY, YEARLY, CUSTOM }

/** The period a [RepeatRule] counts in; [DATES] is a list of specific days instead. */
enum class RepeatFrequency { DAILY, WEEKLY, MONTHLY, YEARLY, DATES }

/** Which days of the month a monthly [RepeatRule] falls on. */
enum class MonthPattern { DAYS, WEEKDAY, WORKDAY }

/**
 * A repeating task's rule as the person composes it. [afterCompletion] counts the next day from the day the task
 * was done instead of from its own day. Every [interval]-th period repeats. Weekdays are ISO numbers, 1 (Monday) to
 * 7 (Sunday); a month day of -1 and an [ordinal] of -1 are the last one. [monthDays] are the days of a monthly rule
 * with [MonthPattern.DAYS]; [ordinal] and [weekday] the "second Tuesday" of a monthly [MonthPattern.WEEKDAY] or a
 * yearly rule (with [month]); [ordinal] 1 or -1 the first or last workday of a [MonthPattern.WORKDAY] rule. A yearly
 * rule without an [ordinal] falls on [month] and [day]. [dates] are `yyyy-MM-dd`. A series ends on [until] or after
 * [count] occurrences, or never when both are `null`.
 */
data class RepeatRule(
    val frequency: RepeatFrequency,
    val interval: Int = 1,
    val afterCompletion: Boolean = false,
    val weekdays: List<Int> = emptyList(),
    val monthPattern: MonthPattern = MonthPattern.DAYS,
    val monthDays: List<Int> = emptyList(),
    val ordinal: Int? = null,
    val weekday: Int? = null,
    val month: Int? = null,
    val day: Int? = null,
    val dates: List<String> = emptyList(),
    val skipWeekends: Boolean = false,
    val until: String? = null,
    val count: Int? = null,
)

/** How a value of an item is tied to its source: followed, followed once and since changed, or always computed. */
enum class LinkState { INHERITED, BROKEN, DERIVED }

/** The values of an item that can follow another item: the project and the people of a task or an event. */
enum class LinkedValue { PROJECT, PEOPLE }

/** A thing an item points at: a person, a file, an event, a company. [color] is a `#RRGGBB` string when it has one. */
data class EntityRef(val id: String, val title: String, val color: String? = null)

/**
 * A project a task or an event can be tied to. [color] is a `#RRGGBB` string when it has one. [parentId] is the project
 * it is nested under, `null` for a top-level project; [ancestors] are the names above it, the top-level project's first
 * and its own parent's last, empty for a top-level project, so a list can show the path "Parent > Child".
 */
data class ProjectRef(
    val id: String,
    val title: String,
    val color: String? = null,
    val parentId: String? = null,
    val ancestors: List<String> = emptyList(),
    /** The shared space the project lives in; `null` for the person's own tenant. */
    val spaceId: String? = null,
    /** The root of a shared project, which carries the mark; its subprojects do not. */
    val isShared: Boolean = false,
    /** The person can only read the project's tenant. */
    val readOnly: Boolean = false,
    /** The color the calendar draws the events of a shared project in; `null` for a personal one. */
    val eventColor: String? = null,
) {
    /** The names from the top-level project down to this one, itself last. */
    val path: List<String> get() = ancestors + title
}

/** Where a followed value comes from ([sourceTitle]) and, once broken, whether Semp broke it ([brokenBySemp]). */
data class ValueLink(val state: LinkState, val sourceTitle: String? = null, val brokenBySemp: Boolean = false)
