package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.EventBinding
import cz.alldots.app.domain.EventBindingRepository
import cz.alldots.app.domain.EventBindingState
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val JANA_VIEW = MemberView("u1", "Jana", former = false)
private val EVA_VIEW = MemberView("u3", "Eva", former = false)
private val KAREL_VIEW = MemberView("u4", "Karel", former = true)

private class FakeBindings : EventBindingRepository {
    var answer: RepositoryResult<EventBinding?> = RepositoryResult.Content(null)
    val reads = mutableListOf<String>()

    override suspend fun binding(eventId: String): RepositoryResult<EventBinding?> {
        reads += eventId
        return answer
    }
}

private fun bound(
    userId: String?,
    state: EventBindingState = EventBindingState.ACTIVE,
    writeThrough: Boolean = false,
) = RepositoryResult.Content(EventBinding(state, userId, privateDetails = false, writeThrough = writeThrough))

/** The calendar a space event is synced with, whose content only that member changes unless their switch is on. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemDetailsBindingTest : MainDispatcherTest() {
    private val work = FakeWork()
    private val bindings = FakeBindings()
    private val access = SpaceAccess { SpaceRole.EDITOR }

    private fun anEvent(id: String = "e1") = aTask(id).copy(kind = ItemKind.EVENT)

    private fun TestScope.sheet(event: WorkItem = anEvent(), me: String = "u1"): ItemDetailsViewModel {
        work.onLoad = { _, _ -> RepositoryResult.Content(event) }
        val factory = work.factory(access, directoryOf(me = me), bindings = bindings)
        return factory.itemDetailsViewModel(event.kind, event.id).also { runCurrent() }
    }

    private val contentActions = listOf(
        ItemDetailsAction.SetTitle("Moved"),
        ItemDetailsAction.SetPlace("Prague"),
        ItemDetailsAction.SetDescription("Agenda"),
        ItemDetailsAction.SetDate("2026-12-24"),
        ItemDetailsAction.SetAllDay(true),
        ItemDetailsAction.SetRepeat(cz.alldots.app.core.TaskRepeat.DAILY),
        ItemDetailsAction.Delete,
    )

    private val ownActions = listOf(
        ItemDetailsAction.SetAlert(5),
        ItemDetailsAction.SetTravel(60),
        ItemDetailsAction.SetPrivateNote("Mine"),
        ItemDetailsAction.SetInMyDay(false),
    )

    @Test fun `an event synced with the person's own calendar names them and stays editable`() =
        runTest(dispatcher) {
            bindings.answer = bound("u1")
            val vm = sheet()

            assertEquals(ItemBinding(ItemBindingState.ACTIVE, JANA_VIEW), vm.state.value.binding)
            assertFalse(vm.state.value.bindingReadOnly)
            vm.onAction(ItemDetailsAction.SetTitle("Moved"))
            runCurrent()
            assertEquals(listOf<ItemChange>(ItemChange.Title("Moved")), work.updates.map { it.second })
            vm.close()
        }

    @Test fun `an event synced with another member's calendar keeps its content read-only while their switch is off`() =
        runTest(dispatcher) {
            bindings.answer = bound("u3", writeThrough = false)
            val vm = sheet()

            assertEquals(ItemBinding(ItemBindingState.ACTIVE, EVA_VIEW), vm.state.value.binding)
            assertTrue(vm.state.value.bindingReadOnly)
            assertFalse(vm.state.value.readOnly)
            contentActions.forEach { vm.onAction(it) }
            runCurrent()
            assertTrue(work.updates.isEmpty(), "${work.updates}")
            assertTrue(work.deleted.isEmpty())

            ownActions.forEach { vm.onAction(it) }
            runCurrent()
            assertEquals(
                listOf<ItemChange>(
                    ItemChange.Alert(5),
                    ItemChange.Travel(60),
                    ItemChange.PrivateNote("Mine"),
                    ItemChange.InMyDay(false),
                ),
                work.updates.map { it.second },
            )
            vm.close()
        }

    @Test fun `an event synced with another member's calendar is editable while their switch is on`() =
        runTest(dispatcher) {
            bindings.answer = bound("u3", writeThrough = true)
            val vm = sheet()

            assertEquals(ItemBinding(ItemBindingState.ACTIVE, EVA_VIEW), vm.state.value.binding)
            assertFalse(vm.state.value.bindingReadOnly)
            vm.onAction(ItemDetailsAction.SetTitle("Moved"))
            runCurrent()
            assertEquals(listOf<ItemChange>(ItemChange.Title("Moved")), work.updates.map { it.second })
            vm.close()
        }

    @Test fun `an ended binding names the former member and leaves the event editable`() = runTest(dispatcher) {
        bindings.answer = bound("u4", EventBindingState.ENDED)
        val vm = sheet()

        assertEquals(ItemBinding(ItemBindingState.ENDED, KAREL_VIEW), vm.state.value.binding)
        assertFalse(vm.state.value.bindingReadOnly)
        vm.onAction(ItemDetailsAction.SetTitle("Moved"))
        runCurrent()
        assertEquals(1, work.updates.size)
        vm.close()
    }

    @Test fun `an event without a binding shows none and a failed read keeps what is shown`() = runTest(dispatcher) {
        val vm = sheet()
        assertNull(vm.state.value.binding)
        assertFalse(vm.state.value.bindingReadOnly)

        bindings.answer = bound("u3")
        work.elsewhere.emit(Unit)
        runCurrent()
        assertEquals(ItemBindingState.ACTIVE, vm.state.value.binding?.state)

        bindings.answer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        work.elsewhere.emit(Unit)
        runCurrent()
        assertEquals(ItemBinding(ItemBindingState.ACTIVE, EVA_VIEW), vm.state.value.binding)
        assertTrue(vm.state.value.bindingReadOnly)
        vm.close()
    }

    @Test fun `a cancelled event says so`() = runTest(dispatcher) {
        assertFalse(sheet(anEvent()).state.value.cancelled)
        val vm = sheet(anEvent().copy(cancelled = true))
        assertTrue(vm.state.value.cancelled)
        vm.close()
    }

    @Test fun `the binding of an occurrence is read from its series`() = runTest(dispatcher) {
        val vm = sheet(anEvent("e1@2026-12-24").copy(series = cz.alldots.app.domain.SeriesPlace("e1", "2026-12-24")))

        assertEquals(listOf("e1"), bindings.reads)
        vm.close()
    }

    @Test fun `a task and an event outside a space read no binding`() = runTest(dispatcher) {
        work.onLoad = { _, _ -> RepositoryResult.Content(aTask("t1")) }
        work.factory(access, directoryOf(), bindings = bindings).itemDetailsViewModel(ItemKind.TASK, "t1")
        runCurrent()
        work.onLoad = { _, _ -> RepositoryResult.Content(anEvent()) }
        work.factory(bindings = bindings).itemDetailsViewModel(ItemKind.EVENT, "e1")
        runCurrent()

        assertTrue(bindings.reads.isEmpty())
    }

    @Test fun `a change the server refuses for the binding shows a message and reads the binding again`() =
        runTest(dispatcher) {
            bindings.answer = bound("u3", writeThrough = true)
            val vm = sheet()
            assertFalse(vm.state.value.bindingReadOnly)
            // The member turned their switch off after the sheet read it.
            work.onUpdate = { _, _ ->
                bindings.answer = bound("u3", writeThrough = false)
                access.bindingRefused()
                RepositoryResult.Failure(FailureKind.UNAUTHORIZED)
            }

            vm.onAction(ItemDetailsAction.SetTitle("Moved"))
            runCurrent()

            val shown = vm.state.value
            assertTrue(shown.bindingRefused)
            assertNull(shown.notice)
            assertTrue(shown.bindingReadOnly)
            assertEquals(2, bindings.reads.size)
            assertFalse(shown.readOnly)
            assertFalse(access.readOnly.value)

            vm.onAction(ItemDetailsAction.DismissNotice)
            assertFalse(vm.state.value.bindingRefused)
            vm.close()
        }

    @Test fun `a delete the server refuses for the binding shows the message too`() = runTest(dispatcher) {
        bindings.answer = bound("u3", writeThrough = true)
        val vm = sheet()
        work.onDelete = { _, _ ->
            bindings.answer = bound("u3", writeThrough = false)
            access.bindingRefused()
            RepositoryResult.Failure(FailureKind.UNAUTHORIZED)
        }

        vm.onAction(ItemDetailsAction.Delete)
        runCurrent()

        assertTrue(vm.state.value.bindingRefused)
        assertNull(vm.state.value.notice)
        assertTrue(vm.state.value.bindingReadOnly)
        assertEquals(2, bindings.reads.size)
        vm.close()
    }

    @Test fun `any other failed change shows its notice and no binding message`() = runTest(dispatcher) {
        bindings.answer = bound("u1")
        val vm = sheet()
        work.onUpdate = { _, _ -> RepositoryResult.Failure(FailureKind.UNAVAILABLE) }

        vm.onAction(ItemDetailsAction.SetTitle("Moved"))
        runCurrent()

        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.notice)
        assertFalse(vm.state.value.bindingRefused)
        vm.close()
    }
}
