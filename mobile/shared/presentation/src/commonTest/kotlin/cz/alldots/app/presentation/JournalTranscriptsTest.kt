package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** Whether the diary offers what belongs to the Transcripts app module follows the window's app modules. */
@OptIn(ExperimentalCoroutinesApi::class)
class JournalTranscriptsTest : MainDispatcherTest() {
    private val repository = FakeJournalRepository()
    private val enabled = MutableStateFlow(emptySet<AppModuleKey>())

    private fun TestScope.loaded(): JournalViewModel =
        JournalViewModelFactory(
            repository,
            UnusedInboxCaptures,
            UnusedInboxItems,
            FakeAttachmentFiles(),
            emptyFlow(),
            enabled,
        ).journalViewModel("2026-10-16").also { runCurrent() }

    @Test fun `transcripts count as off until the window reports them on and follow every switch after that`() =
        runTest(dispatcher) {
            val vm = loaded()
            assertFalse(vm.state.value.transcriptsEnabled)

            enabled.value = setOf(AppModuleKey.TRANSCRIPTS, AppModuleKey.RECIPES)
            runCurrent()
            assertTrue(vm.state.value.transcriptsEnabled)

            enabled.value = setOf(AppModuleKey.RECIPES)
            runCurrent()
            assertFalse(vm.state.value.transcriptsEnabled)
            vm.close()
        }

    @Test fun `the switch of transcripts stays through a retry and a selection of another period`() =
        runTest(dispatcher) {
            enabled.value = setOf(AppModuleKey.TRANSCRIPTS)
            val vm = loaded()
            assertTrue(vm.state.value.transcriptsEnabled, "reported before the first read ends")

            vm.onAction(JournalAction.Retry)
            runCurrent()
            vm.onAction(JournalAction.Select(JournalPeriodKind.MONTH, "2026-09-01"))
            runCurrent()

            assertEquals(JournalPhase.CONTENT, vm.state.value.phase)
            assertTrue(vm.state.value.transcriptsEnabled)
            vm.close()
        }

    @Test fun `an event keeps its transcript flag whatever the switch says so the screen decides what to show`() =
        runTest(dispatcher) {
            val vm = loaded()

            assertEquals(listOf(true), vm.state.value.events.map { it.hasTranscript })
            assertFalse(vm.state.value.transcriptsEnabled)
            vm.close()
        }
}
