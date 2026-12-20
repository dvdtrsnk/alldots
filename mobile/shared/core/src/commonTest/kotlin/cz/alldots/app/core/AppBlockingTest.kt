package cz.alldots.app.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class AppBlockingTest {
    @Test fun `a landing page is stored under its lower case key and nothing else names one`() {
        val expected = mapOf(
            "overview" to AppBlockingLandingPage.OVERVIEW,
            "calendar" to AppBlockingLandingPage.CALENDAR,
            "journal" to AppBlockingLandingPage.JOURNAL,
        )
        assertEquals(expected, AppBlockingLandingPage.entries.associateBy { it.wireKey })
        AppBlockingLandingPage.entries.forEach { assertEquals(it, AppBlockingLandingPage.ofWireKey(it.wireKey)) }
        listOf("Overview", "tasks", "").forEach { assertNull(AppBlockingLandingPage.ofWireKey(it), it) }
    }

    @Test fun `the default settings land on the overview and wait fifteen seconds and allow skipping`() {
        assertEquals(AppBlockingSettings(AppBlockingLandingPage.OVERVIEW, 15, 0, true), AppBlockingSettings.DEFAULT)
    }

    @Test fun `a wait is valid from 5 to 300 seconds inclusive`() {
        listOf(5, 6, 15, 299, 300).forEach { assertTrue(AppBlockingRules.isValidWait(it), "$it") }
        listOf(Int.MIN_VALUE, -1, 0, 4, 301, Int.MAX_VALUE).forEach {
            assertFalse(AppBlockingRules.isValidWait(it), "$it")
        }
    }

    @Test fun `a return window is valid from 0 to 720 minutes inclusive`() {
        listOf(0, 1, 719, 720).forEach { assertTrue(AppBlockingRules.isValidReturn(it), "$it") }
        listOf(Int.MIN_VALUE, -1, 721, Int.MAX_VALUE).forEach {
            assertFalse(AppBlockingRules.isValidReturn(it), "$it")
        }
    }

    @Test fun `every return window the settings offer is valid and 0 switches it off`() {
        assertEquals(listOf(0, 1, 2, 3, 5, 10, 15, 30, 60, 120), AppBlockingRules.returnChoices)
        assertTrue(AppBlockingRules.returnChoices.all(AppBlockingRules::isValidReturn))
        assertEquals(0, AppBlockingSettings.DEFAULT.returnMinutes)
    }

    @Test fun `every wait the settings offer is valid`() {
        assertEquals(listOf(10, 15, 30, 60, 120), AppBlockingRules.waitChoices)
        assertTrue(AppBlockingRules.waitChoices.all(AppBlockingRules::isValidWait))
    }
}
