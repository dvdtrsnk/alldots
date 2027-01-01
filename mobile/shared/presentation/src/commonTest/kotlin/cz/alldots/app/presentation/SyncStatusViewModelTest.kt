package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InboxItemRefusal
import cz.alldots.app.domain.ChangeKind
import cz.alldots.app.domain.NoOfflineStatus
import cz.alldots.app.domain.OfflineStatus
import cz.alldots.app.domain.OfflineStatusSource
import cz.alldots.app.domain.RefusedChange
import cz.alldots.app.domain.RefusedValue
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

private val REFUSED = RefusedChange("w1", "Call", ChangeKind.CHANGED, FailureKind.REJECTED)

/**
 * A status the test sets, counting how often the failures were forgotten and which were retried or discarded;
 * [refusing] makes every step throw.
 */
private class FakeOfflineStatus : OfflineStatusSource {
    override val status = MutableStateFlow(OfflineStatus(offline = false, waiting = 0, failed = 0))
    var forgotten = 0
    val retried = mutableListOf<String>()
    val discarded = mutableListOf<String>()
    var refusing = false

    override suspend fun forgetFailures() {
        forgotten += 1
        check(!refusing) { "the store could not be written" }
        status.value = status.value.copy(failed = 0, refused = emptyList())
    }

    override suspend fun retry(id: String) {
        retried += id
        check(!refusing) { "the store could not be written" }
        status.value = status.value.copy(waiting = status.value.waiting + 1, failed = 0, refused = emptyList())
    }

    override suspend fun discard(id: String) {
        discarded += id
        check(!refusing) { "the store could not be written" }
        status.value = status.value.copy(failed = 0, refused = emptyList())
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class SyncStatusViewModelTest : MainDispatcherTest() {
    private val source = FakeOfflineStatus()

    @Test fun `the state follows the offline state and the changes that wait or were refused`() = runTest(dispatcher) {
        val vm = SyncStatusViewModel(source)
        runCurrent()
        assertEquals(SyncStatusState(offline = false, waiting = 0, failed = 0, known = true), vm.state.value)

        source.status.value = OfflineStatus(offline = true, waiting = 3, failed = 0)
        advanceTimeBy(1_001)
        assertEquals(SyncStatusState(offline = true, waiting = 3, failed = 0, known = true), vm.state.value)

        source.status.value = OfflineStatus(offline = false, waiting = 0, failed = 2)
        runCurrent()
        assertEquals(SyncStatusState(offline = false, waiting = 0, failed = 2, known = true), vm.state.value)
        vm.close()
    }

    @Test fun `a page that waits is one change a sign-out deletes and a capture is one that waits`() =
        runTest(dispatcher) {
            val vm = SyncStatusViewModel(source)
            source.status.value = OfflineStatus(offline = false, waiting = 0, failed = 0, lostOnSignOut = 1)
            runCurrent()
            assertEquals(SyncStatusState(waiting = 0, known = true, lostOnSignOut = 1), vm.state.value)
            source.status.value = OfflineStatus(offline = false, waiting = 1, failed = 0, lostOnSignOut = 0)
            runCurrent()
            assertEquals(SyncStatusState(waiting = 1, known = true, lostOnSignOut = 0), vm.state.value)
            vm.close()
        }

    @Test fun `a refused change of an Inbox item keeps why it was refused`() = runTest(dispatcher) {
        val refusals = listOf(InboxItemRefusal.CARD_IN_SPACE, InboxItemRefusal.CARD_ENTERING_SPACE, null)
        source.status.value = OfflineStatus(
            offline = false,
            waiting = 0,
            failed = 3,
            refused = refusals.map { REFUSED.copy(inboxItem = it) },
        )
        val vm = SyncStatusViewModel(source)
        runCurrent()
        assertEquals(refusals, vm.state.value.refused.map { it.inboxItem })
        vm.close()
    }

    @Test fun `a listed text reaches the row whole with whether it can be sent again`() = runTest(dispatcher) {
        val text = List(40) { "First line\nSecond line" }.joinToString("\n")
        source.status.value = OfflineStatus(
            offline = false,
            waiting = 0,
            failed = 2,
            refused = listOf(REFUSED.copy(text = text, canRetry = false), REFUSED.copy(id = "w2", text = text)),
        )
        val vm = SyncStatusViewModel(source)
        runCurrent()
        assertEquals(listOf(text, text), vm.state.value.refused.map { it.text })
        assertEquals(listOf(false, true), vm.state.value.refused.map { it.canRetry })
        vm.close()
    }

    @Test fun `a connection lost for less than a second never shows offline`() = runTest(dispatcher) {
        val vm = SyncStatusViewModel(source)
        runCurrent()
        source.status.value = OfflineStatus(offline = true, waiting = 1, failed = 0)
        advanceTimeBy(900)
        assertEquals(SyncStatusState(offline = false, waiting = 1, failed = 0, known = true), vm.state.value)
        source.status.value = OfflineStatus(offline = false, waiting = 0, failed = 0)
        advanceTimeBy(2_000)
        assertEquals(SyncStatusState(offline = false, waiting = 0, failed = 0, known = true), vm.state.value)
        vm.close()
    }

    @Test fun `a queue that changes while offline does not hold the offline state back`() = runTest(dispatcher) {
        val vm = SyncStatusViewModel(source)
        runCurrent()
        source.status.value = OfflineStatus(offline = true, waiting = 1, failed = 0)
        advanceTimeBy(600)
        source.status.value = OfflineStatus(offline = true, waiting = 2, failed = 0)
        advanceTimeBy(401)
        assertEquals(SyncStatusState(offline = true, waiting = 2, failed = 0, known = true), vm.state.value)
        source.status.value = OfflineStatus(offline = false, waiting = 2, failed = 0)
        runCurrent()
        assertEquals(SyncStatusState(offline = false, waiting = 2, failed = 0, known = true), vm.state.value)
        vm.close()
    }

    @Test fun `a window that opens offline says so only after a second`() = runTest(dispatcher) {
        source.status.value = OfflineStatus(offline = true, waiting = 2, failed = 0)
        val vm = SyncStatusViewModel(source)
        runCurrent()
        assertEquals(SyncStatusState(offline = false, waiting = 2, failed = 0, known = true), vm.state.value)
        advanceTimeBy(1_001)
        assertEquals(SyncStatusState(offline = true, waiting = 2, failed = 0, known = true), vm.state.value)
        vm.close()
    }

    @Test fun `dismissing the failures forgets them once and the state shows none`() = runTest(dispatcher) {
        source.status.value = OfflineStatus(offline = false, waiting = 0, failed = 2)
        val vm = SyncStatusViewModel(source)
        runCurrent()
        vm.onAction(SyncStatusAction.DismissFailures)
        runCurrent()
        assertEquals(1, source.forgotten)
        assertEquals(0, vm.state.value.failed)
        vm.close()
    }

    @Test fun `each refused change is shown with its title kind and reason`() = runTest(dispatcher) {
        val kinds = listOf(
            ChangeKind.CREATED to RefusedChangeKind.CREATED,
            ChangeKind.CHANGED to RefusedChangeKind.CHANGED,
            ChangeKind.DELETED to RefusedChangeKind.DELETED,
            ChangeKind.OTHER to RefusedChangeKind.OTHER,
        )
        source.status.value = OfflineStatus(
            offline = false,
            waiting = 0,
            failed = kinds.size,
            refused = kinds.mapIndexed { index, (kind, _) ->
                RefusedChange("w$index", null, kind, FailureKind.NOT_FOUND)
            },
        )
        val vm = SyncStatusViewModel(source)
        runCurrent()
        assertEquals(
            kinds.mapIndexed { index, (_, row) -> RefusedChangeRow("w$index", null, row, FailureKind.NOT_FOUND) },
            vm.state.value.refused,
        )
        vm.close()
    }

    @Test fun `a refused change of a space shows what it wanted and what another member has there`() =
        runTest(dispatcher) {
            val values = listOf(
                Triple("Name", "Mine", "Eva's"),
                Triple("Date", "2026-12-24 09:00", "2026-12-25 10:00"),
                Triple("Status", "Done", "In progress"),
                Triple("Project", "Garden", ""),
                Triple("Repeat", null, null),
            )
            source.status.value = OfflineStatus(
                offline = false,
                waiting = 0,
                failed = 1,
                refused = listOf(REFUSED.copy(values = values.map { RefusedValue(it.first, it.second, it.third) })),
            )
            val vm = SyncStatusViewModel(source)
            runCurrent()
            assertEquals(
                values.map { RefusedValueRow(it.first, it.second, it.third) },
                vm.state.value.refused.single().values,
            )
            vm.close()
        }

    @Test fun `a refused note is shown as its words and every other value as it is`() = runTest(dispatcher) {
        val marked = "<!-- alldots:block type=text indent=0 -->\n*a*&#x20;and [b](https://b.example)"
        val cases = listOf(
            RefusedValue("Notes", marked, "**c**", isNote = true) to RefusedValueRow("Notes", "a and b", "c"),
            RefusedValue("Notes", "", "- d", isNote = true) to RefusedValueRow("Notes", "", "d"),
            RefusedValue("Name", "*a*", marked) to RefusedValueRow("Name", "*a*", marked),
            RefusedValue("Place", "*a*", "_b_") to RefusedValueRow("Place", "*a*", "_b_"),
            RefusedValue("Date", "24. 11. 2026", "") to RefusedValueRow("Date", "24. 11. 2026", ""),
        )
        source.status.value = OfflineStatus(
            offline = false,
            waiting = 0,
            failed = 1,
            refused = listOf(REFUSED.copy(values = cases.map { it.first })),
        )
        val vm = SyncStatusViewModel(source)
        runCurrent()
        assertEquals(cases.map { it.second }, vm.state.value.refused.single().values)
        vm.close()
    }

    @Test fun `the refused text of a page is shown as its words and left out without any`() = runTest(dispatcher) {
        val cases = listOf(
            "<!-- alldots:block type=text indent=0 -->\n**Plan** mine\n\n- one&#x20;" to "Plan mine\none ",
            "<!-- alldots:block type=text indent=0 -->" to null,
            null to null,
        )
        source.status.value = OfflineStatus(
            offline = false,
            waiting = 0,
            failed = cases.size,
            refused = cases.map { REFUSED.copy(text = it.first) },
        )
        val vm = SyncStatusViewModel(source)
        runCurrent()
        assertEquals(cases.map { it.second }, vm.state.value.refused.map { it.text })
        vm.close()
    }

    @Test fun `retrying or discarding a refused change hands its id over and the state follows`() =
        runTest(dispatcher) {
            source.status.value = OfflineStatus(offline = false, waiting = 0, failed = 1, refused = listOf(REFUSED))
            val vm = SyncStatusViewModel(source)
            runCurrent()
            assertEquals(
                listOf(RefusedChangeRow("w1", "Call", RefusedChangeKind.CHANGED, FailureKind.REJECTED)),
                vm.state.value.refused
            )
            vm.onAction(SyncStatusAction.Retry("w1"))
            runCurrent()
            assertEquals(listOf("w1"), source.retried)
            assertEquals(SyncStatusState(offline = false, waiting = 1, failed = 0, known = true), vm.state.value)
            vm.onAction(SyncStatusAction.Discard("w2"))
            runCurrent()
            assertEquals(listOf("w2"), source.discarded)
            vm.close()
        }

    @Test fun `a retry or a discard that fails leaves the refused change shown`() = runTest(dispatcher) {
        source.status.value = OfflineStatus(offline = false, waiting = 0, failed = 1, refused = listOf(REFUSED))
        source.refusing = true
        val vm = SyncStatusViewModel(source)
        runCurrent()
        vm.onAction(SyncStatusAction.Retry("w1"))
        vm.onAction(SyncStatusAction.Discard("w1"))
        runCurrent()
        assertEquals(1, vm.state.value.refused.size)
        vm.close()
    }

    @Test fun `a forgetting that fails leaves the failures shown`() = runTest(dispatcher) {
        source.status.value = OfflineStatus(offline = false, waiting = 0, failed = 2)
        source.refusing = true
        val vm = SyncStatusViewModel(source)
        runCurrent()
        vm.onAction(SyncStatusAction.DismissFailures)
        runCurrent()
        assertEquals(1, source.forgotten)
        assertEquals(2, vm.state.value.failed)
        vm.close()
    }

    @Test fun `a closed ViewModel forgets nothing and stops following`() = runTest(dispatcher) {
        val vm = SyncStatusViewModel(source)
        runCurrent()
        vm.close()
        vm.onAction(SyncStatusAction.DismissFailures)
        source.status.value = OfflineStatus(offline = true, waiting = 1, failed = 0)
        runCurrent()
        assertEquals(0, source.forgotten)
        assertEquals(SyncStatusState(known = true), vm.state.value)
    }

    @Test fun `without a device store it is online with nothing waiting`() = runTest(dispatcher) {
        val vm = SyncStatusViewModel(NoOfflineStatus)
        runCurrent()
        vm.onAction(SyncStatusAction.DismissFailures)
        runCurrent()
        assertEquals(SyncStatusState(offline = false, waiting = 0, failed = 0, known = true), vm.state.value)
        vm.close()
    }

    @Test fun `changes refused before the window opened are known only once they were read`() = runTest(dispatcher) {
        source.status.value = OfflineStatus(offline = false, waiting = 0, failed = 1, refused = listOf(REFUSED))
        val vm = SyncStatusViewModel(source)
        assertEquals(SyncStatusState(), vm.state.value)
        runCurrent()
        assertEquals(listOf("w1"), vm.state.value.refused.map { it.id })
        assertEquals(true, vm.state.value.known)
        vm.close()
    }
}
