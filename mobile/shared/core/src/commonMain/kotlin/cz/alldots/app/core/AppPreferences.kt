package cz.alldots.app.core

/** Whether the app is light, dark or follows the system. */
enum class AppColorScheme { SYSTEM, LIGHT, DARK }

/** The side of the screen the Semp bubble rests at. */
enum class SempBubbleSide { LEFT, RIGHT }

/** The preferences of [AppPreferences], to name the ones a write carries. */
enum class AppPreferencesField {
    COLOR_SCHEME,
    CALENDAR_HOUR_HEIGHT,
    CALENDAR_MONTH_ROW_HEIGHT,
    SEMP_BUBBLE_SIDE,
    SEMP_BUBBLE_Y,
}

/**
 * How one person likes the app to look and lay itself out, on every device they sign in on. A size or a position that
 * is `null` was never changed, so the device uses its own default.
 */
data class AppPreferences(
    val colorScheme: AppColorScheme = AppColorScheme.SYSTEM,
    val calendarHourHeight: Double? = null,
    val calendarMonthRowHeight: Double? = null,
    val sempBubbleSide: SempBubbleSide = SempBubbleSide.RIGHT,
    val sempBubbleY: Double? = null,
)

/** What a device holds of [AppPreferences]: what its screens [shown] and what it [agreed] on with the server. */
data class DeviceAppPreferences(
    val shown: AppPreferences = AppPreferences(),
    val agreed: AppPreferences = AppPreferences(),
)

/**
 * Where the device keeps [DeviceAppPreferences] across restarts, where its screens read [DeviceAppPreferences.shown]
 * directly and write what the person changes. The copy belongs to the signed-in person: [clear] forgets it. Every call
 * comes on the main thread.
 */
interface AppPreferencesStorage {
    fun load(): DeviceAppPreferences
    fun save(preferences: DeviceAppPreferences)
    fun clear()
}

/** An [AppPreferencesStorage] that forgets with the process; the default where no store is wired. */
class InMemoryAppPreferencesStorage : AppPreferencesStorage {
    private var held = DeviceAppPreferences()

    override fun load(): DeviceAppPreferences = held

    override fun save(preferences: DeviceAppPreferences) {
        held = preferences
    }

    override fun clear() {
        held = DeviceAppPreferences()
    }
}
