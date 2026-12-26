package cz.alldots.app.presentation

import androidx.lifecycle.ViewModelStore
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.CalendarCatalogRepository
import cz.alldots.app.domain.CalendarInfo
import cz.alldots.app.domain.CalendarKind
import cz.alldots.app.domain.CalendarRepeat
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class NewCalendarItemViewModelTest : MainDispatcherTest() {
    private val repository = FakeCalendarRepository()
    private val catalog = FakeCatalogRepository()

    private var projects: RepositoryResult<List<ProjectRef>> = RepositoryResult.Content(
        listOf(
            ProjectRef("garden", "Garden", "#34C759"),
            ProjectRef("house", "House", "#FF3B30", spaceId = "s1", isShared = true),
            ProjectRef("board", "Board", spaceId = "s2", isShared = true, readOnly = true),
        ),
    )

    private fun viewModel(source: CalendarCatalogRepository = catalog) =
        CalendarViewModelFactory(
            repository,
            source,
            FakeInvitationRepository(),
            repository.changes,
            ScriptedInternetAccountRepository(),
            projects = { projects },
            me = { "me" },
        ).newCalendarItemViewModel("2026-10-17")

    private fun TestScope.loaded(): NewCalendarItemViewModel = viewModel().also { runCurrent() }

    private fun TestScope.effectsOf(vm: NewCalendarItemViewModel): List<NewItemEffect> {
        val received = mutableListOf<NewItemEffect>()
        backgroundScope.launch { vm.effects.collect { received += it } }
        return received
    }

    private fun event(
        title: String = "Lunch",
        timed: Boolean = true,
        start: Int = 12 * 60 + 5,
        hasEnd: Boolean = true,
        end: Int = 13 * 60,
        place: String = "Cafe",
        calendarId: String = "work",
    ) = NewItemAction.Create(NewItemKind.EVENT, title, "2026-10-17", timed, start, hasEnd, end, place, calendarId)

    @Test fun `starts loading and offers the own calendars`() = runTest(dispatcher) {
        val vm = viewModel()
        assertEquals(NewItemPhase.LOADING, vm.state.value.phase)
        assertEquals("2026-10-17", vm.state.value.defaultDay)
        runCurrent()
        assertEquals(NewItemPhase.EDITING, vm.state.value.phase)
        assertEquals(listOf("personal", "work"), vm.state.value.calendars.map { it.id })
        assertTrue(vm.state.value.calendars.first().isDefault)
        vm.close()
    }

    @Test fun `offers the writable account calendars but not the read-only ones`() = runTest(dispatcher) {
        catalog.calendars += listOf(accountCalendar("g1", "m1"), accountCalendar("g2", "m1", readOnly = true))
        val vm = viewModel()
        runCurrent()
        assertEquals(listOf("personal", "work", "g1"), vm.state.value.calendars.map { it.id })
        assertEquals("#0B8043", vm.state.value.calendars.last().color)
        vm.close()
    }

    @Test fun `the own calendars come first then each account's in the order they are listed`() = runTest(dispatcher) {
        catalog.calendars += listOf(
            synced("g1", "m1", "Family", "iCloud", "david@tresnak.cc"),
            synced("o1", "m2", "Team", "Outlook", "david@work.cz"),
            synced("g2", "m1", "Timelog", "iCloud", "david@tresnak.cc"),
            synced("x1", null, "Shared", null, null),
        )
        val state = loaded().also { it.close() }.state.value
        val icloud = NewItemAccount("m1", "iCloud", "david@tresnak.cc")
        assertEquals(
            listOf(null, icloud, NewItemAccount("m2", "Outlook", "david@work.cz"), NewItemAccount("", null, null)),
            state.groups.map { it.account },
        )
        assertEquals(
            listOf(listOf("personal", "work"), listOf("g1", "g2"), listOf("o1"), listOf("x1")),
            state.groups.map { group -> group.calendars.map { it.id } },
        )
        assertEquals(listOf(icloud, icloud), state.groups[1].calendars.map { it.account })
        assertEquals(listOf("personal", "work", "g1", "g2", "o1", "x1"), state.calendars.map { it.id })
    }

    @Test fun `read-only system and subscribed calendars are not offered and leave no empty group`() =
        runTest(dispatcher) {
            catalog.calendars += listOf(
                synced("g1", "m1", "Holidays", "iCloud", "a@icloud.com", readOnly = true),
                synced("o1", "m2", "Team", "Outlook", "b@work.cz"),
            )
            val state = loaded().also { it.close() }.state.value
            assertEquals(listOf(null, "m2"), state.groups.map { it.account?.id })
            assertEquals(listOf("personal", "work", "o1"), state.calendars.map { it.id })
        }

    @Test fun `a name another offered calendar has too is shown with its source`() = runTest(dispatcher) {
        catalog.calendars = listOf(
            own("own-personal", "Osobní"),
            own("own-family", "Rodina"),
            own("own-work", "Práce"),
            synced("g1", "m1", " osobní ", "iCloud", "david@tresnak.cc"),
            synced("g2", "m1", "Rodina", "iCloud", "david@tresnak.cc"),
            synced("g3", "m1", "Work", "iCloud", "david@tresnak.cc"),
            synced("g4", "m2", "Rodina", "Family", "family@icloud.com"),
            synced("g5", "m3", "Rodina", "Family", "anna@icloud.com"),
            synced("g6", "m4", "Rodina", null, "shared@example.com"),
            synced("g7", "m5", "Rodina", null, null),
        )
        val qualifiers = loaded().also { it.close() }.state.value.calendars.associate { it.id to it.qualifier }
        assertEquals(
            mapOf(
                "own-personal" to NewItemCalendarQualifier.OWN,
                "own-family" to NewItemCalendarQualifier.OWN,
                "own-work" to NewItemCalendarQualifier.NONE,
                "g1" to NewItemCalendarQualifier.ACCOUNT_NAME,
                "g2" to NewItemCalendarQualifier.ACCOUNT_NAME,
                "g3" to NewItemCalendarQualifier.NONE,
                "g4" to NewItemCalendarQualifier.ACCOUNT_ADDRESS,
                "g5" to NewItemCalendarQualifier.ACCOUNT_ADDRESS,
                "g6" to NewItemCalendarQualifier.ACCOUNT_ADDRESS,
                "g7" to NewItemCalendarQualifier.ACCOUNT_NAME,
            ),
            qualifiers,
        )
    }

    @Test fun `offers the calendar of each space the member may add to under the space and none of a viewer's`() =
        runTest(dispatcher) {
            catalog.calendars += listOf(
                spaceCalendar("shared-a", "s1", "Family"),
                spaceCalendar("shared-b", "s2", "Board", viewer = true),
                spaceCalendar("shared-c", "s3", "Team"),
                spaceCalendar("tasks-c", "s3", "Team", kind = CalendarKind.SYSTEM),
            )

            val state = loaded().also { it.close() }.state.value

            assertEquals(listOf(null, "s1", "s3"), state.groups.map { it.account?.id ?: it.space?.id })
            assertEquals(
                listOf(NewItemSpace("s1", "Family"), NewItemSpace("s3", "Team")),
                state.spaces,
            )
            assertEquals(listOf("personal", "work", "shared-a", "shared-c"), state.calendars.map { it.id })
            assertEquals(
                NewItemCalendarQualifier.SPACE,
                state.calendars.first { it.id == "shared-a" }.qualifier,
            )
            assertEquals(
                NewItemCalendarQualifier.NONE,
                state.calendars.first { it.id == "work" }.qualifier,
                "A space's calendar does not make an own calendar's name ambiguous",
            )
        }

    @Test fun `an event on a space's calendar is created in that space and one on an own calendar in no space`() =
        runTest(dispatcher) {
            catalog.calendars += spaceCalendar("shared-a", "s1", "Family")
            val vm = loaded()

            vm.onAction(event(calendarId = "shared-a"))
            runCurrent()
            assertEquals(Tenant.Space("s1"), repository.lastDraft?.tenant)
            assertEquals("shared-a", repository.lastDraft?.calendarId)

            val other = loaded()
            other.onAction(event(calendarId = "work"))
            runCurrent()
            assertEquals(Tenant.Personal, repository.lastDraft?.tenant)
            vm.close()
            other.close()
        }

    @Test fun `a task is created in the space it names with its repeat and in no space without one`() =
        runTest(dispatcher) {
            catalog.calendars += spaceCalendar("shared-a", "s1", "Family")
            val weekly = NewItemAction.Create(
                NewItemKind.TASK, "Water", "2026-10-17", false, 0, false, 0, "", "",
                repeat = NewItemRepeat.WEEKLY, spaceId = "s1",
            )

            val vm = loaded()
            vm.onAction(weekly)
            runCurrent()
            assertEquals(Tenant.Space("s1"), repository.lastDraft?.tenant)
            assertEquals(CalendarRepeat.WEEKLY, repository.lastDraft?.repeat)

            val other = loaded()
            other.onAction(weekly.copy(spaceId = ""))
            runCurrent()
            assertEquals(Tenant.Personal, repository.lastDraft?.tenant)
            vm.close()
            other.close()
        }

    @Test fun `an item can be undone whether it was created in the person's own tenant or in a space`() =
        runTest(dispatcher) {
            catalog.calendars += spaceCalendar("shared-a", "s1", "Family")
            val work = FakeWork()
            val recorded = mutableListOf<UndoKind>()
            backgroundScope.launch { work.undo.recorded.collect { recorded += it } }
            val factory = CalendarViewModelFactory(
                repository,
                catalog,
                FakeInvitationRepository(),
                repository.changes,
                ScriptedInternetAccountRepository(),
                items = work.itemRepository,
                undo = work.undo,
            )

            val inSpace = factory.newCalendarItemViewModel("2026-10-17").also { runCurrent() }
            inSpace.onAction(event(calendarId = "shared-a"))
            runCurrent()
            assertEquals(listOf(UndoKind.ADD_ITEM), recorded)

            val personal = factory.newCalendarItemViewModel("2026-10-17").also { runCurrent() }
            personal.onAction(event())
            runCurrent()
            assertEquals(listOf(UndoKind.ADD_ITEM, UndoKind.ADD_ITEM), recorded)
            inSpace.close()
            personal.close()
        }

    @Test fun `a task cannot be put in a space the member only reads or does not know and nothing is created`() =
        runTest(dispatcher) {
            catalog.calendars += listOf(
                spaceCalendar("shared-a", "s1", "Family"),
                spaceCalendar("shared-b", "s2", "Board", viewer = true),
            )
            val task = NewItemAction.Create(NewItemKind.TASK, "Pay", "2026-10-17", false, 0, false, 0, "", "")

            listOf("s2", "unknown").forEach { space ->
                val vm = loaded()
                vm.onAction(task.copy(spaceId = space))
                runCurrent()
                assertEquals(NewItemPhase.FAILED, vm.state.value.phase, space)
                assertEquals(FailureKind.REJECTED, vm.state.value.failure, space)
                vm.close()
            }
            assertTrue(repository.calls.none { it.startsWith("create") })
        }

    @Test fun `the form works when the calendars cannot be read`() = runTest(dispatcher) {
        catalog.listResult = unavailable
        val vm = loaded()
        assertEquals(NewItemPhase.EDITING, vm.state.value.phase)
        assertTrue(vm.state.value.calendars.isEmpty())
        vm.close()
    }

    @Test fun `an event is created with snapped times a place and its calendar`() = runTest(dispatcher) {
        val vm = loaded()
        val effects = effectsOf(vm)
        vm.onAction(event())
        assertEquals(NewItemPhase.SAVING, vm.state.value.phase)
        runCurrent()
        assertEquals(listOf(NewItemEffect.Created("new1")), effects)
        assertEquals("create EVENT Lunch 2026-10-17 12:00 13:00 Cafe work", repository.calls.last())
        vm.close()
    }

    @Test fun `an all day event and a task without a time carry no times`() = runTest(dispatcher) {
        val vm = loaded()
        vm.onAction(event(title = "Trip", timed = false, place = " ", calendarId = ""))
        runCurrent()
        assertEquals("create EVENT Trip 2026-10-17 null null null null", repository.calls.last())
        val task = NewItemAction.Create(NewItemKind.TASK, "Pay", "2026-10-17", false, 0, false, 0, "", "")
        val other = loaded()
        other.onAction(task)
        runCurrent()
        assertEquals("create TASK Pay 2026-10-17 null null null null", repository.calls.last())
        vm.close()
        other.close()
    }

    @Test fun `a task at a time has no end unless it gets one`() = runTest(dispatcher) {
        val vm = loaded()
        vm.onAction(NewItemAction.Create(NewItemKind.TASK, "Call", "2026-10-17", true, 14 * 60, false, 0, "", ""))
        runCurrent()
        assertEquals("create TASK Call 2026-10-17 14:00 null null null", repository.calls.last())
        vm.close()
    }

    @Test fun `a form that cannot work fails without asking the server`() = runTest(dispatcher) {
        val vm = loaded()
        vm.onAction(event(title = "  "))
        assertEquals(NewItemPhase.SAVING, vm.state.value.phase)
        runCurrent()
        assertEquals(NewItemPhase.FAILED, vm.state.value.phase)
        assertEquals(FailureKind.REJECTED, vm.state.value.failure)
        vm.onAction(event(start = 13 * 60, end = 12 * 60))
        assertEquals(NewItemPhase.FAILED, vm.state.value.phase)
        vm.onAction(NewItemAction.Create(NewItemKind.EVENT, "Lunch", "never", false, 0, false, 0, "", ""))
        assertEquals(FailureKind.REJECTED, vm.state.value.failure)
        assertTrue(repository.calls.none { it.startsWith("create") })
        vm.close()
    }

    @Test fun `an edit takes the failure away and a server failure is shown`() = runTest(dispatcher) {
        val vm = loaded()
        vm.onAction(event(title = ""))
        runCurrent()
        vm.onAction(NewItemAction.Edited)
        assertEquals(NewItemPhase.EDITING, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        repository.writeResult = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        vm.onAction(event())
        runCurrent()
        assertEquals(NewItemPhase.FAILED, vm.state.value.phase)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)
        vm.close()
    }

    @Test fun `a refusal by the server is an unexpected failure not the form message`() = runTest(dispatcher) {
        val vm = loaded()
        repository.writeResult = RepositoryResult.Failure(FailureKind.REJECTED)
        vm.onAction(event())
        runCurrent()
        assertEquals(NewItemPhase.FAILED, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `the same form sent again after a failure keeps its submission key`() = runTest(dispatcher) {
        val vm = loaded()
        val effects = effectsOf(vm)
        val keys = mutableListOf<String?>()
        val answers: List<RepositoryResult<Unit>> =
            listOf(unavailable, RepositoryResult.Failure(FailureKind.REJECTED), RepositoryResult.Content(Unit))
        for (answer in answers) {
            repository.writeResult = answer
            vm.onAction(event())
            runCurrent()
            keys += repository.lastDraft?.submissionKey
        }
        assertEquals(1, keys.distinct().size)
        assertEquals(listOf(NewItemEffect.Created("new1")), effects)
        vm.close()
    }

    @Test fun `an edit or a different form starts a new submission key`() = runTest(dispatcher) {
        val vm = loaded()
        repository.writeResult = unavailable
        val keys = mutableListOf<String?>()
        val sends = listOf(
            listOf(event()),
            listOf(NewItemAction.Edited, event()),
            listOf(event(title = "Dinner")),
            listOf(event(calendarId = "personal")),
        )
        for (actions in sends) {
            actions.forEach(vm::onAction)
            runCurrent()
            keys += repository.lastDraft?.submissionKey
        }
        assertEquals(4, keys.filterNotNull().distinct().size)
        vm.close()
    }

    @Test fun `a new sheet submits under a key of its own`() = runTest(dispatcher) {
        val keys = List(2) {
            val vm = loaded()
            vm.onAction(event())
            runCurrent()
            vm.close()
            repository.lastDraft?.submissionKey
        }
        assertEquals(2, keys.filterNotNull().distinct().size)
    }

    @Test fun `a second create is ignored while the first is saved`() = runTest(dispatcher) {
        val vm = loaded()
        vm.onAction(event())
        vm.onAction(event(title = "Other"))
        runCurrent()
        assertEquals(1, repository.calls.count { it.startsWith("create") })
        vm.close()
    }

    @Test fun `a thrown exception while reading the calendars leaves the form usable`() = runTest(dispatcher) {
        val failing = object : CalendarCatalogRepository by catalog {
            override suspend fun calendars(): RepositoryResult<List<CalendarInfo>> = error("boom")
        }
        val vm = viewModel(failing)
        runCurrent()
        assertEquals(NewItemPhase.EDITING, vm.state.value.phase)
        assertTrue(vm.state.value.calendars.isEmpty())
        vm.close()
    }

    @Test fun `closing ignores actions and clearing the store closes it too`() = runTest(dispatcher) {
        val store = ViewModelStore()
        val vm = store.provide { viewModel() }
        runCurrent()
        store.clear()
        assertTrue(vm.isClosed)
        vm.onAction(event())
        runCurrent()
        assertTrue(repository.calls.none { it.startsWith("create") })
    }

    @Test fun `the projects offered are those the person may write to in the order of the catalog`() =
        runTest(dispatcher) {
            val state = loaded().also { it.close() }.state.value

            assertEquals(listOf("garden", "house"), state.projects.map { it.id })
        }

    @Test fun `projects that cannot be read leave a working form`() = runTest(dispatcher) {
        projects = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val vm = loaded()
        val effects = effectsOf(vm)

        assertEquals(NewItemPhase.EDITING, vm.state.value.phase)
        assertTrue(vm.state.value.projects.isEmpty())
        vm.onAction(event())
        runCurrent()

        assertEquals(listOf(NewItemEffect.Created("new1")), effects)
        vm.close()
    }

    @Test fun `no calendar of a shared project is offered and one of a space made by hand stays`() =
        runTest(dispatcher) {
            catalog.calendars += listOf(
                spaceCalendar("of-house", "s1", "House").copy(sharedProjectId = "house"),
                spaceCalendar("by-hand", "s3", "Team"),
            )

            val state = loaded().also { it.close() }.state.value

            assertEquals(listOf("personal", "work", "by-hand"), state.calendars.map { it.id })
            assertEquals(listOf(NewItemSpace("s3", "Team")), state.spaces)
        }

    @Test fun `the project alone decides where an item is created and on which calendar`() = runTest(dispatcher) {
        catalog.calendars += spaceCalendar("by-hand", "s3", "Team")
        data class Row(
            val project: String,
            val calendar: String,
            val tenant: Tenant,
            val sent: String?,
            val space: String?,
            val spaceName: String = "",
        )
        listOf(
            Row("", "work", Tenant.Personal, "work", null),
            Row("", "by-hand", Tenant.Space("s3"), "by-hand", "s3"),
            Row("garden", "work", Tenant.Personal, "work", null),
            Row("garden", "", Tenant.Personal, null, null),
            Row("garden", "by-hand", Tenant.Personal, null, null),
            Row("house", "work", Tenant.Space("s1"), null, "s1", spaceName = "s3"),
        ).forEach { row ->
            NewItemKind.entries.forEach { kind ->
                val vm = loaded()
                val effects = effectsOf(vm)

                vm.onAction(
                    event(calendarId = row.calendar)
                        .copy(kind = kind, projectId = row.project, spaceId = row.spaceName),
                )
                runCurrent()

                val draft = checkNotNull(repository.lastDraft)
                // Without a project a task goes by the space it names, not by the calendar.
                val byCalendarOnly = row.project.isEmpty() && kind == NewItemKind.TASK
                val tenant = if (byCalendarOnly) Tenant.Personal else row.tenant
                assertEquals(tenant, draft.tenant, "$row $kind")
                assertEquals(row.sent, draft.calendarId.takeUnless { byCalendarOnly && row.sent == null }, "$row $kind")
                assertEquals(row.project.ifEmpty { null }, draft.projectId, "$row $kind")
                val space = (tenant as? Tenant.Space)?.id
                assertEquals(listOf<NewItemEffect>(NewItemEffect.Created("new1", space)), effects, "$row $kind")
                vm.close()
            }
        }
    }

    @Test fun `a draft of a project has its colour`() = runTest(dispatcher) {
        val vm = loaded()

        vm.onAction(event().copy(projectId = "house"))
        runCurrent()

        assertEquals("#FF3B30", repository.lastDraft?.projectColor)
        vm.close()
    }

    @Test fun `a project that is not offered sends nothing`() = runTest(dispatcher) {
        listOf("board", "unknown").forEach { project ->
            val vm = loaded()

            vm.onAction(event().copy(projectId = project))
            runCurrent()

            assertEquals(NewItemPhase.FAILED, vm.state.value.phase, project)
            assertEquals(FailureKind.REJECTED, vm.state.value.failure, project)
            assertNull(repository.lastDraft, project)
            vm.close()
        }
    }

    @Test fun `the same form keeps its key and another project makes a new one`() = runTest(dispatcher) {
        repository.writeResult = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val vm = loaded()
        fun keyOf(project: String): String {
            vm.onAction(event().copy(projectId = project))
            runCurrent()
            return checkNotNull(repository.lastDraft).submissionKey
        }

        val first = keyOf("house")
        assertEquals(first, keyOf("house"))
        assertNotEquals(first, keyOf("garden"))
        vm.close()
    }

    @Test fun `only a chosen assignee of a task of a shared project is sent`() = runTest(dispatcher) {
        data class Row(val kind: NewItemKind, val project: String, val chosen: List<String>?, val sent: List<String>?)
        listOf(
            Row(NewItemKind.TASK, "house", null, null),
            Row(NewItemKind.TASK, "house", listOf("me", "eva"), listOf("me", "eva")),
            Row(NewItemKind.TASK, "house", emptyList(), emptyList()),
            Row(NewItemKind.EVENT, "house", listOf("eva"), null),
            Row(NewItemKind.TASK, "garden", listOf("eva"), null),
            Row(NewItemKind.TASK, "", listOf("eva"), null),
        ).forEach { row ->
            val vm = loaded()
            assertEquals("me", vm.state.value.me)

            vm.onAction(event().copy(kind = row.kind, projectId = row.project, assignees = row.chosen))
            runCurrent()

            assertEquals(row.sent, checkNotNull(repository.lastDraft).assignees, "$row")
            vm.close()
        }
    }

    @Test fun `a task made for others only is not shown in the calendar before the next read`() = runTest(dispatcher) {
        val shown = mutableListOf<String>()
        backgroundScope.launch { repository.changes.created.collect { shown += it.title } }
        listOf("theirs" to listOf("eva"), "shared" to listOf("eva", "me"), "nobody's" to emptyList())
            .forEach { (title, assignees) ->
                val vm = loaded()

                vm.onAction(event(title).copy(kind = NewItemKind.TASK, projectId = "house", assignees = assignees))
                runCurrent()

                vm.close()
            }

        assertEquals(listOf("shared", "nobody's"), shown)
    }

    private fun own(id: String, name: String) = calendarInfo(id).copy(name = name)

    private fun spaceCalendar(
        id: String,
        spaceId: String,
        spaceName: String,
        viewer: Boolean = false,
        kind: CalendarKind = CalendarKind.OWN,
    ) = calendarInfo(id, kind = kind).copy(
        name = "Shared",
        tenant = Tenant.Space(spaceId),
        spaceName = spaceName,
        memberReadOnly = viewer,
    )

    private fun synced(
        id: String,
        accountId: String?,
        name: String,
        accountName: String?,
        address: String?,
        readOnly: Boolean = false,
    ) = accountCalendar(id, accountId, readOnly).copy(name = name, accountName = accountName, accountAddress = address)
}
