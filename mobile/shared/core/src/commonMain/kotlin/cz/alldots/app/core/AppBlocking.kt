package cz.alldots.app.core

/** The screen the app opens on while the person pauses before opening another app; [wireKey] is its stored value. */
enum class AppBlockingLandingPage(val wireKey: String) {
    OVERVIEW("overview"),
    CALENDAR("calendar"),
    JOURNAL("journal"),
    ;

    companion object {
        /** The page stored under [wireKey], or `null` for a value that names none. */
        fun ofWireKey(wireKey: String): AppBlockingLandingPage? = entries.firstOrNull { it.wireKey == wireKey }
    }
}

/**
 * What the person chose for App blocking: the page to land on, how long the pause before opening an app lasts, and the
 * return window, the minutes after being let through to an app during which opening that app again skips the pause
 * (0 switches it off), and whether the wait may be skipped, going on to the blocked app before it is over.
 */
data class AppBlockingSettings(
    val landingPage: AppBlockingLandingPage,
    val waitSeconds: Int,
    val returnMinutes: Int,
    val allowSkip: Boolean,
) {
    companion object {
        val DEFAULT = AppBlockingSettings(
            AppBlockingLandingPage.OVERVIEW,
            waitSeconds = 15,
            returnMinutes = 0,
            allowSkip = true,
        )
    }
}

object AppBlockingRules {
    const val MIN_WAIT_SECONDS = 5
    const val MAX_WAIT_SECONDS = 300

    const val MIN_RETURN_MINUTES = 0
    const val MAX_RETURN_MINUTES = 720

    /** The longest an app key can be, which the server accepts as `appKey`. */
    const val MAX_APP_KEY_LENGTH = 200

    /** The longest time one pause can record, which the server accepts as `waitedSeconds`. */
    const val MAX_WAITED_SECONDS = 86_400

    /** The durations the settings offer. */
    val waitChoices: List<Int> = listOf(10, 15, 30, 60, 120)

    /** The return windows the settings offer, in minutes; 0 is off. */
    val returnChoices: List<Int> = listOf(0, 1, 2, 3, 5, 10, 15, 30, 60, 120)

    fun isValidWait(seconds: Int): Boolean = seconds in MIN_WAIT_SECONDS..MAX_WAIT_SECONDS

    fun isValidReturn(minutes: Int): Boolean = minutes in MIN_RETURN_MINUTES..MAX_RETURN_MINUTES
}

/**
 * What the recorded pauses add up to: every pause ([pauses]), those after which the app was never opened ([resisted]),
 * and the seconds those waited ([resistedSeconds]).
 */
data class AppBlockingStats(val pauses: Int, val resisted: Int, val resistedSeconds: Long)
