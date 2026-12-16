package cz.alldots.app.domain

import cz.alldots.app.core.AppPreferences
import cz.alldots.app.core.AppPreferencesField
import cz.alldots.app.core.DeviceAppPreferences

/** The signed-in person's appearance and layout preferences; a write answers them as the server now holds them. */
interface AppPreferencesRepository {
    suspend fun load(): RepositoryResult<AppPreferences>

    /** Writes only [fields] of [preferences], so a field another device changed meanwhile is left as it is. */
    suspend fun save(preferences: AppPreferences, fields: Set<AppPreferencesField>): RepositoryResult<AppPreferences>
}

/**
 * How a device and the server agree on [AppPreferences]: the person's change on this device wins for the fields they
 * changed since the last agreement, and every other field takes the server's value.
 */
object AppPreferencesRules {

    /** The fields the person changed on this device since it last agreed with the server. */
    fun changed(device: DeviceAppPreferences): Set<AppPreferencesField> =
        AppPreferencesField.entries.filterTo(mutableSetOf()) { device.shown.value(it) != device.agreed.value(it) }

    /**
     * What the device holds once the server answered [server] after the device was read as [read]: the server's values
     * are agreed in every field, and are shown in each field the person did not change while the call was under way.
     * [current] is the device now.
     */
    fun settle(
        read: DeviceAppPreferences,
        current: DeviceAppPreferences,
        server: AppPreferences,
    ): DeviceAppPreferences {
        var shown = current.shown
        for (field in AppPreferencesField.entries) {
            if (current.shown.value(field) == read.shown.value(field)) shown = shown.with(field, server)
        }
        return DeviceAppPreferences(shown = shown, agreed = server)
    }

    private fun AppPreferences.value(field: AppPreferencesField): Any? = when (field) {
        AppPreferencesField.COLOR_SCHEME -> colorScheme
        AppPreferencesField.CALENDAR_HOUR_HEIGHT -> calendarHourHeight
        AppPreferencesField.CALENDAR_MONTH_ROW_HEIGHT -> calendarMonthRowHeight
        AppPreferencesField.SEMP_BUBBLE_SIDE -> sempBubbleSide
        AppPreferencesField.SEMP_BUBBLE_Y -> sempBubbleY
    }

    private fun AppPreferences.with(field: AppPreferencesField, from: AppPreferences): AppPreferences = when (field) {
        AppPreferencesField.COLOR_SCHEME -> copy(colorScheme = from.colorScheme)
        AppPreferencesField.CALENDAR_HOUR_HEIGHT -> copy(calendarHourHeight = from.calendarHourHeight)
        AppPreferencesField.CALENDAR_MONTH_ROW_HEIGHT -> copy(calendarMonthRowHeight = from.calendarMonthRowHeight)
        AppPreferencesField.SEMP_BUBBLE_SIDE -> copy(sempBubbleSide = from.sempBubbleSide)
        AppPreferencesField.SEMP_BUBBLE_Y -> copy(sempBubbleY = from.sempBubbleY)
    }
}
