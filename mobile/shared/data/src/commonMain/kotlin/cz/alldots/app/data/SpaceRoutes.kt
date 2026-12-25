package cz.alldots.app.data

import io.ktor.http.HttpMethod

/**
 * The families of routes that stay in the personal tenant: the server answers `404` to them in the space form, so a
 * request of a space to one of them is not sent. The calendar routes a space serves are the reminders feed, the
 * timeline, the agenda, the member's feed link and write-through switch, a calendar's cancellation impact and the
 * duplicate of an item. The task routes and the event series routes are served too, the habit of a series and the habits
 * are sent to a space as well, and so are the three routes of an event's page: the page itself, its tasks and its transcripts' action items, and
 * the calendar bindings of an event. The agent of a space's project is served outside these families: its instructions,
 * automatic tasks, runs, tools and databases (`/api/projects`, `/api/heartbeats`, `/api/agent-runs`,
 * `/api/agent-guidance-drift` and `/api/mcp-servers`), some of them to the owner only.
 *
 * Of mail a space serves only the routes of its projects' mail: the list, a conversation and a message's content, the
 * saving of an attachment, the tasks of a conversation and its taking out of a project. The attendance of an event is
 * served too. These are told by method as well as by path.
 */
internal object SpaceRoutes {
    private val personalOnly =
        Regex("^/api/(tasks|events|overview|calendar|mail|accounts|inbox|semp|journal|sleep)(?:[/-]|$)")
    private val served = Regex(
        "^/api/calendar/(reminders|timeline|agenda|feed-link|write-through|calendars/[^/]+/cancellation-impact|" +
            "items/[^/]+/duplicate)$",
    )
    private val servedPage = Regex(
        "^/api/events/(pages/[^/]+|[^/]+/tasks|[^/]+/transcript-action-items|[^/]+/bindings)$",
    )
    private val servedSeries = Regex("^/api/(tasks/|events/series/)")
    private val servedByMethod = listOf(
        // `changes` and `facets` of the personal list have the shape of a conversation's path.
        HttpMethod.Get to "/api/mail/threads(?:/(?!changes$|facets$)[^/]+)?",
        HttpMethod.Get to "/api/mail/messages/[^/]+/content",
        HttpMethod.Post to "/api/mail/messages/[^/]+/attachments/[^/]+/save",
        HttpMethod.Post to "/api/mail/threads/[^/]+/tasks",
        HttpMethod.Delete to "/api/mail/threads/[^/]+/project",
        HttpMethod.Get to "/api/calendar/events/[^/]+/attendance",
        HttpMethod.Post to "/api/calendar/events/[^/]+/attendance/(?:respond|invitees)",
    ).map { (method, pattern) -> method to Regex("^$pattern$") }

    /** Whether a [method] request to [path] (query allowed) may go to a space. */
    fun serves(method: HttpMethod, path: String): Boolean {
        val route = path.substringBefore('?')
        val servedRoute = served.matches(route) || servedPage.matches(route) || servedSeries.containsMatchIn(route)
        val servedMethod = servedByMethod.any { (of, pattern) -> of == method && pattern.matches(route) }
        return servedRoute || servedMethod || !personalOnly.containsMatchIn(route)
    }
}
