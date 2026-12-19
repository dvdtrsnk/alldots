package cz.alldots.app.data

/**
 * The families of routes that stay in the personal tenant: the server answers `404` to them in the space form, so a
 * request of a space to one of them is not sent. The calendar routes a space serves are the reminders feed, the
 * timeline, the agenda and a calendar's cancellation impact.
 */
internal object SpaceRoutes {
    private val personalOnly =
        Regex("^/api/(tasks|events|overview|calendar|mail|accounts|inbox|semp|journal|sleep|habits)(?:[/-]|$)")
    private val served = Regex(
        "^/api/calendar/(reminders|timeline|agenda|calendars/[^/]+/cancellation-impact)$",
    )

    /** Whether a request to [path] (query allowed) may go to a space. */
    fun serves(path: String): Boolean {
        val route = path.substringBefore('?')
        return served.matches(route) || !personalOnly.containsMatchIn(route)
    }
}
