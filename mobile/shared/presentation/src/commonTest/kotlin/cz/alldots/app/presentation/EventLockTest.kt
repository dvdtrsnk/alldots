package cz.alldots.app.presentation

import cz.alldots.app.core.EventLock
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.LockRefusal
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.EventBindingRepository
import cz.alldots.app.domain.EventBindings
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
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val LOCK = EventLock.ORGANIZED_BY_OTHERS

/** What the device knows of the event: the bindings as the server answered them, or nothing of them yet. */
private sealed interface Known {
    data class Bindings(val lock: EventLock?, val canChange: Boolean) : Known

    /** Not read, without a connection and nothing kept; the sheet knows the [lock] of the item alone. */
    data class Unread(val lock: EventLock?) : Known
}

private data class SheetRow(
    val known: Known,
    val role: SpaceRole,
    /** Whether the fields the calendar holds can be edited. */
    val calendar: Boolean,
    /** The lock the sheet says. */
    val shown: EventLock?,
)

private fun read(lock: EventLock?, canChange: Boolean) = Known.Bindings(lock, canChange)

/*
 * The states of the sheet of an event of a space: what is known of the bindings (lock, canChange, or unread, which is
 * also how it is offline before anything was kept) against the role, and what is editable in each.
 */
private val SHEET_STATES = listOf(
    SheetRow(read(lock = null, canChange = true), SpaceRole.OWNER, calendar = true, shown = null),
    SheetRow(read(lock = null, canChange = true), SpaceRole.EDITOR, calendar = true, shown = null),
    SheetRow(read(LOCK, canChange = true), SpaceRole.OWNER, calendar = true, shown = null),
    SheetRow(read(LOCK, canChange = true), SpaceRole.EDITOR, calendar = true, shown = null),
    SheetRow(read(lock = null, canChange = false), SpaceRole.EDITOR, calendar = false, shown = null),
    SheetRow(read(lock = null, canChange = false), SpaceRole.VIEWER, calendar = false, shown = null),
    SheetRow(read(EventLock.ORGANIZED_BY_OTHERS, false), SpaceRole.OWNER, calendar = false, shown = LOCK),
    SheetRow(
        read(EventLock.READ_ONLY_CALENDAR, false),
        SpaceRole.EDITOR,
        calendar = false,
        shown = EventLock.READ_ONLY_CALENDAR,
    ),
    SheetRow(
        read(EventLock.GUESTS_INVITED, false),
        SpaceRole.VIEWER,
        calendar = false,
        shown = EventLock.GUESTS_INVITED,
    ),
    SheetRow(Known.Unread(lock = null), SpaceRole.OWNER, calendar = false, shown = null),
    SheetRow(Known.Unread(lock = null), SpaceRole.EDITOR, calendar = false, shown = null),
    SheetRow(Known.Unread(LOCK), SpaceRole.EDITOR, calendar = false, shown = LOCK),
    SheetRow(Known.Unread(LOCK), SpaceRole.VIEWER, calendar = false, shown = LOCK),
)

private val CALENDAR_ACTIONS = listOf(
    ItemDetailsAction.SetTitle("Moved"),
    ItemDetailsAction.SetPlace("Prague"),
    ItemDetailsAction.SetDescription("Agenda"),
    ItemDetailsAction.SetUrl("https://alma.cz"),
    ItemDetailsAction.SetDate("2026-12-24"),
    ItemDetailsAction.SetTimeFrom("10:00"),
    ItemDetailsAction.SetRepeat(cz.alldots.app.core.TaskRepeat.DAILY),
    ItemDetailsAction.SelectCalendar("other"),
    ItemDetailsAction.Delete,
)

/** What an owner or editor changes of any event, whatever its calendar says. */
private val OTHERS_ACTIONS = listOf(
    ItemDetailsAction.TogglePerson("u1"),
    ItemDetailsAction.RemoveFile("f1"),
)

/** The person's own values, which a viewer sets too. */
private val OWN_ACTIONS = listOf(
    ItemDetailsAction.SetAlert(5),
    ItemDetailsAction.SetTravel(60),
    ItemDetailsAction.SetPrivateNote("Mine"),
)

private class FixedBindings(private val known: () -> Known) : EventBindingRepository {
    override suspend fun bindings(eventId: String): RepositoryResult<EventBindings> {
        heldBack()?.let { return it }
        return when (val now = known()) {
            is Known.Unread -> RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            is Known.Bindings -> RepositoryResult.Content(
                EventBindings(emptyList(), privateDetails = false, writeThrough = false, now.canChange, now.lock),
            )
        }
    }
}

/** An event of a space whose calendar decides: what the sheet, the calendar and the collections let be changed. */
@OptIn(ExperimentalCoroutinesApi::class)
class EventLockTest : MainDispatcherTest() {
    private val work = FakeWork()
    private var known: Known = read(lock = null, canChange = true)

    private fun event(lock: EventLock?) = aTask("e1").copy(kind = ItemKind.EVENT, calendarLock = lock)

    private fun TestScope.sheet(access: SpaceAccess, event: WorkItem): ItemDetailsViewModel {
        work.onLoad = { _, _ -> RepositoryResult.Content(event) }
        val factory = work.factory(access, directoryOf(me = "u1"), bindings = FixedBindings { known })
        return factory.itemDetailsViewModel(event.kind, event.id).also { runCurrent() }
    }

    private fun TestScope.written(vm: ItemDetailsViewModel, actions: List<ItemDetailsAction>): Int {
        val before = work.updates.size + work.deleted.size
        actions.forEach { vm.onAction(it) }
        runCurrent()
        return work.updates.size + work.deleted.size - before
    }

    @Test fun `each state of the sheet edits what it says`() = runTest(dispatcher) {
        SHEET_STATES.forEach { row ->
            known = row.known
            val itemLock = when (val now = row.known) {
                is Known.Unread -> now.lock
                is Known.Bindings -> now.lock.takeUnless { now.canChange }
            }
            val vm = sheet(accessAs(row.role), event(itemLock))
            val member = row.role != SpaceRole.VIEWER

            assertEquals(row.shown, vm.state.value.calendarLock, "$row")
            assertEquals(!row.calendar, vm.state.value.bindingReadOnly, "$row")
            assertEquals(if (row.calendar) CALENDAR_ACTIONS.size else 0, written(vm, CALENDAR_ACTIONS), "$row")
            assertEquals(if (member) OTHERS_ACTIONS.size else 0, written(vm, OTHERS_ACTIONS), "$row")
            assertEquals(OWN_ACTIONS.size, written(vm, OWN_ACTIONS), "$row")
            vm.close()
        }
    }

    @Test fun `a refusal that comes later takes the change back and says why`() = runTest(dispatcher) {
        val access = accessAs(SpaceRole.EDITOR)
        val held = event(lock = null)
        val vm = sheet(access, held)
        vm.onAction(ItemDetailsAction.SetTitle("Moved"))
        runCurrent()
        assertEquals(listOf<ItemChange>(ItemChange.Title("Moved")), work.updates.map { it.second })
        assertNull(vm.state.value.refusal)

        // The queued write reaches the server, which answers that the calendar decides now.
        known = read(LOCK, canChange = false)
        work.onLoad = { _, _ -> RepositoryResult.Content(held.copy(calendarLock = LOCK)) }
        access.lockRefused("e1")
        runCurrent()

        assertEquals(LockRefusal.EVENT_LOCKED, vm.state.value.refusal)
        assertEquals(held.title, vm.state.value.title)
        assertEquals(LOCK, vm.state.value.calendarLock)
        assertTrue(vm.state.value.bindingReadOnly)
        vm.onAction(ItemDetailsAction.DismissNotice)
        assertNull(vm.state.value.refusal)
        vm.close()
    }

    @Test fun `a locked entry of the calendar is not dragged, resized, cut or deleted`() = runTest(dispatcher) {
        val repository = FakeCalendarRepository()
        val locked = entry("meeting", schedule = schedule("10:00", "11:00")).copy(calendarLock = LOCK)
        val open = entry("standup", schedule = schedule("12:00", "13:00"))
        repository.onWindow = { _, _ -> RepositoryResult.Content(window(listOf(locked, open))) }
        val vm = CalendarViewModelFactory(
            repository,
            FakeCatalogRepository(),
            FakeInvitationRepository(),
            repository.changes,
            ScriptedInternetAccountRepository(),
        ).calendarViewModel("2026-10-16")
        runCurrent()
        val items = vm.state.value.days.flatMap { it.items }.associateBy { it.id }
        assertEquals(false, items.getValue("meeting").editable)
        assertEquals(LOCK, items.getValue("meeting").calendarLock)
        assertNull(items.getValue("standup").calendarLock)
        assertEquals(true, items.getValue("meeting").copyable)

        listOf(
            CalendarAction.Gesture.Select("meeting"),
            CalendarAction.Gesture.DragMove("meeting", "2026-10-17", 600, overAllDayRow = false, overEventId = null),
            CalendarAction.Gesture.EndDrag(commit = true),
            CalendarAction.Gesture.DragResize("meeting", CalendarEdge.END, 720),
            CalendarAction.Gesture.EndDrag(commit = true),
            CalendarAction.Gesture.MoveToDay("meeting", "2026-10-17"),
            CalendarAction.Edit.Cut("meeting"),
            CalendarAction.Edit.Delete("meeting"),
            CalendarAction.Edit.DeleteFollowing("meeting"),
        ).forEach { vm.onAction(it) }
        runCurrent()

        assertNull(vm.state.value.selectedItemId)
        assertNull(vm.state.value.clipboard)
        assertEquals(emptyList(), repository.calls.filterNot { it == "window" })
        vm.close()
    }

    @Test fun `a locked row of a collection keeps its calendar cells and stops the deletion of the choice`() =
        runTest(dispatcher) {
            val fake = FakeCollections()
            val factory = CollectionViewModelFactory(fake, fake, items = work.itemRepository, undo = work.undo)
            val locked = projectItem("p1", "Alpha", date = "2027-01-31").copy(calendarLock = LOCK)
            val open = projectItem("p2", "Beta")
            fake.queryAnswer = { _, _ -> page(locked, open) }
            val vm = factory.collectionViewModel(CollectionTarget.Whole("projects", null))
            vm.onAction(CollectionAction.Table.Show)
            runCurrent()

            val rows = assertNotNull(vm.state.value.table).rows.associateBy { it.itemId }
            val editable = rows.getValue("p1").cells.associate { it.propertyKey to it.editable }
            assertEquals(false, editable["date"])
            assertEquals(true, editable["budget"])
            assertEquals(true, editable["people"])
            assertEquals(LOCK, rows.getValue("p1").calendarLock)
            assertNull(rows.getValue("p2").calendarLock)

            vm.onAction(CollectionAction.Table.SetText(listOf("p1"), "date", "2027-02-01"))
            vm.onAction(CollectionAction.Table.SetText(listOf("p1"), "name", "Moved"))
            vm.onAction(CollectionAction.Table.Delete(listOf("p1", "p2")))
            runCurrent()

            assertTrue(fake.updates.isEmpty(), "${fake.updates}")
            assertTrue(fake.calls.none { it.startsWith("delete") }, "${fake.calls}")
            assertEquals(2, vm.state.value.table?.rows?.size)
            assertEquals(LockRefusal.EVENT_LOCKED, vm.state.value.refusal)
            vm.onAction(CollectionAction.DismissWriteFailure)
            assertNull(vm.state.value.refusal)
            vm.close()
        }

    @Test fun `the page of a locked item offers its calendar fields and its deletion to nobody`() =
        runTest(dispatcher) {
            val fake = FakeCollections()
            val factory = CollectionViewModelFactory(fake, fake, items = work.itemRepository, undo = work.undo)
            val locked = projectItem("p1", "Alpha", date = "2027-01-31").copy(calendarLock = LOCK)
            fake.itemAnswer = { RepositoryResult.Content(locked) }
            val vm = factory.itemViewModel("p1", "projects")
            runCurrent()

            assertEquals(LOCK, vm.state.value.calendarLock)
            val editable = vm.state.value.fields.associate { it.propertyKey to it.editable }
            assertEquals(false, editable["date"])
            assertEquals(true, editable["budget"])
            vm.onAction(ItemAction.Edit.Rename("Moved"))
            vm.onAction(ItemAction.Deletion.Request)
            runCurrent()
            assertNull(vm.state.value.deletion)
            assertTrue(fake.updates.isEmpty(), "${fake.updates}")
            vm.close()
        }
}
