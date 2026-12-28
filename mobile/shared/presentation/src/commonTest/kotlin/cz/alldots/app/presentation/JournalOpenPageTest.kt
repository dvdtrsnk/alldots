package cz.alldots.app.presentation

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

@OptIn(ExperimentalCoroutinesApi::class)
class JournalOpenPageTest : MainDispatcherTest() {
    private val repository = FakeJournalRepository()

    private fun viewModel() =
        JournalViewModelFactory(repository, UnusedInboxCaptures, UnusedInboxItems, FakeAttachmentFiles())
            .journalViewModel("2026-10-16")

    @Test fun `a page opens in the period that shows it`() = runTest(dispatcher) {
        val vm = viewModel()
        runCurrent()
        val pages = listOf(
            JournalPageRef(JournalPeriodKind.WEEK, "2026-W40") to selection(JournalPeriodKind.MONTH, "2026-10-01"),
            JournalPageRef(JournalPeriodKind.QUARTER, "2025-Q3") to selection(JournalPeriodKind.YEAR, "2025-01-01"),
            JournalPageRef(JournalPeriodKind.DAY, "2026-10-20") to selection(JournalPeriodKind.DAY, "2026-10-20"),
        )
        for ((page, selection) in pages) {
            vm.onAction(JournalAction.OpenPage(page))
            assertEquals(selection, vm.state.value.selection, page.period)
        }
        vm.onAction(JournalAction.OpenPage(JournalPageRef(JournalPeriodKind.WEEK, "2026-10")))
        assertEquals(pages.last().second, vm.state.value.selection, "It names no week")
        vm.close()
    }

    private fun selection(kind: JournalPeriodKind, start: String) = JournalSelection(kind, start)
}
