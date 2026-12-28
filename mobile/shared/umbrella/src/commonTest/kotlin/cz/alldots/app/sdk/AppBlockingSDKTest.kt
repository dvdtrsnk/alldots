package cz.alldots.app.sdk

import cz.alldots.app.core.AppBlockingSettings
import cz.alldots.app.core.FailureKind
import cz.alldots.app.presentation.AppBlockingSettingsAction
import cz.alldots.app.presentation.AppBlockingSettingsPhase
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotSame
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class AppBlockingSDKTest {
    private val dispatcher = StandardTestDispatcher()
    @BeforeTest fun installMain() = Dispatchers.setMain(dispatcher)
    @AfterTest fun removeMain() = Dispatchers.resetMain()

    @Test fun `every call returns a new settings ViewModel that its caller owns`() = runTest(dispatcher) {
        val sdk = HomeSDK().appBlocking
        val first = sdk.settingsViewModel()
        val second = sdk.settingsViewModel()
        assertNotSame(first, second)
        first.close()
        assertTrue(first.isClosed)
        assertFalse(second.isClosed)
        second.close()
    }

    @Test fun `without a session the settings fail as unauthorized and a choice is not written`() =
        runTest(dispatcher) {
            val vm = HomeSDK().appBlocking.settingsViewModel()
            runCurrent()
            assertEquals(AppBlockingSettingsPhase.FAILED, vm.state.value.phase)
            assertEquals(FailureKind.UNAUTHORIZED, vm.state.value.failure)

            vm.onAction(AppBlockingSettingsAction.SetWaitSeconds(60))
            runCurrent()

            assertEquals(AppBlockingSettings.DEFAULT, vm.state.value.settings)
            vm.close()
        }

    @Test fun `without a session the headless calls answer values and never throw`() = runTest(dispatcher) {
        val sdk = HomeSDK().appBlocking
        assertFalse(sdk.isEnabled())
        assertEquals(AppBlockingSettings.DEFAULT, sdk.pauseSettings())
        assertTrue(sdk.pauseSettings().allowSkip)
        assertNull(sdk.startPause("Instagram", "com.burbn.instagram", "2026-12-18"))
        assertFalse(sdk.endPause("pause1", 10, openedTarget = false))
        assertFalse(sdk.wasOpenedRecently("com.burbn.instagram"))
    }

    @Test fun `an invalid pause is not recorded`() = runTest(dispatcher) {
        val sdk = HomeSDK().appBlocking
        assertNull(sdk.startPause("", "k", "2026-12-18"))
        assertNull(sdk.startPause("Instagram", "k", "tomorrow"))
        assertNull(sdk.startPause("Instagram", " ", "2026-12-18"))
        assertFalse(sdk.endPause("pause1", -1, openedTarget = true))
    }
}
