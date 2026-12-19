package cz.alldots.app.data

/**
 * The families of routes that stay in the personal tenant: the server answers `404` to them in the space form, so a
 * request of a space to one of them is not sent. The reminders feed is the one calendar route a space serves.
 */
internal object SpaceRoutes {
    private val personalOnly =
        Regex("^/api/(tasks|events|overview|calendar|mail|accounts|inbox|semp|journal|sleep|habits)(?:[/-]|$)")
    private const val REMINDERS = "/api/calendar/reminders"

    /** Whether a request to [path] (query allowed) may go to a space. */
    fun serves(path: String): Boolean {
        val route = path.substringBefore('?')
        return route == REMINDERS || !personalOnly.containsMatchIn(route)
    }
}
