package cz.alldots.app.presentation

import cz.alldots.app.core.EventResponse
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.core.TaskReminder
import cz.alldots.app.core.TasksTab
import cz.alldots.app.core.TimelineVisibility
import cz.alldots.app.domain.CalendarInfo
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.SyncChanges
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

private val SPACE = Tenant.Space("s1")
private const val TOMORROW = "2026-10-17"

/** The values of a space that are the person's own: writing one leaves the item's version as it is. */
@OptIn(ExperimentalCoroutinesApi::class)
class OwnValuesReadAgainTest : MainDispatcherTest() {
    private val fake = FakeWork()
    private val shared = SharedProjectsFixture(fake)

    /** What the server holds of the tasks: an own order leaves the version, a new day moves it. */
    private fun serve(vararg tasks: WorkItem) {
        shared.tasks = tasks.toList()
        fake.onLoad = { _, id -> RepositoryResult.Content(shared.tasks.first { it.id == id }) }
        fake.onUpdate = { item, change ->
            val held = shared.tasks.first { it.id == item.id }
            val stored = if (change is ItemChange.Arrange) {
                val ordered = held.copy(manualOrder = change.order)
                change.schedule?.let {
                    ordered.copy(schedule = it, effectiveDate = it.date, version = "${held.version}+")
                } ?: ordered
            } else {
                held.copy(flagged = assertIs<ItemChange.Flagged>(change).flagged, version = "${held.version}+")
            }
            shared.tasks = shared.tasks.map { if (it.id == stored.id) stored else it }
            RepositoryResult.Content(stored)
        }
    }

    private fun task(id: String, order: Double, date: String = WORK_TODAY) =
        aTask(id, date = date, project = SHARED_PROJECT, assignees = listOf("u1")).inSpace().copy(manualOrder = order)

    private fun TestScope.list(tab: TasksTab = TasksTab.TODAY): TasksViewModel {
        val vm = fake.factory(lists = shared.lists, me = { "u1" }, directoryOf = shared::directoryOf)
            .tasksViewModel({ WORK_TODAY }, TasksStart(tab))
        runCurrent()
        return vm
    }

    private fun TasksViewModel.ids() = state.value.groups.flatMap { it.rows }.map { it.id }
    private fun TasksViewModel.row(id: String) = state.value.groups.flatMap { it.rows }.first { it.id == id }

    private fun TestScope.dragAbove(vm: TasksViewModel, id: String, below: String) {
        val section = vm.state.value.groups.first { group -> group.rows.any { it.id == below } }.kind
        vm.onAction(TasksAction.MoveTask(id, section, null, below, null))
        runCurrent()
    }

    private fun TestScope.refresh(vm: TasksViewModel) {
        vm.onAction(TasksAction.Refresh)
        runCurrent()
    }

    /** A value [written] on its screen and then [read] as another one at the same version. */
    private class Row(val name: String, val read: Any?, val shown: suspend TestScope.() -> Any?)

    private suspend fun TestScope.sheet(
        item: WorkItem,
        action: ItemDetailsAction,
        stored: (WorkItem, ItemChange) -> WorkItem,
        elsewhere: (WorkItem) -> WorkItem,
        shown: (ItemDetailsState) -> Any?,
    ): Any? {
        var held = item.inSpace()
        fake.onLoad = { _, _ -> RepositoryResult.Content(held) }
        fake.onUpdate = { current, change ->
            held = stored(current, change)
            RepositoryResult.Content(held)
        }
        val vm = fake.factory(accessAs(SpaceRole.EDITOR), directoryOf()).itemDetailsViewModel(item.kind, item.id)
        runCurrent()
        vm.onAction(action)
        runCurrent()
        assertEquals(1, fake.updates.size)
        held = elsewhere(held)
        fake.elsewhere.emit(Unit)
        runCurrent()
        return shown(vm.state.value).also { vm.close() }
    }

    private suspend fun TestScope.page(key: String, action: ItemAction, elsewhere: FieldValue): FieldContent {
        val collections = FakeCollections()
        var held = treeProject("p4", "Other project", tags = listOf("work")).copy(tenant = SPACE, shared = true)
        collections.schemaAnswer = { RepositoryResult.Content(testSchema.withDatabase(nestedProjectsDb)) }
        collections.itemAnswer = { RepositoryResult.Content(held) }
        collections.updateAnswer = {
            held = held.copy(values = held.values + collections.updates.last().third.written())
            RepositoryResult.Content(held)
        }
        val factory = CollectionViewModelFactory(collections, collections, access = accessAs(SpaceRole.EDITOR))
        val vm = factory.itemViewModel("p4", "projects")
        runCurrent()
        vm.onAction(action)
        runCurrent()
        assertEquals(1, collections.updates.size)
        held = held.copy(values = held.values + (key to elsewhere))
        vm.onAction(ItemAction.Refresh)
        runCurrent()
        return vm.state.value.fields.single { it.propertyKey == key }.content.also { vm.close() }
    }

    private fun Map<String, FieldValue?>.written() = mapNotNull { (key, value) -> value?.let { key to it } }

    private suspend fun TestScope.calendars(
        action: CalendarListAction,
        elsewhere: (CalendarInfo) -> CalendarInfo,
        shown: (CalendarRow) -> Boolean,
    ): Boolean {
        val catalog = FakeCatalogRepository()
        catalog.calendars = listOf(calendarInfo("family", tenant = SPACE, spaceName = "Family"))
        val vm = CalendarViewModelFactory(
            FakeCalendarRepository(catalog.changes),
            catalog,
            FakeInvitationRepository(),
            catalog.changes,
            ScriptedInternetAccountRepository(list = MailCall(mailContent(emptyList()))),
            sync = SyncChanges(),
        ).calendarListViewModel()
        runCurrent()
        vm.onAction(action)
        runCurrent()
        assertEquals(1, catalog.calls.count { it.startsWith("edit ") })
        catalog.calendars = catalog.calendars.map(elsewhere)
        vm.onAction(CalendarListAction.Refresh)
        runCurrent()
        return shown(vm.state.value.calendars.single()).also { vm.close() }
    }

    private fun reminded(item: WorkItem, change: ItemChange) =
        item.copy(reminder = assertIs<ItemChange.Reminder>(change).reminder)

    private val meeting = aTask("e1").copy(kind = ItemKind.EVENT)
    private val timed = aTask("t1", from = "14:00").copy(schedule = Schedule(WORK_TODAY, "14:00", null))

    private val rows = listOf(
        Row("order in the list", listOf("a", "b")) {
            serve(task("a", 1.0), task("b", 2.0))
            val vm = list()
            dragAbove(vm, "b", "a")
            assertEquals(listOf("b", "a"), vm.ids())
            shared.tasks = listOf(task("a", 1.0), task("b", 5.0))
            refresh(vm)
            vm.ids().also { vm.close() }
        },
        Row("reminder", TaskReminder.OFF) {
            sheet(
                timed,
                ItemDetailsAction.SetReminder(TaskReminder.NOTIFICATION),
                ::reminded,
                { it.copy(reminder = TaskReminder.OFF) },
            ) { it.reminder }
        },
        Row("alarm", TaskReminder.NOTIFICATION) {
            sheet(
                timed,
                ItemDetailsAction.SetReminder(TaskReminder.ALARM),
                ::reminded,
                { it.copy(reminder = TaskReminder.NOTIFICATION) },
            ) { it.reminder }
        },
        Row("alert", 30) {
            sheet(
                meeting,
                ItemDetailsAction.SetAlert(5),
                { item, change -> item.copy(alertMinutes = assertIs<ItemChange.Alert>(change).minutes) },
                { it.copy(alertMinutes = 30) },
            ) { it.alertMinutes }
        },
        Row("travel time", 90) {
            sheet(
                meeting,
                ItemDetailsAction.SetTravel(60),
                { item, change -> item.copy(travelMinutes = assertIs<ItemChange.Travel>(change).minutes) },
                { it.copy(travelMinutes = 90) },
            ) { it.travelMinutes }
        },
        Row("answer", EventResponse.DECLINED) {
            sheet(
                meeting,
                ItemDetailsAction.SetResponse(EventResponse.ACCEPTED),
                { item, change -> item.copy(response = assertIs<ItemChange.Response>(change).response) },
                { it.copy(response = EventResponse.DECLINED) },
            ) { it.response }
        },
        Row("private note", "Theirs") {
            sheet(
                meeting,
                ItemDetailsAction.SetPrivateNote("Mine"),
                { item, change -> item.copy(privateNote = assertIs<ItemChange.PrivateNote>(change).text) },
                { it.copy(privateNote = "Theirs") },
            ) { it.privateNote }
        },
        Row("in my day", false) {
            sheet(
                aTask("t1", assignees = listOf("u2")),
                ItemDetailsAction.SetInMyDay(true),
                { item, change ->
                    val shown = assertIs<ItemChange.InMyDay>(change).shown
                    item.copy(timelineVisibility = if (shown) TimelineVisibility.SHOWN else TimelineVisibility.HIDDEN)
                },
                { it.copy(timelineVisibility = TimelineVisibility.HIDDEN) },
            ) { it.inMyDay }
        },
        Row("pin of a project", FieldContent.Flag(false)) {
            page("pinned", ItemAction.Edit.SetFlag("pinned", true), FieldValue.Flag(false))
        },
        Row("areas of a shared project", emptyList<String>()) {
            val content = page("tags", ItemAction.Edit.ToggleChoice("tags", "home"), FieldValue.Choices(emptyList()))
            (content as? FieldContent.Choices)?.options.orEmpty().map { it.key }
        },
        Row("notifications of a calendar", true) {
            calendars(
                CalendarListAction.Change.SetNotify("family", false),
                { it.copy(notify = true) },
            ) { it.notify }
        },
        Row("visibility of a calendar", false) {
            calendars(
                CalendarListAction.Change.ToggleHidden("family"),
                { it.copy(hidden = false) },
            ) { it.hidden }
        },
    )

    @Test fun `a later read at the same version shows what was changed elsewhere on every screen`() =
        runTest(dispatcher) {
            val wrong = rows.mapNotNull { row ->
                fake.updates.clear()
                val shown = row.shown(this)
                "${row.name}: $shown".takeIf { shown != row.read }
            }
            assertEquals(emptyList(), wrong)
        }

    @Test fun `a dragged order of a shared task is taken back and repeated at once`() = runTest(dispatcher) {
        serve(task("a", 1.0), task("b", 2.0))
        val vm = list()
        dragAbove(vm, "b", "a")
        assertEquals(listOf("b", "a"), vm.ids())

        fake.undo.undo()
        runCurrent()
        assertEquals(listOf("a", "b"), vm.ids())

        fake.undo.redo()
        runCurrent()
        assertEquals(listOf("b", "a"), vm.ids())
        vm.close()
    }

    @Test fun `a shared task dragged to another day keeps it over an older read`() = runTest(dispatcher) {
        val before = listOf(task("a", 1.0, TOMORROW), task("b", 2.0))
        serve(*before.toTypedArray())
        val write = fake.onUpdate
        lateinit var moved: WorkItem
        // The device answers the read that follows the write with what it held before.
        fake.onUpdate = { item, change ->
            write(item, change).also {
                moved = assertIs<RepositoryResult.Content<WorkItem>>(it).value
                shared.tasks = before
            }
        }
        val vm = list(TasksTab.ALL)
        dragAbove(vm, "b", "a")
        assertEquals(TOMORROW, moved.schedule.date)
        assertEquals("v1+", moved.version)

        refresh(vm)
        assertEquals(TOMORROW, vm.row("b").date)
        assertEquals(listOf("b", "a"), vm.ids())

        shared.tasks = listOf(before.first(), moved.copy(manualOrder = 5.0))
        refresh(vm)
        assertEquals(listOf("a", "b"), vm.ids())
        vm.close()
    }

    @Test fun `a shared task flagged and then dragged keeps both over a read from before the flag`() =
        runTest(dispatcher) {
            val before = listOf(task("a", 1.0), task("b", 2.0))
            serve(*before.toTypedArray())
            val vm = list()
            vm.onAction(TasksAction.FlagTask("b", flagged = true))
            runCurrent()
            dragAbove(vm, "b", "a")
            val stored = shared.tasks.first { it.id == "b" }

            shared.tasks = before
            refresh(vm)
            assertEquals(true, vm.row("b").flagged)
            assertEquals(listOf("b", "a"), vm.ids())

            shared.tasks = listOf(before.first(), stored.copy(manualOrder = 5.0))
            refresh(vm)
            assertEquals(listOf("a", "b"), vm.ids())
            vm.close()
        }

    @Test fun `a dragged order of a personal task stays over an older read`() = runTest(dispatcher) {
        val before = listOf(
            aTask("a").copy(manualOrder = 1.0),
            aTask("b").copy(manualOrder = 2.0),
        )
        serve(*before.toTypedArray())
        fake.onUpdate = { item, change ->
            val order = assertIs<ItemChange.Arrange>(change).order
            RepositoryResult.Content(item.copy(manualOrder = order, version = "v2"))
        }
        val vm = list()
        dragAbove(vm, "b", "a")

        refresh(vm)

        assertEquals(listOf("b", "a"), vm.ids())
        vm.close()
    }
}
