package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.EventBinding
import cz.alldots.app.domain.EventBindingRepository
import cz.alldots.app.domain.EventBindingRole
import cz.alldots.app.domain.EventBindingState
import cz.alldots.app.domain.EventBindings
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SeriesPlace
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.CompletableDeferred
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
    var answer: RepositoryResult<EventBindings> =
        RepositoryResult.Content(EventBindings(emptyList(), false, false, canChange = true, lock = null))
    val reads = mutableListOf<String>()

    override suspend fun bindings(eventId: String): RepositoryResult<EventBindings> {
        reads += eventId
        return answer
    }
}

private fun binding(
    userId: String?,
    role: EventBindingRole = EventBindingRole.SOURCE_OF_TRUTH,
    state: EventBindingState = EventBindingState.ACTIVE,
) = EventBinding(role, state, userId)

private fun boundTo(vararg bindings: EventBinding, writeThrough: Boolean = false, canChange: Boolean = true) =
    RepositoryResult.Content(
        EventBindings(bindings.toList(), privateDetails = false, writeThrough, canChange = canChange, lock = null),
    )

private fun bound(
    userId: String?,
    state: EventBindingState = EventBindingState.ACTIVE,
    writeThrough: Boolean = false,
) = boundTo(
    binding(userId, state = state),
    writeThrough = writeThrough,
    // As the server answers this person, `u1`: the calendar is theirs, takes their changes, or follows nobody.
    canChange = userId == "u1" || writeThrough || state == EventBindingState.ENDED,
)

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

            assertEquals(listOf(ItemBinding(ItemBindingRole.SOURCE_OF_TRUTH, JANA_VIEW)), vm.state.value.bindings)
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

            assertEquals(listOf(ItemBinding(ItemBindingRole.SOURCE_OF_TRUTH, EVA_VIEW)), vm.state.value.bindings)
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

            assertEquals(listOf(ItemBinding(ItemBindingRole.SOURCE_OF_TRUTH, EVA_VIEW)), vm.state.value.bindings)
            assertFalse(vm.state.value.bindingReadOnly)
            vm.onAction(ItemDetailsAction.SetTitle("Moved"))
            runCurrent()
            assertEquals(listOf<ItemChange>(ItemChange.Title("Moved")), work.updates.map { it.second })
            vm.close()
        }

    @Test fun `an ended binding lists nothing, says it ended and leaves the event editable`() = runTest(dispatcher) {
        bindings.answer = bound("u4", EventBindingState.ENDED)
        val vm = sheet()

        assertTrue(vm.state.value.bindings.isEmpty())
        assertTrue(vm.state.value.bindingEnded)
        assertFalse(vm.state.value.bindingReadOnly)
        vm.onAction(ItemDetailsAction.SetTitle("Moved"))
        runCurrent()
        assertEquals(1, work.updates.size)
        vm.close()
    }

    @Test fun `an event without a binding shows none and a failed read keeps what is shown`() = runTest(dispatcher) {
        val vm = sheet()
        assertTrue(vm.state.value.bindings.isEmpty())
        assertFalse(vm.state.value.bindingEnded)
        assertFalse(vm.state.value.bindingReadOnly)

        bindings.answer = bound("u3")
        work.elsewhere.emit(Unit)
        runCurrent()
        assertEquals(ItemBindingRole.SOURCE_OF_TRUTH, vm.state.value.bindings.single().role)

        bindings.answer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        work.elsewhere.emit(Unit)
        runCurrent()
        assertEquals(listOf(ItemBinding(ItemBindingRole.SOURCE_OF_TRUTH, EVA_VIEW)), vm.state.value.bindings)
        assertTrue(vm.state.value.bindingReadOnly)
        vm.close()
    }

    @Test fun `a lock that came with a refused edit is read also when the sheet wrote past the reload`() =
        runTest(dispatcher) {
            val vm = sheet()
            val reload = CompletableDeferred<Unit>()
            work.onLoad = { _, _ ->
                reload.await()
                RepositoryResult.Content(anEvent())
            }
            work.onUpdate = { item, change ->
                if (change is ItemChange.Alert) {
                    RepositoryResult.Content(item)
                } else {
                    RepositoryResult.Failure(FailureKind.UNAVAILABLE)
                }
            }
            vm.onAction(ItemDetailsAction.SetTitle("Moved"))
            runCurrent()
            vm.onAction(ItemDetailsAction.SetAlert(5))
            runCurrent()
            bindings.answer = bound("u3")
            reload.complete(Unit)
            runCurrent()

            assertTrue(vm.state.value.bindingReadOnly)
            vm.close()
        }

    @Test fun `every active binding is listed with its member and role, the source of truth first`() =
        runTest(dispatcher) {
            bindings.answer = boundTo(
                binding("u1", EventBindingRole.ATTENDEE),
                binding("u4", EventBindingRole.OBSERVER, EventBindingState.ENDED),
                binding("u3", EventBindingRole.OBSERVER),
                binding("u4", EventBindingRole.SOURCE_OF_TRUTH),
            )
            val vm = sheet(me = "u2")

            assertEquals(
                listOf(
                    ItemBinding(ItemBindingRole.SOURCE_OF_TRUTH, KAREL_VIEW),
                    ItemBinding(ItemBindingRole.OBSERVER, EVA_VIEW),
                    ItemBinding(ItemBindingRole.ATTENDEE, JANA_VIEW),
                ),
                vm.state.value.bindings,
            )
            assertFalse(vm.state.value.bindingEnded)
            vm.close()
        }

    @Test fun `an event has ended bindings only or no active source of truth, it no longer syncs with a calendar`() =
        runTest(dispatcher) {
            val cases = listOf(
                boundTo(binding("u3", state = EventBindingState.ENDED)) to true,
                boundTo(binding("u3", EventBindingRole.OBSERVER)) to true,
                boundTo(
                    binding("u3", state = EventBindingState.ENDED),
                    binding("u1", EventBindingRole.ATTENDEE),
                ) to true,
                boundTo(binding("u3"), binding("u1", EventBindingRole.OBSERVER)) to false,
            )
            cases.forEach { (answer, ended) ->
                bindings.answer = answer
                val vm = sheet()
                assertEquals(ended, vm.state.value.bindingEnded, "$answer")
                vm.close()
            }
        }

    @Test fun `the response goes to the calendar for the person's own active attendee binding only`() =
        runTest(dispatcher) {
            val cases = listOf(
                boundTo(binding("u3"), binding("u1", EventBindingRole.ATTENDEE)) to true,
                boundTo(binding("u3"), binding("u1", EventBindingRole.OBSERVER)) to false,
                boundTo(binding("u3"), binding("u1", EventBindingRole.ATTENDEE, EventBindingState.ENDED)) to false,
                boundTo(binding("u3"), binding("u4", EventBindingRole.ATTENDEE)) to false,
                boundTo(binding("u1")) to false,
            )
            cases.forEach { (answer, goes) ->
                bindings.answer = answer
                val vm = sheet(me = "u1")
                assertEquals(goes, vm.state.value.responseGoesToCalendar, "$answer")
                vm.close()
            }
        }

    @Test fun `an event stays read-only for a member who only observes another member's source of truth`() =
        runTest(dispatcher) {
            bindings.answer =
                boundTo(binding("u3"), binding("u1", EventBindingRole.OBSERVER), canChange = false)
            val vm = sheet(me = "u1")

            assertTrue(vm.state.value.bindingReadOnly)
            vm.close()
        }

    @Test fun `without the server saying it the calendar of another member keeps the event unless it takes changes`() =
        runTest(dispatcher) {
            val cases = listOf(false to true, true to false)
            cases.forEach { (writeThrough, readOnly) ->
                bindings.answer = RepositoryResult.Content(
                    EventBindings(listOf(binding("u3")), false, writeThrough, canChange = null, lock = null),
                )
                val vm = sheet()
                assertEquals(readOnly, vm.state.value.bindingReadOnly, "writeThrough $writeThrough")
                vm.close()
            }
        }

    @Test fun `a cancelled event says so`() = runTest(dispatcher) {
        assertFalse(sheet(anEvent()).state.value.cancelled)
        val vm = sheet(anEvent().copy(cancelled = true))
        assertTrue(vm.state.value.cancelled)
        vm.close()
    }

    @Test fun `the binding of an occurrence is read from its series`() = runTest(dispatcher) {
        val vm = sheet(anEvent("e1@2026-12-24").copy(series = SeriesPlace("e1", "2026-12-24")))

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
                access.bindingRefused("e1")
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
            access.bindingRefused("e1")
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

        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.notice?.kind)
        assertFalse(vm.state.value.bindingRefused)
        vm.close()
    }

    private fun anOccurrence() =
        anEvent("series-1@2026-12-24").copy(series = SeriesPlace("series-1", "2026-12-24"))

    @Test fun `a refusal that comes after the write was answered shows its message on the sheet of its event`() =
        runTest(dispatcher) {
            val cases = listOf(anEvent() to "e1", anOccurrence() to "series-1")
            cases.forEach { (event, refused) ->
                bindings.answer = bound("u3", writeThrough = true)
                val vm = sheet(event)
                vm.onAction(ItemDetailsAction.SetDescription("Agenda"))
                runCurrent()
                assertFalse(vm.state.value.bindingRefused)

                access.bindingRefused("another")
                runCurrent()
                assertFalse(vm.state.value.bindingRefused, "another event")

                repeat(2) {
                    access.bindingRefused(refused)
                    access.bindingRefused("another")
                    runCurrent()
                    assertTrue(vm.state.value.bindingRefused, refused)
                    assertNull(vm.state.value.notice)
                    vm.onAction(ItemDetailsAction.DismissNotice)
                    access.bindingRefused("another")
                    runCurrent()
                    assertFalse(vm.state.value.bindingRefused, "another event after $refused")
                }
                assertFalse(access.readOnly.value)
                vm.close()
            }
        }

    @Test fun `a refusal from before the sheet opened shows no message and one while it loads does`() =
        runTest(dispatcher) {
            access.bindingRefused("series-1")
            val before = sheet(anOccurrence())
            assertFalse(before.state.value.bindingRefused)
            before.close()

            val gate = CompletableDeferred<Unit>()
            work.onLoad = { _, _ ->
                gate.await()
                RepositoryResult.Content(anOccurrence())
            }
            val vm = work.factory(access, directoryOf(), bindings = bindings)
                .itemDetailsViewModel(ItemKind.EVENT, "series-1@2026-12-24")
            runCurrent()
            access.bindingRefused("series-1")
            runCurrent()
            gate.complete(Unit)
            runCurrent()

            assertTrue(vm.state.value.bindingRefused)
            vm.close()
        }

    private val answers = listOf(
        ItemDetailsAction.CancelScope,
        ItemDetailsAction.ApplyScope(CalendarChangeScope.THIS_EVENT),
        ItemDetailsAction.ApplyScope(CalendarChangeScope.FUTURE_EVENTS),
    )

    @Test fun `every answer ends the question of a sheet that turned read-only and writes nothing`() =
        runTest(dispatcher) {
            val locks = listOf<Pair<String, suspend (SpaceAccess) -> Unit>>(
                "role" to { access -> access.writeRefused() },
                "binding" to {
                    bindings.answer = bound("u3", writeThrough = false)
                    work.elsewhere.emit(Unit)
                },
            )
            locks.forEach { (name, lock) ->
                answers.forEach { answer ->
                    bindings.answer = bound("u3", writeThrough = true)
                    val access = SpaceAccess { SpaceRole.EDITOR }
                    work.onLoad = { _, _ -> RepositoryResult.Content(anOccurrence()) }
                    val vm = work.factory(access, directoryOf(), bindings = bindings)
                        .itemDetailsViewModel(ItemKind.EVENT, "series-1@2026-12-24")
                    runCurrent()
                    val stored = vm.state.value.title
                    vm.onAction(ItemDetailsAction.SetTitle("Moved"))
                    assertTrue(vm.state.value.askingScope)
                    lock(access)
                    runCurrent()
                    assertTrue(vm.state.value.readOnly || vm.state.value.bindingReadOnly, name)

                    vm.onAction(answer)
                    runCurrent()

                    assertFalse(vm.state.value.askingScope, "$name $answer")
                    assertEquals(stored, vm.state.value.title, "$name $answer")
                    assertTrue(work.updates.isEmpty() && work.updatesFollowing.isEmpty(), "$name $answer")
                    vm.close()
                }
            }
        }

    @Test fun `an editable sheet writes the change to the events its answer names`() = runTest(dispatcher) {
        val written = answers.map { answer ->
            work.updates.clear()
            work.updatesFollowing.clear()
            val vm = sheet(anOccurrence())
            vm.onAction(ItemDetailsAction.SetTitle("Moved"))
            vm.onAction(answer)
            runCurrent()
            assertFalse(vm.state.value.askingScope, "$answer")
            vm.close()
            work.updates.size to work.updatesFollowing.size
        }
        assertEquals(listOf(0 to 0, 1 to 0, 0 to 1), written)
    }
}
