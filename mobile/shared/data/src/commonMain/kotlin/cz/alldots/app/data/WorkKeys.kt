package cz.alldots.app.data

import cz.alldots.app.core.ItemKind

/** The keys of the tasks and events databases and of their properties and relations that the app reads and writes. */
internal object WorkKeys {
    const val TASKS = "tasks"
    const val EVENTS = "events"
    const val PROJECTS = "projects"
    const val PEOPLE = "people"
    const val NAME = "name"
    const val STATUS = "status"
    const val SERIES_ID = "seriesId"
    const val SYSTEM_ACTIVE = "systemActive"
    const val DATE = "date"
    const val OCCURRENCE_DATE = "occurrenceDate"
    const val END_DATE = "endDate"
    const val TIME_FROM = "timeFrom"
    const val TIME_TO = "timeTo"
    const val TIME_ZONE = "timeZone"
    const val FLAGGED = "flagged"
    const val MANUAL_ORDER = "manualOrder"
    const val NOTIFICATIONS = "notifications"
    const val ALARM = "alarm"
    const val DESCRIPTION = "description"
    const val PLACE = "place"
    const val EFFECTIVE_DATE = "effectiveDate"
    const val SINCE = "since"
    const val SINCE_TIME = "sinceTime"
    const val COMPLETED_ON = "completedOn"
    const val RECURRENCE = "recurrence"
    const val RECURRENCE_END = "recurrenceEnd"
    const val COLOR = "color"
    const val TAGS = "tags"
    const val PROJECT = "project"
    const val PARENT = "parent"
    const val FILES = "files"
    const val HOST_EVENTS = "hostEvents"
    const val COMPANY = "company"
    const val CALENDAR = "calendar"
    const val KIND = "kind"
    const val READ_ONLY = "readOnly"
    const val ASSIGNEES = "assignees"
    const val ALERT_MINUTES = "alertMinutes"
    const val TRAVEL_MINUTES = "travelMinutes"
    const val URL = "url"
    const val RESPONSE = "response"
    const val PRIVATE_NOTE = "privateNote"
    const val TIMELINE_VISIBILITY = "timelineVisibility"
    const val CANCELLED = "cancelled"

    fun databaseKey(kind: ItemKind): String = if (kind == ItemKind.TASK) TASKS else EVENTS

    /** The relations a task list expands: the project and the parent task. */
    val listRelations: Map<String, List<String>> = mapOf(PROJECT to emptyList(), PARENT to emptyList())

    /** The relations the Podrobnosti sheet expands. Events have no parent: the server refuses a relation they lack. */
    fun detailRelations(kind: ItemKind): Map<String, List<String>> = when (kind) {
        ItemKind.TASK -> listRelations + mapOf(PEOPLE to emptyList(), FILES to emptyList(), HOST_EVENTS to emptyList())
        ItemKind.EVENT -> mapOf(
            PROJECT to emptyList(),
            PEOPLE to emptyList(),
            FILES to emptyList(),
            COMPANY to emptyList(),
            CALENDAR to listOf(KIND, READ_ONLY),
        )
    }
}
