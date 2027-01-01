package cz.alldots.app.presentation

import androidx.lifecycle.ViewModelStore
import cz.alldots.app.core.DeviceAlarmAuthorization
import cz.alldots.app.core.DeviceAlarmFailure
import cz.alldots.app.core.DeviceAlarmScheduling
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySleepAlarmLedger
import cz.alldots.app.core.InMemoryWakeStorage
import cz.alldots.app.core.WakeSettings
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.EditSleepSettings
import cz.alldots.app.domain.EditWakeSettings
import cz.alldots.app.domain.LoadSleepAlarmNights
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SleepNight
import cz.alldots.app.domain.SleepSettingsChange
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.datetime.Instant
import kotlinx.datetime.TimeZone
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val TODAY_FOR_SETTINGS = CalendarDay(2026, 11, 25)

private fun ringingNight() =
    SleepNight(TODAY_FOR_SETTINGS, "p1", "Weekdays", sleepClock("23:00"), sleepClock("06:45"), true, false, 465)

@OptIn(ExperimentalCoroutinesApi::class)
class WakeSettingsViewModelTest : MainDispatcherTest() {
    private val device = ScriptedAlarms()
    private val storage = InMemoryWakeStorage()
    private val wake = WakeMissions(storage, device)
    private val repository = FakeSleepRepository(
        sleepContent(),
        nightsAnswer = RepositoryResult.Content(listOf(ringingNight())),
        keepsSettingsWrites = true,
    )

    private val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 4)

    private fun viewModel(repository: FakeSleepRepository = this.repository) = WakeSettingsViewModel(
        wake,
        SleepAlarmSync(
            LoadSleepAlarmNights(repository),
            device,
            InMemorySleepAlarmLedger(),
            wake,
            now = { Instant.parse("2026-11-25T08:30:00Z") },
            zone = { TimeZone.of("Europe/Prague") },
        ),
        EditWakeSettings(repository, EditSleepSettings(repository)),
        changes,
        signedIn = { TestDevice.signedIn },
    )

    @Test fun `the settings the device holds are the first state`() = runTest(dispatcher) {
        wake.changeSettings { WakeSettings(requiresCode = true, codes = listOf("123")) }

        val vm = viewModel()

        assertEquals(WakeSettingsState(true, listOf("123"), WakeMode.ACTIVE, null), vm.state.value)
        vm.close()
    }

    @Test fun `a device without alarms reads the codes of the server before one is added to them`() =
        runTest(dispatcher) {
            device.authorization = DeviceAlarmAuthorization.UNSUPPORTED
            wake.changeSettings { WakeSettings(requiresCode = false, codes = listOf("somebody else's")) }
            val stored = sleepSettings().copy(wakeRequiresCode = true, wakeCodes = listOf("1", "2"))
            val repository = FakeSleepRepository(
                sleepContent(sleepOverview(settings = stored)),
                keepsSettingsWrites = true,
            )
            val vm = viewModel(repository)
            assertFalse(vm.state.value.loaded)

            vm.onAction(WakeSettingsAction.Load)
            runCurrent()
            assertEquals(WakeSettingsState(true, listOf("1", "2"), WakeMode.ACTIVE, null, true), vm.state.value)

            vm.onAction(WakeSettingsAction.AddCode("3"))
            assertTrue(vm.state.value.saving)
            runCurrent()
            assertFalse(vm.state.value.saving)
            assertEquals(listOf("1", "2", "3"), repository.settingsWrites.single().wakeCodes)
            assertTrue(vm.state.value.loaded)
            vm.close()
        }

    @Test fun `it saves until the settings are written and the alarms follow them`() = runTest(dispatcher) {
        val write = CompletableDeferred<Unit>()
        val sync = CompletableDeferred<Unit>()
        val vm = viewModel()
        repository.gate = write
        device.held = sync
        vm.onAction(WakeSettingsAction.AddCode("123"))
        runCurrent()
        assertEquals(0, device.heldReads)
        assertTrue(vm.state.value.saving)

        repository.gate = null
        write.complete(Unit)
        runCurrent()
        assertEquals(1, repository.settingsWrites.size)
        assertEquals(1, device.heldReads)
        assertTrue(vm.state.value.saving)

        device.held = null
        sync.complete(Unit)
        runCurrent()
        assertFalse(vm.state.value.saving)
        vm.close()
    }

    @Test fun `no change is taken before the settings asked for have been read`() = runTest(dispatcher) {
        device.authorization = DeviceAlarmAuthorization.UNSUPPORTED
        wake.changeSettings { WakeSettings(requiresCode = false, codes = listOf("somebody else's")) }
        val changes = listOf(
            WakeSettingsAction.SetRequiresCode(true),
            WakeSettingsAction.AddCode("3"),
            WakeSettingsAction.RemoveCode("somebody else's"),
        )
        val gate = CompletableDeferred<Unit>()
        val repository = FakeSleepRepository(sleepUnavailable(), sleepContent(), gate = gate)
        val vm = viewModel(repository)
        vm.onAction(WakeSettingsAction.Load)
        runCurrent()
        changes.forEach(vm::onAction)
        gate.complete(Unit)
        runCurrent()
        assertFalse(vm.state.value.loaded)
        vm.onAction(WakeSettingsAction.DismissFailure)
        changes.forEach(vm::onAction)
        runCurrent()
        assertEquals(WakeSettingsFailure.READ_FAILED, vm.state.value.failure)
        assertEquals(emptyList(), repository.settingsWrites)
        assertEquals(listOf("somebody else's"), wake.settings.value.codes)

        vm.onAction(WakeSettingsAction.Load)
        runCurrent()
        vm.onAction(WakeSettingsAction.AddCode("3"))
        runCurrent()
        assertEquals(listOf("3"), repository.settingsWrites.single().wakeCodes)
        vm.close()
    }

    @Test fun `a read that a change stopped runs after the write also when that is refused`() = runTest(dispatcher) {
        device.authorization = DeviceAlarmAuthorization.UNSUPPORTED
        val told = sleepContent(sleepOverview(settings = sleepSettings().copy(wakeCodes = listOf("1"))))
        val repository = FakeSleepRepository(sleepContent(), told, writeAnswer = sleepUnavailable())
        val vm = viewModel(repository)
        vm.onAction(WakeSettingsAction.Load)
        runCurrent()
        val read = CompletableDeferred<Unit>()
        repository.gate = read
        changes.emit(Unit)
        runCurrent()
        vm.onAction(WakeSettingsAction.AddCode("3"))
        assertTrue(vm.state.value.saving)
        read.complete(Unit)
        runCurrent()

        assertFalse(vm.state.value.saving)
        assertEquals(WakeSettingsFailure.SAVE_FAILED, vm.state.value.failure)
        assertEquals(listOf("1"), vm.state.value.codes)
        vm.close()
    }

    @Test fun `codes the server tells behind the kept answer are shown before one is added to them`() =
        runTest(dispatcher) {
            device.authorization = DeviceAlarmAuthorization.UNSUPPORTED
            val kept = sleepContent()
            val fresh = sleepContent(
                sleepOverview(settings = sleepSettings().copy(wakeRequiresCode = true, wakeCodes = listOf("1", "2"))),
            )
            val repository = FakeSleepRepository(kept, fresh, keepsSettingsWrites = true)
            val vm = viewModel(repository)
            vm.onAction(WakeSettingsAction.Load)
            runCurrent()
            assertEquals(emptyList(), vm.state.value.codes)

            changes.emit(Unit)
            runCurrent()
            assertEquals(listOf("1", "2"), vm.state.value.codes)

            vm.onAction(WakeSettingsAction.AddCode("3"))
            changes.emit(Unit)
            runCurrent()
            assertEquals(listOf("1", "2", "3"), repository.settingsWrites.single().wakeCodes)
            assertEquals(listOf("1", "2", "3"), vm.state.value.codes)
            vm.close()
        }

    @Test fun `a screen that never asked for the server's settings does not follow the changes`() =
        runTest(dispatcher) {
            val vm = viewModel()
            changes.emit(Unit)
            runCurrent()
            assertEquals(0, repository.overviewCalls)
            vm.close()
        }

    @Test fun `settings that could not be read are not loaded and a later read recovers`() = runTest(dispatcher) {
        device.authorization = DeviceAlarmAuthorization.UNSUPPORTED
        val vm = viewModel(FakeSleepRepository(sleepUnavailable(), sleepContent()))
        vm.onAction(WakeSettingsAction.Load)
        runCurrent()
        assertFalse(vm.state.value.loaded)
        assertEquals(WakeSettingsFailure.READ_FAILED, vm.state.value.failure)

        vm.onAction(WakeSettingsAction.Load)
        runCurrent()
        assertTrue(vm.state.value.loaded)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `the mode says what an alarm needs`() = runTest(dispatcher) {
        val vm = viewModel()
        assertEquals(WakeMode.OFF, vm.state.value.mode)

        vm.onAction(WakeSettingsAction.SetRequiresCode(true))
        runCurrent()
        assertEquals(WakeMode.NEEDS_CODE, vm.state.value.mode)

        vm.onAction(WakeSettingsAction.AddCode("123"))
        runCurrent()
        assertEquals(WakeMode.ACTIVE, vm.state.value.mode)

        vm.onAction(WakeSettingsAction.SetRequiresCode(false))
        runCurrent()
        assertEquals(WakeMode.OFF, vm.state.value.mode)
        assertEquals(listOf("123"), vm.state.value.codes, "the codes stay while the switch is off")
        vm.close()
    }

    @Test fun `a change is kept at once and the alarms follow it`() = runTest(dispatcher) {
        val vm = viewModel()

        vm.onAction(WakeSettingsAction.SetRequiresCode(true))
        vm.onAction(WakeSettingsAction.AddCode("  123 "))
        assertEquals(WakeSettings(true, listOf("123")), storage.loadSettings())
        runCurrent()

        assertEquals(listOf(true), device.opensWakeGuard.take(1))
        assertEquals("sleep:2026-11-26T05:45:00Z", wake.missions.value.single().key)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `a change is written to the server with the sleep settings`() = runTest(dispatcher) {
        val vm = viewModel()

        vm.onAction(WakeSettingsAction.SetRequiresCode(true))
        vm.onAction(WakeSettingsAction.AddCode(" 123 "))
        runCurrent()

        val written = repository.settingsWrites
        assertEquals(
            listOf(SleepSettingsChange(wakeRequiresCode = true, wakeCodes = listOf("123"))),
            written,
            "both changes were made before the write began, so they are written together",
        )
        assertEquals(WakeSettings(true, listOf("123")), wake.settings.value)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `changes made while a write runs are written after it`() = runTest(dispatcher) {
        val gated = FakeSleepRepository(
            sleepContent(),
            nightsAnswer = RepositoryResult.Content(listOf(ringingNight())),
            keepsSettingsWrites = true,
            gate = CompletableDeferred(),
        )
        val vm = viewModel(gated)
        vm.onAction(WakeSettingsAction.SetRequiresCode(true))
        runCurrent()

        vm.onAction(WakeSettingsAction.AddCode("1"))
        vm.onAction(WakeSettingsAction.AddCode("2"))
        gated.gate?.complete(Unit)
        runCurrent()

        assertEquals(
            listOf(
                SleepSettingsChange(wakeRequiresCode = true),
                SleepSettingsChange(wakeCodes = listOf("1", "2")),
            ),
            gated.settingsWrites,
        )
        assertEquals(WakeSettings(true, listOf("1", "2")), wake.settings.value)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `a change made while the alarms follow the last write is written and kept`() = runTest(dispatcher) {
        val vm = viewModel()
        val alarmsRead = CompletableDeferred<Unit>()
        device.held = alarmsRead
        vm.onAction(WakeSettingsAction.SetRequiresCode(true))
        runCurrent()
        assertEquals(1, device.heldReads, "the alarms are being brought in step with the first write")

        vm.onAction(WakeSettingsAction.AddCode("123"))
        device.held = null
        alarmsRead.complete(Unit)
        runCurrent()

        assertEquals(
            listOf(
                SleepSettingsChange(wakeRequiresCode = true),
                SleepSettingsChange(wakeCodes = listOf("123")),
            ),
            repository.settingsWrites,
        )
        assertEquals(WakeSettings(true, listOf("123")), wake.settings.value)
        assertEquals(listOf("123"), vm.state.value.codes)
        assertEquals("sleep:2026-11-26T05:45:00Z", wake.missions.value.single().key)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `a write the server refuses takes the change back and says so`() = runTest(dispatcher) {
        val refused = mapOf(
            "the write is refused" to FakeSleepRepository(
                sleepContent(sleepOverview(settings = sleepSettings().copy(wakeCodes = listOf("kept")))),
                writeAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE),
            ),
            "the settings cannot be read" to FakeSleepRepository(sleepUnavailable()),
        )
        for ((reason, server) in refused) {
            wake.changeSettings { WakeSettings(false, listOf("kept")) }
            val vm = viewModel(server)
            val nightReads = server.nightRanges.size

            vm.onAction(WakeSettingsAction.SetRequiresCode(true))
            vm.onAction(WakeSettingsAction.AddCode("123"))
            assertTrue(vm.state.value.requiresCode, "$reason: the change shows at once")
            runCurrent()

            assertEquals(WakeSettingsFailure.SAVE_FAILED, vm.state.value.failure, reason)
            assertEquals(WakeSettings(false, listOf("kept")), wake.settings.value, reason)
            assertEquals(WakeSettings(false, listOf("kept")), storage.loadSettings(), reason)
            val restored = WakeSettingsState(false, listOf("kept"), WakeMode.OFF, WakeSettingsFailure.SAVE_FAILED)
            assertEquals(restored, vm.state.value, reason)
            assertEquals(nightReads, server.nightRanges.size, "$reason: the alarms do not read the plan again")
            vm.close()
        }
    }

    @Test fun `a write that throws is a failed write`() = runTest(dispatcher) {
        val vm = viewModel(FakeSleepRepository(sleepContent(), crash = true))

        vm.onAction(WakeSettingsAction.SetRequiresCode(true))
        runCurrent()

        assertEquals(WakeSettingsFailure.SAVE_FAILED, vm.state.value.failure)
        assertEquals(WakeSettings(), wake.settings.value)
        vm.close()
    }

    @Test fun `a code is added once and trimmed and and removed by its text`() = runTest(dispatcher) {
        val vm = viewModel()

        vm.onAction(WakeSettingsAction.AddCode("123"))
        vm.onAction(WakeSettingsAction.AddCode(" 123"))
        vm.onAction(WakeSettingsAction.AddCode("456"))
        assertEquals(listOf("123", "456"), vm.state.value.codes)

        vm.onAction(WakeSettingsAction.RemoveCode(" 123 "))
        vm.onAction(WakeSettingsAction.RemoveCode("unknown"))
        assertEquals(listOf("456"), vm.state.value.codes)
        runCurrent()
        vm.close()
    }

    @Test fun `a blank code is a failure and changes nothing`() = runTest(dispatcher) {
        val vm = viewModel()

        vm.onAction(WakeSettingsAction.AddCode("   "))

        assertEquals(WakeSettingsFailure.EMPTY_CODE, vm.state.value.failure)
        assertTrue(vm.state.value.codes.isEmpty())
        vm.onAction(WakeSettingsAction.DismissFailure)
        assertNull(vm.state.value.failure)
        assertEquals(0, repository.overviewCalls)
        vm.close()
    }

    @Test fun `a screen left open changes nothing for the next person`() = runTest(dispatcher) {
        for (writes in listOf(false, true)) {
            TestDevice.signedIn = "me"
            val vm = viewModel()
            val write = CompletableDeferred<Unit>()
            if (writes) {
                repository.gate = write
                vm.onAction(WakeSettingsAction.AddCode("1"))
                runCurrent()
                // Waits for the write before it.
                vm.onAction(WakeSettingsAction.AddCode("2"))
            }
            TestDevice.signedIn = "other"
            val theirs = WakeSettings(requiresCode = true, codes = listOf("theirs"))
            wake.changeSettings { theirs }
            val written = repository.settingsWrites.size
            if (writes) {
                repository.gate = null
                write.complete(Unit)
            } else {
                vm.onAction(WakeSettingsAction.AddCode("1"))
            }
            runCurrent()

            assertEquals(WakeSettingsFailure.SAVE_FAILED, vm.state.value.failure, "a write ran: $writes")
            assertFalse(vm.state.value.saving)
            assertEquals(theirs, wake.settings.value, "a write ran: $writes")
            assertEquals(written, repository.settingsWrites.size, "a write ran: $writes")
            vm.close()
        }
    }

    @Test fun `a change that waits for the alarms is not kept over the settings of the next person`() =
        runTest(dispatcher) {
            val vm = viewModel()
            val alarmsRead = CompletableDeferred<Unit>()
            device.held = alarmsRead
            vm.onAction(WakeSettingsAction.SetRequiresCode(true))
            runCurrent()
            assertEquals(1, device.heldReads, "the alarms are being brought in step with the first write")
            vm.onAction(WakeSettingsAction.AddCode("123"))

            TestDevice.signedIn = "other"
            val theirs = WakeSettings(requiresCode = true, codes = listOf("theirs"))
            wake.changeSettings { theirs }
            // What the device holds from here on, so a copy that is put back later is seen too.
            val kept = mutableListOf<WakeSettings>()
            val watching = launch(UnconfinedTestDispatcher(testScheduler)) { wake.settings.collect { kept += it } }
            device.held = null
            alarmsRead.complete(Unit)
            runCurrent()

            assertEquals(listOf(theirs), kept)
            assertEquals(WakeSettingsFailure.SAVE_FAILED, vm.state.value.failure)
            watching.cancel()
            vm.close()
        }

    @Test fun `what the device refused is the failure and the next change clears it`() = runTest(dispatcher) {
        val vm = viewModel()
        wake.changeSettings { WakeSettings(true, listOf("1")) }
        val cases = mapOf(
            DeviceAlarmFailure.NOT_AUTHORIZED to WakeSettingsFailure.NOT_AUTHORIZED,
            DeviceAlarmFailure.LIMIT_REACHED to WakeSettingsFailure.LIMIT_REACHED,
        )
        for ((refusal, expected) in cases) {
            device.scheduleAnswers = ArrayDeque(listOf(DeviceAlarmScheduling.Refused(refusal)))
            vm.onAction(WakeSettingsAction.AddCode("c-$refusal"))
            runCurrent()
            assertEquals(expected, vm.state.value.failure)
        }

        vm.onAction(WakeSettingsAction.AddCode("fine"))
        assertNull(vm.state.value.failure, "a new change starts without the old failure")
        vm.close()
    }

    @Test fun `a plan that cannot be read and a device that fails are failures of their own`() = runTest(dispatcher) {
        val unreadable = viewModel(
            FakeSleepRepository(sleepContent(), nightsAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)),
        )
        unreadable.onAction(WakeSettingsAction.SetRequiresCode(true))
        runCurrent()
        assertEquals(WakeSettingsFailure.READ_FAILED, unreadable.state.value.failure)

        device.unreadable = true
        val broken = viewModel()
        broken.onAction(WakeSettingsAction.SetRequiresCode(false))
        runCurrent()
        assertEquals(WakeSettingsFailure.DEVICE_FAILED, broken.state.value.failure)
        unreadable.close()
        broken.close()
    }

    @Test fun `a device without alarms is no failure`() = runTest(dispatcher) {
        device.authorization = DeviceAlarmAuthorization.UNSUPPORTED
        val vm = viewModel()

        vm.onAction(WakeSettingsAction.SetRequiresCode(true))
        runCurrent()

        assertNull(vm.state.value.failure)
        assertTrue(vm.state.value.requiresCode)
        vm.close()
    }

    @Test fun `two windows see the same settings`() = runTest(dispatcher) {
        val first = viewModel()
        val second = viewModel()

        first.onAction(WakeSettingsAction.SetRequiresCode(true))
        runCurrent()

        assertTrue(second.state.value.requiresCode)
        first.close()
        second.close()
    }

    @Test fun `closing while the alarms change ends the run and an action after close does nothing`() =
        runTest(dispatcher) {
            val vm = viewModel(
                FakeSleepRepository(sleepContent(), nightsAnswer = RepositoryResult.Content(listOf(ringingNight())))
                    .also { it.gate = CompletableDeferred() },
            )
            vm.onAction(WakeSettingsAction.SetRequiresCode(true))
            runCurrent()

            vm.close()
            vm.onAction(WakeSettingsAction.AddCode("123"))
            runCurrent()

            assertTrue(vm.isClosed)
            assertTrue(wake.settings.value.codes.isEmpty())
            assertEquals(0, device.heldReads)
        }

    @Test fun `a plan read that fails with a typed failure is the read failure`() = runTest(dispatcher) {
        val vm = viewModel(
            FakeSleepRepository(sleepContent(), nightsAnswer = RepositoryResult.Failure(FailureKind.REJECTED)),
        )

        vm.onAction(WakeSettingsAction.SetRequiresCode(true))
        runCurrent()

        assertEquals(WakeSettingsFailure.READ_FAILED, vm.state.value.failure)
        vm.close()
    }

    @Test fun `clearing the store ends the ViewModel like close`() = runTest(dispatcher) {
        val store = ViewModelStore()
        val vm = store.provide { viewModel() }

        store.clear()
        vm.onAction(WakeSettingsAction.SetRequiresCode(true))

        assertTrue(vm.isClosed)
        assertEquals(WakeSettings(), wake.settings.value)
    }
}
