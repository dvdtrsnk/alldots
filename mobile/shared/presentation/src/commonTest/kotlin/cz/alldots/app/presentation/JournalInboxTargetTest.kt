package cz.alldots.app.presentation

import cz.alldots.app.domain.JournalInboxTarget
import cz.alldots.app.domain.JournalPeriodType
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

/** Opening what the processing of an Inbox entry of the diary made. */
@OptIn(ExperimentalCoroutinesApi::class)
class JournalInboxTargetTest : MainDispatcherTest() {
    private val repository = FakeJournalRepository()

    private fun TestScope.loaded(): JournalViewModel =
        JournalViewModelFactory(repository, UnusedInboxCaptures, UnusedInboxItems, FakeAttachmentFiles(), emptyFlow())
            .journalViewModel("2026-10-16")
            .also { runCurrent() }

    @Test fun `an inbox entry opens what its processing made and one without it opens nothing`() = runTest(dispatcher) {
        repository.onPeriod = { period ->
            val page = periodPage(period)
            val made = inboxEntry().copy(
                id = "made",
                status = "confirmed",
                typeId = "t1",
                target = JournalInboxTarget("task1", "tasks"),
            )
            content(if (period.type == JournalPeriodType.DAY) page.copy(inbox = page.inbox + made) else page)
        }
        val vm = loaded()
        val made = vm.state.value.inbox.single { it.id == "made" }
        assertEquals("task1", made.targetItemId)
        assertEquals("tasks", made.targetDatabaseKey)
        assertEquals("t1", made.typeId)
        val received = mutableListOf<JournalEffect>()
        val collector = launch { vm.effects.collect { received += it } }
        vm.onAction(JournalAction.OpenInboxTarget("i1"))
        vm.onAction(JournalAction.OpenInboxTarget("made"))
        vm.onAction(JournalAction.OpenInboxTarget("unknown"))
        runCurrent()
        collector.cancel()
        assertEquals(listOf<JournalEffect>(JournalEffect.OpenItem("task1", "tasks")), received)
        vm.close()
    }

    @Test fun `a target in a shared project names its space`() = runTest(dispatcher) {
        repository.onPeriod = { period ->
            val made = inboxEntry().copy(id = "made", target = JournalInboxTarget("t1", "tasks", Tenant.Space("s1")))
            content(periodPage(period).copy(inbox = listOf(made)))
        }
        val vm = loaded()
        val received = mutableListOf<JournalEffect>()
        backgroundScope.launch { vm.effects.collect { received += it } }

        vm.onAction(JournalAction.OpenInboxTarget("made"))
        runCurrent()

        assertEquals(listOf<JournalEffect>(JournalEffect.OpenItem("t1", "tasks", "s1")), received)
        vm.close()
    }
}
