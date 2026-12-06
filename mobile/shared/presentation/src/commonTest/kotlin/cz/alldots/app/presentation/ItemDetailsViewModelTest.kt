package cz.alldots.app.presentation

import androidx.lifecycle.ViewModelStore
import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.LinkState
import cz.alldots.app.core.LinkedValue
import cz.alldots.app.core.RepeatFrequency
import cz.alldots.app.core.RepeatRule
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.core.ValueLink
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.SeriesPlace
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class ItemDetailsViewModelTest : MainDispatcherTest() {
    private val fake = FakeWork()
    private val karel = EntityRef("u1", "Karel")

    private val invoice = aTask("t1", from = "14:00", project = WORK_PROJECT, flagged = true).copy(
        title = "Odeslat fakturu",
        description = "Za září",
        schedule = Schedule(WORK_TODAY, "14:00", "15:30"),
        repeat = TaskRepeat.DAILY,
        people = listOf(karel),
        files = listOf(EntityRef("f1", "Faktura.pdf")),
        hostEvents = listOf(EntityRef("e1", "Zubař")),
        projectLink = ValueLink(LinkState.INHERITED, "Schůzka"),
        peopleLink = ValueLink(LinkState.BROKEN, "Schůzka", brokenBySemp = true),
    )
    private val meeting = invoice.copy(
        kind = ItemKind.EVENT,
        id = "e1",
        place = "Kancelář",
        company = EntityRef("c1", "Novák Web"),
        status = TaskStatus.NOT_DONE,
    )

    private fun task(item: WorkItem = invoice) {
        fake.onLoad = { _, _ -> RepositoryResult.Content(item) }
    }

    private fun sheet(kind: ItemKind = ItemKind.TASK, id: String = "t1") = fake.factory().itemDetailsViewModel(kind, id)

    @Test fun `a task is shown with everything it has`() = runTest(dispatcher) {
        task()
        val vm = sheet()
        assertEquals(ItemDetailsPhase.LOADING, vm.state.value.phase)
        runCurrent()

        val state = vm.state.value
        assertEquals(ItemDetailsPhase.CONTENT, state.phase)
        assertEquals(ItemKind.TASK, state.kind)
        assertEquals("Odeslat fakturu", state.title)
        assertFalse(state.done)
        assertEquals("Za září", state.description)
        assertTrue(state.flagged)
        assertEquals(WORK_TODAY, state.date)
        assertEquals("14:00", state.timeFrom)
        assertEquals("15:30", state.timeTo)
        assertEquals(90, state.lengthMinutes)
        assertFalse(state.allDay)
        assertEquals(TaskRepeat.DAILY, state.repeat)
        assertEquals("Alldots iOS", state.project?.title)
        assertEquals(listOf(karel), state.people)
        assertEquals(listOf("Faktura.pdf"), state.files.map { it.title })
        assertEquals(listOf("Zubař"), state.hostEvents.map { it.title })
        assertEquals(LinkState.INHERITED, state.projectLink?.state)
        assertTrue(state.peopleLink?.brokenBySemp == true)
        vm.close()
    }

    @Test fun `an event without a start time is all day and shows its place and company`() = runTest(dispatcher) {
        task(meeting.copy(schedule = Schedule(WORK_TODAY, null, null, "2026-10-18")))
        val vm = sheet(ItemKind.EVENT, "e1")
        runCurrent()

        val state = vm.state.value
        assertTrue(state.allDay)
        assertEquals("Kancelář", state.place)
        assertEquals("Novák Web", state.company?.title)
        assertEquals("2026-10-18", state.endDate)
        assertNull(state.lengthMinutes)
        vm.close()
    }

    @Test fun `a failed load is an error and retry loads again`() = runTest(dispatcher) {
        val vm = sheet()
        runCurrent()
        assertEquals(ItemDetailsPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.NOT_FOUND, vm.state.value.failure)

        task()
        vm.onAction(ItemDetailsAction.Retry)
        assertEquals(ItemDetailsPhase.LOADING, vm.state.value.phase)
        runCurrent()
        assertEquals(ItemDetailsPhase.CONTENT, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `an unexpected exception while loading is unavailable`() = runTest(dispatcher) {
        fake.onLoad = { _, _ -> error("boom") }
        val vm = sheet()
        runCurrent()

        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)
        vm.close()
    }

    @Test fun `a title is written trimmed and a blank one is not written`() = runTest(dispatcher) {
        task()
        val vm = sheet()
        runCurrent()

        vm.onAction(ItemDetailsAction.SetTitle("   "))
        runCurrent()
        assertTrue(fake.updates.isEmpty())
        vm.onAction(ItemDetailsAction.SetTitle(" Nový "))
        assertEquals("Nový", vm.state.value.title)
        runCurrent()

        assertEquals(ItemChange.Title("Nový"), fake.updates.single().second)
        assertEquals("v1", fake.updates.single().first.version)
        vm.close()
    }

    @Test fun `a title with line breaks is written on one line`() = runTest(dispatcher) {
        task()
        val vm = sheet()
        runCurrent()

        vm.onAction(ItemDetailsAction.SetTitle("Nový\nnázev\n"))
        assertEquals("Nový název", vm.state.value.title)
        runCurrent()

        assertEquals(ItemChange.Title("Nový název"), fake.updates.single().second)
        vm.close()
    }

    @Test fun `ticking the task off shows at once and tells the open lists`() = runTest(dispatcher) {
        task()
        val vm = sheet()
        runCurrent()
        val announced = mutableListOf<Unit>()
        val listener = launch { fake.changes.events.collect { announced += it } }
        runCurrent()
        fake.onUpdate = { item, _ -> RepositoryResult.Content(item.copy(status = TaskStatus.DONE, version = "v2")) }

        vm.onAction(ItemDetailsAction.ToggleDone)
        assertTrue(vm.state.value.done)
        runCurrent()

        assertEquals(ItemChange.Done(true), fake.updates.single().second)
        assertEquals(1, announced.size)
        assertTrue(vm.state.value.done)
        listener.cancel()
        vm.close()
    }

    @Test fun `giving a task up writes won't do and ticking a given-up task opens it again`() = runTest(dispatcher) {
        data class Case(
            val from: TaskStatus,
            val action: ItemDetailsAction,
            val change: ItemChange,
            val to: TaskStatus,
            val skipped: Boolean,
        )
        val cases = listOf(
            Case(TaskStatus.NOT_DONE, ItemDetailsAction.Skip, ItemChange.WontDo, TaskStatus.WONT_DO, skipped = true),
            Case(TaskStatus.WONT_DO, ItemDetailsAction.ToggleDone, ItemChange.Done(false), TaskStatus.NOT_DONE, false),
        )
        for (case in cases) {
            fake.updates.clear()
            task(invoice.copy(status = case.from))
            val vm = sheet()
            runCurrent()
            fake.onUpdate = { item, _ -> RepositoryResult.Content(item.copy(status = case.to, version = "v2")) }

            vm.onAction(case.action)
            runCurrent()

            assertEquals(case.change, fake.updates.single().second, "$case")
            assertEquals(case.skipped, vm.state.value.skipped, "$case")
            assertEquals(false, vm.state.value.done, "$case")
            vm.close()
        }
    }

    @Test fun `text and flag edits are written as they are`() = runTest(dispatcher) {
        task(meeting)
        val vm = sheet(ItemKind.EVENT, "e1")
        runCurrent()

        vm.onAction(ItemDetailsAction.SetDescription("Nový popis"))
        vm.onAction(ItemDetailsAction.SetPlace("Praha"))
        vm.onAction(ItemDetailsAction.SetFlagged(false))
        vm.onAction(ItemDetailsAction.SetRepeat(TaskRepeat.WEEKLY))
        runCurrent()

        assertEquals(
            listOf(
                ItemChange.Description("Nový popis"),
                ItemChange.Place("Praha"),
                ItemChange.Flagged(false),
                ItemChange.Repeat(TaskRepeat.WEEKLY),
            ),
            fake.updates.map { it.second },
        )
        vm.close()
    }

    @Test fun `a composed rule is written as custom and is shown at once`() = runTest(dispatcher) {
        task()
        val vm = sheet()
        runCurrent()
        val rule = RepeatRule(RepeatFrequency.WEEKLY, interval = 2, weekdays = listOf(1, 5))

        vm.onAction(ItemDetailsAction.SetRepeatRule(rule))
        // Custom is only ever set with its rule.
        vm.onAction(ItemDetailsAction.SetRepeat(TaskRepeat.CUSTOM))
        runCurrent()

        assertEquals(listOf<ItemChange>(ItemChange.Repeat(TaskRepeat.CUSTOM, rule)), fake.updates.map { it.second })
        vm.close()
    }

    @Test fun `only an open stored occurrence of a repeating task skips to its next day`() = runTest(dispatcher) {
        val rule = RepeatRule(RepeatFrequency.DAILY)
        for ((item, skips) in listOf(
            invoice.copy(repeatRule = rule) to true,
            // An occurrence the calendar projects is not stored yet.
            invoice.copy(id = "s1@2026-12-17", repeatRule = rule) to false,
            invoice.copy(repeatRule = rule, status = TaskStatus.DONE) to false,
            invoice.copy(repeat = TaskRepeat.NONE, repeatRule = null) to false,
        )) {
            fake.updates.clear()
            task(item)
            val vm = sheet()
            runCurrent()
            assertEquals(skips, vm.state.value.canSkipOccurrence, "$item")

            vm.onAction(ItemDetailsAction.SkipOccurrence)
            runCurrent()

            val expected = if (skips) listOf<ItemChange>(ItemChange.SkipOccurrence) else emptyList()
            assertEquals(expected, fake.updates.map { it.second })
            vm.close()
        }
    }

    @Test fun `turning repeat off drops the rule at once and the skip is no longer offered`() = runTest(dispatcher) {
        task(invoice.copy(repeat = TaskRepeat.DAILY, repeatRule = RepeatRule(RepeatFrequency.DAILY)))
        val vm = sheet()
        runCurrent()
        assertTrue(vm.state.value.canSkipOccurrence)

        vm.onAction(ItemDetailsAction.SetRepeat(TaskRepeat.NONE))

        assertEquals(TaskRepeat.NONE, vm.state.value.repeat)
        assertNull(vm.state.value.repeatRule)
        assertFalse(vm.state.value.canSkipOccurrence)
        vm.close()
    }

    @Test fun `the schedule rules of a task`() = runTest(dispatcher) {
        task()
        val vm = sheet()
        runCurrent()
        fun changes() = fake.updates.map { (it.second as ItemChange.Reschedule).schedule }

        vm.onAction(ItemDetailsAction.SetTimeFrom("16:00"))
        runCurrent()
        vm.onAction(ItemDetailsAction.SetTimeTo("10:00"))
        runCurrent()
        vm.onAction(ItemDetailsAction.SetEnded(false))
        runCurrent()
        vm.onAction(ItemDetailsAction.SetTimed(false))
        runCurrent()
        vm.onAction(ItemDetailsAction.SetDate(null))
        runCurrent()

        // The fake answers each write with the item as the write left it, so each edit builds on the one before.
        assertEquals(
            listOf(
                Schedule(WORK_TODAY, "16:00", "17:30"),
                Schedule(WORK_TODAY, "16:00", "16:05"),
                Schedule(WORK_TODAY, "16:00", null),
                Schedule(WORK_TODAY, null, null),
                Schedule(null, null, null),
            ),
            changes(),
        )
        vm.close()
    }

    @Test fun `an unchanged schedule is not written and the switches turn on their defaults`() = runTest(dispatcher) {
        task(invoice.copy(schedule = Schedule(WORK_TODAY, null, null)))
        val vm = sheet()
        runCurrent()

        vm.onAction(ItemDetailsAction.SetTimed(false))
        vm.onAction(ItemDetailsAction.SetEnded(true))
        vm.onAction(ItemDetailsAction.SetAllDay(true))
        runCurrent()
        assertTrue(fake.updates.isEmpty(), "Nothing to turn off, no end without a start, no all day for a task")

        vm.onAction(ItemDetailsAction.SetTimed(true))
        vm.onAction(ItemDetailsAction.SetDate("2026-10-20"))
        runCurrent()
        assertEquals(
            listOf(Schedule(WORK_TODAY, "09:00", null), Schedule("2026-10-20", "09:00", null)),
            fake.updates.map { (it.second as ItemChange.Reschedule).schedule },
        )
        vm.close()
    }

    @Test fun `an event keeps its day and switches between all day and an hour from nine`() = runTest(dispatcher) {
        task(meeting)
        val vm = sheet(ItemKind.EVENT, "e1")
        runCurrent()

        vm.onAction(ItemDetailsAction.SetDate(null))
        vm.onAction(ItemDetailsAction.SetAllDay(true))
        vm.onAction(ItemDetailsAction.SetDate("2026-10-17"))
        runCurrent()

        assertEquals(
            listOf(Schedule(WORK_TODAY, null, null), Schedule("2026-10-17", null, null)),
            fake.updates.map { (it.second as ItemChange.Reschedule).schedule },
        )
        vm.close()
    }

    @Test fun `every write names the version the one before it produced`() = runTest(dispatcher) {
        task()
        val vm = sheet()
        runCurrent()
        val gate = CompletableDeferred<Unit>()
        var version = 1
        fake.onUpdate = { item, _ ->
            if (version == 1) gate.await()
            version += 1
            RepositoryResult.Content(item.copy(version = "v$version"))
        }

        vm.onAction(ItemDetailsAction.SetFlagged(false))
        vm.onAction(ItemDetailsAction.SetPlace("A"))
        runCurrent()
        assertEquals(1, fake.updates.size, "The second write waits for the first")
        gate.complete(Unit)
        runCurrent()

        assertEquals(listOf("v1", "v2"), fake.updates.map { it.first.version })
        assertEquals("A", vm.state.value.place)
        assertFalse(vm.state.value.flagged)
        vm.close()
    }

    @Test fun `a refused write shows a notice and the server's item again`() = runTest(dispatcher) {
        task()
        val vm = sheet()
        runCurrent()
        fake.onUpdate = { _, _ -> RepositoryResult.Failure(FailureKind.REJECTED) }

        vm.onAction(ItemDetailsAction.SetTitle("Jiný"))
        assertEquals("Jiný", vm.state.value.title)
        runCurrent()

        assertEquals("Odeslat fakturu", vm.state.value.title)
        assertEquals(FailureKind.REJECTED, vm.state.value.notice)
        vm.onAction(ItemDetailsAction.DismissNotice)
        assertNull(vm.state.value.notice)
        vm.close()
    }

    @Test fun `a write refused because the item changed elsewhere is made again against the server's item`() =
        runTest(dispatcher) {
            task()
            val vm = sheet()
            runCurrent()
            val server = fake.onLoad
            fake.onLoad = { kind, id ->
                when (val read = server(kind, id)) {
                    is RepositoryResult.Content ->
                        RepositoryResult.Content(read.value.copy(title = "Z webu", version = "v7"))
                    is RepositoryResult.Failure -> read
                }
            }
            fake.onUpdate = { item, _ ->
                if (item.version == "v7") {
                    RepositoryResult.Content(item.copy(title = "Jiný", version = "v8"))
                } else {
                    RepositoryResult.Failure(FailureKind.REJECTED)
                }
            }

            vm.onAction(ItemDetailsAction.SetTitle("Jiný"))
            runCurrent()

            assertEquals(listOf("v1", "v7"), fake.updates.map { it.first.version })
            assertEquals("Jiný", vm.state.value.title)
            assertNull(vm.state.value.notice)
            vm.close()
        }

    @Test fun `once a write stored an occurrence of a series the sheet reloads the stored row`() = runTest(dispatcher) {
        val occurrence = meeting.copy(id = "s1@2026-11-24")
        val loaded = mutableListOf<String>()
        fake.onLoad = { _, id ->
            loaded += id
            RepositoryResult.Content(if (id == "o1") meeting.copy(id = "o1", title = "Server") else occurrence)
        }
        val vm = sheet(ItemKind.EVENT, "s1@2026-11-24")
        runCurrent()
        fake.onUpdate = { item, _ -> RepositoryResult.Content(item.copy(id = "o1", version = "9")) }
        vm.onAction(ItemDetailsAction.SetTitle("Oslava"))
        runCurrent()
        fake.onUpdate = { _, _ -> RepositoryResult.Failure(FailureKind.REJECTED) }

        vm.onAction(ItemDetailsAction.SetTitle("Jiná"))
        runCurrent()

        // The refused write reads the stored row once to try again and once more to show it.
        assertEquals(listOf("s1@2026-11-24", "o1", "o1"), loaded)
        assertEquals("Server", vm.state.value.title)
        vm.close()
    }

    @Test fun `an unexpected exception in a write is an unavailable notice`() = runTest(dispatcher) {
        task()
        val vm = sheet()
        runCurrent()
        fake.onUpdate = { _, _ -> error("boom") }

        vm.onAction(ItemDetailsAction.SetPlace("X"))
        runCurrent()

        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.notice)
        vm.close()
    }

    @Test fun `a failed reload after a refused write keeps the first notice`() = runTest(dispatcher) {
        task()
        val vm = sheet()
        runCurrent()
        fake.onUpdate = { _, _ -> RepositoryResult.Failure(FailureKind.REJECTED) }
        fake.onLoad = { _, _ -> RepositoryResult.Failure(FailureKind.UNAVAILABLE) }

        vm.onAction(ItemDetailsAction.SetPlace("X"))
        runCurrent()

        assertEquals(ItemDetailsPhase.CONTENT, vm.state.value.phase)
        assertEquals(FailureKind.REJECTED, vm.state.value.notice)
        vm.close()
    }

    @Test fun `project people files and links are changed through their own writes`() = runTest(dispatcher) {
        task()
        val vm = sheet()
        runCurrent()

        vm.onAction(ItemDetailsAction.SelectProject("p-home"))
        vm.onAction(ItemDetailsAction.SelectProject(null))
        vm.onAction(ItemDetailsAction.TogglePerson("u1"))
        vm.onAction(ItemDetailsAction.TogglePerson("u2"))
        vm.onAction(ItemDetailsAction.RemoveFile("f1"))
        vm.onAction(ItemDetailsAction.Unlink(LinkedValue.PROJECT))
        vm.onAction(ItemDetailsAction.Relink(LinkedValue.PEOPLE))
        runCurrent()

        assertEquals(
            listOf(
                ItemChange.Project("p-home"),
                ItemChange.Project(null),
                ItemChange.RemovePerson("u1"),
                ItemChange.AddPerson("u2"),
                ItemChange.RemoveFile("f1"),
                ItemChange.Unlink(LinkedValue.PROJECT),
                ItemChange.Relink(LinkedValue.PEOPLE),
            ),
            fake.updates.map { it.second },
        )
        vm.close()
    }

    @Test fun `the choices load once when first asked for and a failure can be retried`() = runTest(dispatcher) {
        task()
        val vm = sheet()
        runCurrent()
        assertEquals(ChoicesPhase.IDLE, vm.state.value.choices)

        fake.projectAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        vm.onAction(ItemDetailsAction.LoadChoices)
        assertEquals(ChoicesPhase.LOADING, vm.state.value.choices)
        runCurrent()
        assertEquals(ChoicesPhase.ERROR, vm.state.value.choices)

        fake.projectAnswer = RepositoryResult.Content(listOf(WORK_PROJECT, HOME_PROJECT))
        vm.onAction(ItemDetailsAction.LoadChoices)
        runCurrent()
        assertEquals(ChoicesPhase.READY, vm.state.value.choices)
        assertEquals(listOf("Alldots iOS", "Koupelna"), vm.state.value.projectChoices.map { it.title })
        assertEquals(listOf(karel), vm.state.value.personChoices)

        fake.peopleAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        vm.onAction(ItemDetailsAction.LoadChoices)
        runCurrent()
        assertEquals(ChoicesPhase.READY, vm.state.value.choices, "Loaded choices are kept")
        vm.close()
    }

    @Test fun `a failed people list fails the choices`() = runTest(dispatcher) {
        task()
        fake.peopleAnswer = RepositoryResult.Failure(FailureKind.UNAUTHORIZED)
        val vm = sheet()
        runCurrent()

        vm.onAction(ItemDetailsAction.LoadChoices)
        runCurrent()
        assertEquals(ChoicesPhase.ERROR, vm.state.value.choices)
        vm.close()
    }

    @Test fun `deleting moves the item to the trash and closes the sheet`() = runTest(dispatcher) {
        task()
        val vm = sheet()
        runCurrent()
        val received = mutableListOf<ItemDetailsEffect>()
        val collector = launch { vm.effects.collect { received += it } }
        val announced = mutableListOf<Unit>()
        val listener = launch { fake.changes.events.collect { announced += it } }
        runCurrent()

        vm.onAction(ItemDetailsAction.Delete)
        runCurrent()

        assertEquals(listOf("t1"), fake.deleted)
        assertEquals(listOf<ItemDetailsEffect>(ItemDetailsEffect.Deleted), received)
        assertEquals(1, announced.size)
        collector.cancel()
        listener.cancel()
        vm.close()
    }

    @Test fun `only an occurrence of a repeating event is repeating`() = runTest(dispatcher) {
        val place = SeriesPlace("s1", WORK_TODAY)
        val cases = listOf(
            Triple("event in a series", meeting.copy(series = place), true),
            Triple("event without a series", meeting, false),
            Triple("task in a series", invoice.copy(series = place), false),
        )
        for ((name, item, repeating) in cases) {
            task(item)
            val vm = sheet(item.kind, item.id)
            runCurrent()
            assertEquals(ItemDetailsPhase.CONTENT, vm.state.value.phase, name)
            assertEquals(repeating, vm.state.value.repeating, name)
            vm.close()
        }
    }

    @Test fun `deleting the later occurrences ends the series and closes the sheet`() = runTest(dispatcher) {
        val occurrence = meeting.copy(series = SeriesPlace("s1", WORK_TODAY))
        task(occurrence)
        val vm = sheet(ItemKind.EVENT, "e1")
        runCurrent()
        val received = mutableListOf<ItemDetailsEffect>()
        val collector = launch { vm.effects.collect { received += it } }
        val announced = mutableListOf<Unit>()
        val listener = launch { fake.changes.events.collect { announced += it } }
        runCurrent()

        vm.onAction(ItemDetailsAction.DeleteFollowing)
        runCurrent()

        assertEquals(listOf(occurrence), fake.deletedFollowing)
        assertTrue(fake.deleted.isEmpty())
        assertEquals(listOf<ItemDetailsEffect>(ItemDetailsEffect.Deleted), received)
        assertEquals(1, announced.size)
        collector.cancel()
        listener.cancel()
        vm.close()
    }

    @Test fun `a change of an occurrence of a repeating event waits for the answer whom it is for`() =
        runTest(dispatcher) {
            val occurrence = meeting.copy(id = "s1@$WORK_TODAY", series = SeriesPlace("s1", WORK_TODAY))
            val moved = Schedule(WORK_TODAY, "15:00", "16:30")
            data class Case(val action: ItemDetailsAction, val change: ItemChange)
            val cases = listOf(
                Case(ItemDetailsAction.SetTitle("Porada"), ItemChange.Title("Porada")),
                Case(ItemDetailsAction.SetPlace("Praha"), ItemChange.Place("Praha")),
                Case(ItemDetailsAction.SetTimeFrom("15:00"), ItemChange.Reschedule(moved)),
            )
            for (case in cases) {
                for (scope in CalendarChangeScope.entries) {
                    fake.updates.clear()
                    fake.updatesFollowing.clear()
                    task(occurrence)
                    val vm = sheet(ItemKind.EVENT, occurrence.id)
                    runCurrent()

                    vm.onAction(case.action)
                    runCurrent()
                    assertTrue(vm.state.value.askingScope, "${case.change}")
                    assertTrue(fake.updates.isEmpty() && fake.updatesFollowing.isEmpty(), "Nothing is written yet")

                    vm.onAction(ItemDetailsAction.ApplyScope(scope))
                    runCurrent()
                    assertFalse(vm.state.value.askingScope)
                    val expected = listOf(occurrence.id to case.change)
                    when (scope) {
                        CalendarChangeScope.THIS_EVENT -> {
                            assertEquals(expected, fake.updates.map { it.first.id to it.second }, "$scope")
                            assertTrue(fake.updatesFollowing.isEmpty())
                        }
                        CalendarChangeScope.FUTURE_EVENTS -> {
                            assertEquals(occurrence to case.change, fake.updatesFollowing.single(), "Measured before it")
                            assertTrue(fake.updates.isEmpty())
                        }
                    }
                    vm.close()
                }
            }
        }

    @Test fun `a cancelled question writes nothing and shows the occurrence as it was`() = runTest(dispatcher) {
        task(meeting.copy(series = SeriesPlace("s1", WORK_TODAY)))
        val vm = sheet(ItemKind.EVENT, "e1")
        runCurrent()
        vm.onAction(ItemDetailsAction.SetTitle("Porada"))
        runCurrent()
        vm.onAction(ItemDetailsAction.CancelScope)
        runCurrent()
        vm.onAction(ItemDetailsAction.ApplyScope(CalendarChangeScope.THIS_EVENT))
        runCurrent()
        assertFalse(vm.state.value.askingScope)
        assertEquals("Odeslat fakturu", vm.state.value.title)
        assertTrue(fake.updates.isEmpty() && fake.updatesFollowing.isEmpty())
        vm.close()
    }

    @Test fun `the later occurrences take the change and the sheet shows the occurrence the split answers`() =
        runTest(dispatcher) {
            val occurrence = meeting.copy(id = "s1@$WORK_TODAY", series = SeriesPlace("s1", WORK_TODAY))
            task(occurrence)
            val split = occurrence.copy(id = "s2@$WORK_TODAY", title = "Porada", series = SeriesPlace("s2", WORK_TODAY))
            fake.onUpdateFollowing = { _, _ -> RepositoryResult.Content(split) }
            val vm = sheet(ItemKind.EVENT, occurrence.id)
            runCurrent()

            vm.onAction(ItemDetailsAction.SetTitle("Porada"))
            vm.onAction(ItemDetailsAction.ApplyScope(CalendarChangeScope.FUTURE_EVENTS))
            runCurrent()
            assertEquals("Porada", vm.state.value.title)

            // The next change is made to the occurrence of the new series.
            vm.onAction(ItemDetailsAction.SetPlace("Praha"))
            vm.onAction(ItemDetailsAction.ApplyScope(CalendarChangeScope.THIS_EVENT))
            runCurrent()
            assertEquals("s2@$WORK_TODAY", fake.updates.single().first.id)
            vm.close()
        }

    @Test fun `a refused split is a notice and the occurrence is read again`() = runTest(dispatcher) {
        task(meeting.copy(series = SeriesPlace("s1", WORK_TODAY)))
        fake.onUpdateFollowing = { _, _ -> RepositoryResult.Failure(FailureKind.REJECTED) }
        val vm = sheet(ItemKind.EVENT, "e1")
        runCurrent()
        vm.onAction(ItemDetailsAction.SetTitle("Porada"))
        vm.onAction(ItemDetailsAction.ApplyScope(CalendarChangeScope.FUTURE_EVENTS))
        runCurrent()
        assertEquals(FailureKind.REJECTED, vm.state.value.notice)
        assertEquals("Odeslat fakturu", vm.state.value.title)
        assertEquals(1, fake.updatesFollowing.size, "A refused split is not tried again")
        vm.close()
    }

    @Test fun `an event that is not an occurrence of a series and a task write a change at once`() =
        runTest(dispatcher) {
            val series = meeting.copy(repeatRule = RepeatRule(RepeatFrequency.DAILY))
            for (item in listOf(meeting, series, invoice.copy(series = SeriesPlace("s1", WORK_TODAY)))) {
                fake.updates.clear()
                task(item)
                val vm = sheet(item.kind, item.id)
                runCurrent()
                vm.onAction(ItemDetailsAction.SetTitle("Porada"))
                runCurrent()
                assertFalse(vm.state.value.askingScope, item.id)
                assertEquals(listOf<ItemChange>(ItemChange.Title("Porada")), fake.updates.map { it.second }, item.id)
                vm.close()
            }
        }

    @Test fun `the end of a series is shown and set on the series without asking`() = runTest(dispatcher) {
        val rule = RepeatRule(RepeatFrequency.DAILY)
        val occurrence = meeting.copy(series = SeriesPlace("s1", WORK_TODAY), repeatRule = rule)
        task(occurrence)
        val vm = sheet(ItemKind.EVENT, "e1")
        runCurrent()
        assertEquals(rule, vm.state.value.repeatRule)
        assertNull(vm.state.value.seriesEnd)

        vm.onAction(ItemDetailsAction.SetSeriesEnd("2026-10-01"))
        runCurrent()
        assertTrue(fake.updates.isEmpty(), "A series does not end before the occurrence shown")

        vm.onAction(ItemDetailsAction.SetSeriesEnd("2026-10-20"))
        assertEquals("2026-10-20", vm.state.value.seriesEnd)
        assertEquals("2026-10-20", vm.state.value.repeatRule?.until)
        assertFalse(vm.state.value.askingScope)
        runCurrent()
        vm.onAction(ItemDetailsAction.SetSeriesEnd(null))
        runCurrent()
        assertEquals(
            listOf<ItemChange>(ItemChange.SeriesEnd("2026-10-20"), ItemChange.SeriesEnd(null)),
            fake.updates.map { it.second },
        )
        vm.close()
    }

    @Test fun `an event without a series rule has no series end to set`() = runTest(dispatcher) {
        task(meeting)
        val vm = sheet(ItemKind.EVENT, "e1")
        runCurrent()
        vm.onAction(ItemDetailsAction.SetSeriesEnd("2026-10-20"))
        runCurrent()
        assertTrue(fake.updates.isEmpty())
        vm.close()
    }

    @Test fun `a refused delete of the later occurrences is a notice and the sheet stays`() = runTest(dispatcher) {
        task(meeting.copy(series = SeriesPlace("s1", WORK_TODAY)))
        val vm = sheet(ItemKind.EVENT, "e1")
        runCurrent()
        val received = mutableListOf<ItemDetailsEffect>()
        val collector = launch { vm.effects.collect { received += it } }
        fake.onDeleteFollowing = { RepositoryResult.Failure(FailureKind.REJECTED) }

        vm.onAction(ItemDetailsAction.DeleteFollowing)
        runCurrent()

        assertEquals(FailureKind.REJECTED, vm.state.value.notice)
        assertTrue(received.isEmpty())
        collector.cancel()
        vm.close()
    }

    @Test fun `a refused delete is a notice and an exception too`() = runTest(dispatcher) {
        task()
        val vm = sheet()
        runCurrent()
        fake.onDelete = { _, _ -> RepositoryResult.Failure(FailureKind.REJECTED) }

        vm.onAction(ItemDetailsAction.Delete)
        runCurrent()
        assertEquals(FailureKind.REJECTED, vm.state.value.notice)

        fake.onDelete = { _, _ -> error("boom") }
        vm.onAction(ItemDetailsAction.DismissNotice)
        vm.onAction(ItemDetailsAction.Delete)
        runCurrent()
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.notice)
        vm.close()
    }

    @Test fun `actions before the item loaded do nothing`() = runTest(dispatcher) {
        val vm = sheet()

        vm.onAction(ItemDetailsAction.SetTitle("X"))
        vm.onAction(ItemDetailsAction.Delete)
        vm.onAction(ItemDetailsAction.DeleteFollowing)
        runCurrent()

        assertTrue(fake.updates.isEmpty())
        assertTrue(fake.deleted.isEmpty())
        assertTrue(fake.deletedFollowing.isEmpty())
        vm.close()
    }

    @Test fun `closing ends everything and a late answer publishes nothing`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        fake.onLoad = { _, _ ->
            withContext(NonCancellable) { gate.await() }
            RepositoryResult.Content(invoice)
        }
        val vm = sheet()
        runCurrent()
        vm.close()
        vm.close()
        assertTrue(vm.isClosed)

        gate.complete(Unit)
        runCurrent()
        vm.onAction(ItemDetailsAction.Retry)
        runCurrent()

        assertEquals(ItemDetailsPhase.LOADING, vm.state.value.phase)
        assertEquals(emptyList(), vm.effects.toList())
    }

    @Test fun `clearing the store ends the sheet without close`() = runTest(dispatcher) {
        task()
        val store = ViewModelStore()
        val vm = store.provide { sheet() }
        runCurrent()

        store.clear()

        assertTrue(vm.isClosed)
        vm.onAction(ItemDetailsAction.SetPlace("X"))
        runCurrent()
        assertTrue(fake.updates.isEmpty())
    }
}
