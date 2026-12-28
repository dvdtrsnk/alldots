package cz.alldots.app.domain

import cz.alldots.app.core.AppColorScheme
import cz.alldots.app.core.AppPreferences
import cz.alldots.app.core.AppPreferencesField
import cz.alldots.app.core.DeviceAppPreferences
import cz.alldots.app.core.SempBubbleSide
import kotlin.test.Test
import kotlin.test.assertEquals

class AppPreferencesRulesTest {

    @Test
    fun aDeviceThatChangedNothingHasNoChangedField() {
        val same = AppPreferences(colorScheme = AppColorScheme.DARK, calendarHourHeight = 80.0)

        assertEquals(emptySet(), AppPreferencesRules.changed(DeviceAppPreferences(shown = same, agreed = same)))
    }

    @Test
    fun everyFieldTheDeviceShowsDifferentlyFromTheAgreementIsChanged() {
        val cases = mapOf(
            AppPreferencesField.COLOR_SCHEME to AppPreferences(colorScheme = AppColorScheme.LIGHT),
            AppPreferencesField.CALENDAR_HOUR_HEIGHT to AppPreferences(calendarHourHeight = 70.0),
            AppPreferencesField.CALENDAR_MONTH_ROW_HEIGHT to AppPreferences(calendarMonthRowHeight = 99.0),
            AppPreferencesField.SEMP_BUBBLE_SIDE to AppPreferences(sempBubbleSide = SempBubbleSide.LEFT),
            AppPreferencesField.SEMP_BUBBLE_Y to AppPreferences(sempBubbleY = 12.0),
        )

        for ((field, shown) in cases) {
            val changed = AppPreferencesRules.changed(DeviceAppPreferences(shown = shown, agreed = AppPreferences()))
            assertEquals(setOf(field), changed, field.name)
        }
    }

    @Test
    fun aSizeThatReturnedToTheDefaultIsAChangeToo() {
        val device = DeviceAppPreferences(
            shown = AppPreferences(calendarHourHeight = null),
            agreed = AppPreferences(calendarHourHeight = 80.0),
        )

        assertEquals(setOf(AppPreferencesField.CALENDAR_HOUR_HEIGHT), AppPreferencesRules.changed(device))
    }

    @Test
    fun settlingAgreesOnTheServersValuesAndShowsThemWhereThePersonChangedNothingMeanwhile() {
        val read = DeviceAppPreferences(
            shown = AppPreferences(colorScheme = AppColorScheme.DARK),
            agreed = AppPreferences(colorScheme = AppColorScheme.DARK),
        )
        val server = AppPreferences(
            colorScheme = AppColorScheme.LIGHT,
            calendarHourHeight = 90.0,
            sempBubbleSide = SempBubbleSide.LEFT,
        )

        val settled = AppPreferencesRules.settle(read, current = read, server = server)

        assertEquals(DeviceAppPreferences(shown = server, agreed = server), settled)
    }

    @Test
    fun aFieldThePersonChangedWhileTheCallWasUnderWayStaysShownAndIsStillAChange() {
        val read = DeviceAppPreferences(shown = AppPreferences(), agreed = AppPreferences())
        val current = DeviceAppPreferences(
            shown = AppPreferences(colorScheme = AppColorScheme.DARK),
            agreed = AppPreferences(),
        )
        val server = AppPreferences(colorScheme = AppColorScheme.LIGHT, sempBubbleY = 40.0)

        val settled = AppPreferencesRules.settle(read, current, server)

        assertEquals(AppColorScheme.DARK, settled.shown.colorScheme)
        assertEquals(40.0, settled.shown.sempBubbleY)
        assertEquals(server, settled.agreed)
        assertEquals(setOf(AppPreferencesField.COLOR_SCHEME), AppPreferencesRules.changed(settled))
    }

    @Test
    fun theValueTheDeviceSentIsTheOneItAgreesOnWhenTheServerAnswersWithIt() {
        val sent = AppPreferences(colorScheme = AppColorScheme.DARK, calendarHourHeight = 72.0)
        val read = DeviceAppPreferences(shown = sent, agreed = AppPreferences())

        val settled = AppPreferencesRules.settle(read, current = read, server = sent)

        assertEquals(emptySet(), AppPreferencesRules.changed(settled))
        assertEquals(sent, settled.shown)
    }
}
