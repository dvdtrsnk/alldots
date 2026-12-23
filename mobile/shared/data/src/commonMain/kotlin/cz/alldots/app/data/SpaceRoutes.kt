package cz.alldots.app.data

/**
 * The families of routes that stay in the personal tenant: the server answers `404` to them in the space form, so a
 * request of a space to one of them is not sent. The calendar routes a space serves are the reminders feed, the
 * timeline, the agenda, the member's feed link and write-through switch, a calendar's cancellation impact and the
 * duplicate of an item. The task routes (the habit of a series excepted) and the event series routes are served too,
 * and so are the three routes of an event's page: the page itself, its tasks and its transcripts' action items, and
 * the calendar bindings of an event. The agent of a space's project is served outside these families: its instructions,
 * automatic tasks, runs, tools and databases (`/api/projects`, `/api/heartbeats`, `/api/agent-runs`,
 * `/api/agent-guidance-drift` and `/api/mcp-servers`), some of them to the owner only.
 */
internal object SpaceRoutes {
    private val personalOnly =
        Regex("^/api/(tasks|events|overview|calendar|mail|accounts|inbox|semp|journal|sleep|habits)(?:[/-]|$)")
    private val served = Regex(
        "^/api/calendar/(reminders|timeline|agenda|feed-link|write-through|calendars/[^/]+/cancellation-impact|" +
            "items/[^/]+/duplicate)$",
    )
    private val servedPage = Regex(
        "^/api/events/(pages/[^/]+|[^/]+/tasks|[^/]+/transcript-action-items|[^/]+/bindings)$",
    )
    private val servedSeries = Regex("^/api/(tasks/|events/series/)")
    private val habit = Regex("^/api/tasks/series/[^/]+/habit$")

    /** Whether a request to [path] (query allowed) may go to a space. */
    fun serves(path: String): Boolean {
        val route = path.substringBefore('?')
        val servedFamily = servedSeries.containsMatchIn(route) && !habit.matches(route)
        val servedRoute = served.matches(route) || servedPage.matches(route) || servedFamily
        return servedRoute || !personalOnly.containsMatchIn(route)
    }
}
