package cz.alldots.app.presentation

import cz.alldots.app.core.AppColorScheme
import cz.alldots.app.core.AppPreferences
import cz.alldots.app.core.AppPreferencesField
import cz.alldots.app.core.DeviceAppPreferences
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemoryAppPreferencesStorage
import cz.alldots.app.core.SempBubbleSide
import cz.alldots.app.domain.AppPreferencesRepository
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

/** A server that holds [held], and refuses every call while [refuses] is set. */
private class ServerPreferences(var held: AppPreferences = AppPreferences(), var refuses: Boolean = false) :
    AppPreferencesRepository {
    var loads = 0
    val saves = mutableListOf<Set<AppPreferencesField>>()
    var onCall: (() -> Unit)? = null
    var throws: Exception? = null
    var gate: CompletableDeferred<Unit>? = null

    override suspend fun load(): RepositoryResult<AppPreferences> {
        heldBack()?.let { return it }
        loads++
        return answer()
    }

    override suspend fun save(
        preferences: AppPreferences,
        fields: Set<AppPreferencesField>,
    ): RepositoryResult<AppPreferences> {
        heldBack()?.let { return it }
        saves += fields
        if (!refuses) {
            for (field in fields) held = held.with(field, preferences)
        }
        return answer()
    }

    private suspend fun answer(): RepositoryResult<AppPreferences> {
        gate?.await()
        throws?.let { throw it }
        onCall?.invoke()
        return if (refuses) RepositoryResult.Failure(FailureKind.UNAVAILABLE) else RepositoryResult.Content(held)
    }
}

private fun AppPreferences.with(field: AppPreferencesField, from: AppPreferences) = when (field) {
    AppPreferencesField.COLOR_SCHEME -> copy(colorScheme = from.colorScheme)
    AppPreferencesField.CALENDAR_HOUR_HEIGHT -> copy(calendarHourHeight = from.calendarHourHeight)
    AppPreferencesField.CALENDAR_MONTH_ROW_HEIGHT -> copy(calendarMonthRowHeight = from.calendarMonthRowHeight)
    AppPreferencesField.SEMP_BUBBLE_SIDE -> copy(sempBubbleSide = from.sempBubbleSide)
    AppPreferencesField.SEMP_BUBBLE_Y -> copy(sempBubbleY = from.sempBubbleY)
}

@OptIn(ExperimentalCoroutinesApi::class)
class AppPreferencesSyncTest : MainDispatcherTest() {
    private val storage = InMemoryAppPreferencesStorage()
    private val server = ServerPreferences()
    private val sync = AppPreferencesSync(server, storage) { TestDevice.signedIn }

    @Test
    fun aDeviceThatChangedNothingTakesWhatTheServerHolds() = runTest {
        server.held = AppPreferences(AppColorScheme.DARK, 80.0, null, SempBubbleSide.LEFT, 40.0)

        assertEquals(AppPreferencesSyncResult.SYNCED, sync.sync())

        assertEquals(server.held, storage.load().shown)
        assertEquals(server.held, storage.load().agreed)
        assertEquals(emptyList(), server.saves)
        assertEquals(1, server.loads)
    }

    @Test
    fun theFieldsThePersonChangedAreWrittenAndTheOthersTakeTheServersValue() = runTest {
        server.held = AppPreferences(colorScheme = AppColorScheme.LIGHT, sempBubbleSide = SempBubbleSide.LEFT)
        storage.save(DeviceAppPreferences(shown = AppPreferences(calendarHourHeight = 72.0), agreed = AppPreferences()))

        assertEquals(AppPreferencesSyncResult.SYNCED, sync.sync())

        assertEquals(listOf(setOf(AppPreferencesField.CALENDAR_HOUR_HEIGHT)), server.saves)
        assertEquals(0, server.loads)
        val expected = AppPreferences(AppColorScheme.LIGHT, 72.0, null, SempBubbleSide.LEFT, null)
        assertEquals(expected, server.held)
        assertEquals(DeviceAppPreferences(shown = expected, agreed = expected), storage.load())
    }

    @Test
    fun aRefusedCallKeepsTheChangeForTheNextRun() = runTest {
        val changed = DeviceAppPreferences(
            shown = AppPreferences(colorScheme = AppColorScheme.DARK),
            agreed = AppPreferences(),
        )
        storage.save(changed)
        server.refuses = true

        assertEquals(AppPreferencesSyncResult.FAILED, sync.sync())
        assertEquals(changed, storage.load())

        server.refuses = false
        assertEquals(AppPreferencesSyncResult.SYNCED, sync.sync())
        assertEquals(AppColorScheme.DARK, server.held.colorScheme)
        val colorScheme = setOf(AppPreferencesField.COLOR_SCHEME)
        assertEquals(listOf(colorScheme, colorScheme), server.saves)
    }

    @Test
    fun anUnexpectedExceptionIsAFailedRunAndLeavesTheCopyAlone() = runTest {
        val changed = DeviceAppPreferences(shown = AppPreferences(sempBubbleY = 5.0), agreed = AppPreferences())
        storage.save(changed)
        server.throws = IllegalStateException("boom")

        assertEquals(AppPreferencesSyncResult.FAILED, sync.sync())

        assertEquals(changed, storage.load())
    }

    @Test
    fun aChangeMadeWhileTheCallIsUnderWayStaysShownAndGoesOutNextRun() = runTest {
        storage.save(DeviceAppPreferences(shown = AppPreferences(calendarHourHeight = 72.0), agreed = AppPreferences()))
        server.onCall = {
            val now = storage.load()
            storage.save(now.copy(shown = now.shown.copy(colorScheme = AppColorScheme.DARK)))
            server.onCall = null
        }

        assertEquals(AppPreferencesSyncResult.SYNCED, sync.sync())

        assertEquals(AppColorScheme.DARK, storage.load().shown.colorScheme)
        assertEquals(AppColorScheme.SYSTEM, server.held.colorScheme)

        assertEquals(AppPreferencesSyncResult.SYNCED, sync.sync())
        assertEquals(AppColorScheme.DARK, server.held.colorScheme)
        val sent = listOf(setOf(AppPreferencesField.CALENDAR_HOUR_HEIGHT), setOf(AppPreferencesField.COLOR_SCHEME))
        assertEquals(sent, server.saves)
    }

    @Test
    fun aRunAnsweredAfterAnotherPersonSignedInFailsAndKeepsTheirCopy() = runTest {
        for (signedIn in listOf("other", null)) {
            for (shown in listOf(AppPreferences(calendarHourHeight = 72.0), AppPreferences())) {
                TestDevice.signedIn = "me"
                server.held = AppPreferences(colorScheme = AppColorScheme.DARK)
                storage.save(DeviceAppPreferences(shown = shown, agreed = AppPreferences()))
                val theirs = DeviceAppPreferences(shown = AppPreferences(sempBubbleY = 5.0), agreed = AppPreferences())
                server.onCall = {
                    TestDevice.signedIn = signedIn
                    storage.save(theirs)
                }

                assertEquals(AppPreferencesSyncResult.FAILED, sync.sync(), "$signedIn $shown")

                assertEquals(theirs, storage.load(), "$signedIn $shown")
            }
        }
    }

    @Test
    fun aRunThatWaitedForItsTurnSendsNothingForTheNextPerson() = runTest(dispatcher) {
        val first = CompletableDeferred<Unit>()
        server.gate = first
        storage.save(DeviceAppPreferences(shown = AppPreferences(calendarHourHeight = 72.0), agreed = AppPreferences()))
        val runs = List(2) { async { sync.sync() } }
        runCurrent()
        TestDevice.signedIn = "other"
        first.complete(Unit)

        assertEquals(List(2) { AppPreferencesSyncResult.FAILED }, runs.awaitAll())
        assertEquals(1, server.saves.size + server.loads)
        assertEquals(AppPreferences(), storage.load().agreed)
    }

    @Test
    fun cancellationIsRethrownNotCountedAsAFailure() = runTest {
        server.throws = kotlinx.coroutines.CancellationException("stop")

        assertFailsWith<kotlinx.coroutines.CancellationException> { sync.sync() }
    }

    @Test
    fun signingOutForgetsTheCopyOfThePersonWhoWas() = runTest {
        val changed = AppPreferences(colorScheme = AppColorScheme.DARK)
        storage.save(DeviceAppPreferences(shown = changed, agreed = AppPreferences()))

        sync.signedOut()

        assertEquals(DeviceAppPreferences(), storage.load())
    }
}
