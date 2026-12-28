package cz.alldots.app.presentation

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.RepeatFrequency
import cz.alldots.app.core.RepeatRule
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RelationTarget
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.SeriesPlace
import cz.alldots.app.domain.ShownTarget
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/**
 * What a write says its person saw when another member changed the item behind a picker or an editor that was open, or
 * between two own writes of which the second waited for the first.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ChangedBehindTest : MainDispatcherTest() {
    private val work = FakeWork()
    private val collections = FakeCollections()

    private fun TestScope.sheet(item: () -> WorkItem): ItemDetailsViewModel {
        work.onLoad = { _, _ -> RepositoryResult.Content(item()) }
        return work.factory(accessAs(SpaceRole.EDITOR), directoryOf())
            .itemDetailsViewModel(ItemKind.TASK, item().id)
            .also { runCurrent() }
    }

    private fun TestScope.page(access: SpaceAccess?, item: () -> CollectionItem): ItemViewModel {
        collections.itemAnswer = { RepositoryResult.Content(item()) }
        collections.updateAnswer = { RepositoryResult.Content(item()) }
        return CollectionViewModelFactory(collections, collections, access = access, directory = directoryOf())
            .itemViewModel("p1", "projects")
            .also { runCurrent() }
    }

    @Test fun `a picker of assignees names whom it opened with and writes nothing when it was left as it opened`() =
        runTest(dispatcher) {
            val vm = sheet { aTask("t1", assignees = listOf("u1", "u3")) }

            vm.onAction(ItemDetailsAction.SetAssignees(listOf("u1"), shown = listOf("u1")))
            runCurrent()
            assertEquals(0, work.updates.size)
            vm.onAction(ItemDetailsAction.SetAssignees(listOf("u1", "u2"), shown = listOf("u1")))
            runCurrent()

            assertEquals<List<ItemChange?>>(listOf(ItemChange.Assignees(listOf("u1"))), work.updatedOver)
            vm.close()
        }

    @Test fun `a picker that shows what the task still holds names nothing else`() = runTest(dispatcher) {
        val vm = sheet { aTask("t1", assignees = listOf("u1")) }
        vm.onAction(ItemDetailsAction.SetAssignees(listOf("u3"), shown = listOf("u1")))
        runCurrent()
        assertEquals<List<ItemChange?>>(listOf(null), work.updatedOver)
        vm.close()
    }

    @Test fun `a picker of members of an item names whom it opened with`() = runTest(dispatcher) {
        collections.schemaAnswer = { RepositoryResult.Content(memberSchema) }
        val vm = page(accessAs(SpaceRole.EDITOR)) { memberProject(listOf("u1", "u3")) }

        vm.onAction(ItemAction.Edit.SetMembers("assignees", listOf("u1"), shown = listOf("u1")))
        runCurrent()
        assertEquals(0, collections.updates.size)
        vm.onAction(ItemAction.Edit.SetMembers("assignees", listOf("u3"), shown = emptyList()))
        vm.onAction(ItemAction.Edit.SetMembers("assignees", listOf("u2"), shown = listOf("u1", "u3")))
        runCurrent()

        assertEquals<List<Map<String, FieldValue?>?>>(
            listOf(mapOf("assignees" to null), mapOf("assignees" to FieldValue.Members(listOf("u3")))),
            collections.updatedOver,
        )
        vm.close()
    }

    @Test fun `choices left as they were opened are written back in the personal tenant only`() = runTest(dispatcher) {
        val eva = projectItem("p1", "Plan", extra = mapOf("tags" to FieldValue.Choices(listOf("a", "b"))))
        for ((access, written) in listOf(accessAs(SpaceRole.EDITOR) to 0, null to 1)) {
            collections.updates.clear()
            val vm = page(access) { eva }
            vm.onAction(ItemAction.Edit.SetChoices("tags", listOf("a"), shown = listOf("a")))
            runCurrent()
            assertEquals(written, collections.updates.size)
            vm.close()
        }
    }

    @Test fun `choices picked over other ones than the item holds name them`() = runTest(dispatcher) {
        val eva = projectItem("p1", "Plan", extra = mapOf("tags" to FieldValue.Choices(listOf("a", "b"))))
        val vm = page(accessAs(SpaceRole.EDITOR)) { eva }
        vm.onAction(ItemAction.Edit.SetChoices("tags", listOf("b"), shown = listOf("a")))
        runCurrent()
        assertEquals<List<Map<String, FieldValue?>?>>(
            listOf(mapOf("tags" to FieldValue.Choices(listOf("a")))),
            collections.updatedOver,
        )
        vm.close()
    }

    private val monthly = RepeatRule(RepeatFrequency.MONTHLY, monthDays = listOf(1))
    private val daily = RepeatRule(RepeatFrequency.DAILY)
    private fun repeating(rule: RepeatRule, version: String, title: String = "Plan") =
        aTask("t1").copy(title = title, repeat = TaskRepeat.CUSTOM, repeatRule = rule, version = version)

    @Test fun `a repetition composed over an earlier one names a version that had it`() = runTest(dispatcher) {
        val yearly = RepeatRule(RepeatFrequency.YEARLY)
        // What Eva left while the editor was open, and the version the rule composed there is written against.
        for ((now, version) in listOf(repeating(monthly, "v2", "Eva's") to "v2", repeating(yearly, "v2") to "v1")) {
            work.updates.clear()
            var stored = repeating(monthly, "v1")
            val vm = sheet { stored }
            val opened = vm.state.value.repeatRevision
            stored = now
            work.elsewhere.emit(Unit)
            runCurrent()

            vm.onAction(ItemDetailsAction.SetRepeatRule(daily, opened))
            runCurrent()

            assertEquals(version, work.updates.single().first.version)
            vm.close()
        }
    }

    @Test fun `a repetition composed over the one shown names the version shown`() = runTest(dispatcher) {
        for (revision in listOf<(ItemDetailsState) -> Int?>({ null }, { it.repeatRevision })) {
            work.updates.clear()
            var stored = repeating(monthly, "v1")
            val vm = sheet { stored }
            stored = repeating(RepeatRule(RepeatFrequency.YEARLY), "v2")
            work.elsewhere.emit(Unit)
            runCurrent()

            vm.onAction(ItemDetailsAction.SetRepeatRule(daily, revision(vm.state.value)))
            runCurrent()

            assertEquals("v2", work.updates.single().first.version)
            vm.close()
        }
    }

    @Test fun `a repetition set behind another write names the version shown when the repetition changed meanwhile`() =
        runTest(dispatcher) {
            for ((left, version) in listOf(monthly to "v3", RepeatRule(RepeatFrequency.YEARLY) to "v1")) {
                work.updates.clear()
                val vm = sheet { repeating(monthly, "v1") }
                work.onUpdate = { item, change ->
                    val title = (change as? ItemChange.Title)?.text ?: item.title
                    RepositoryResult.Content(repeating(left, "v3", title))
                }
                vm.onAction(ItemDetailsAction.SetTitle("Mine"))
                vm.onAction(ItemDetailsAction.SetRepeat(TaskRepeat.DAILY))
                runCurrent()
                assertEquals(listOf("v1", version), work.updates.map { it.first.version })
                vm.close()
            }
        }

    /** The note the answer of the first write brings, Eva's or the one shown, and what the write behind it names. */
    private val behind = listOf("Eva's" to ItemChange.Description(""), "" to null)

    @Test fun `an edit of the sheet behind another one names what its person saw`() = runTest(dispatcher) {
        for ((note, over) in behind) {
            work.updatedOver.clear()
            val vm = sheet { aTask("t1") }
            work.onUpdate = { item, _ -> RepositoryResult.Content(item.copy(description = note, version = "v2")) }
            vm.onAction(ItemDetailsAction.SetTitle("Mine"))
            vm.onAction(ItemDetailsAction.SetDescription("Mine"))
            vm.onAction(ItemDetailsAction.SetDescription("Mine too"))
            runCurrent()
            // The last one replaces the own text before it, which the answer does not hold.
            assertEquals<List<ItemChange?>>(listOf(null, over, ItemChange.Description("Mine")), work.updatedOver)
            vm.close()
        }
    }

    @Test fun `the later occurrences are measured from the shown day in a space only`() = runTest(dispatcher) {
        val shown = aTask("e1").copy(
            kind = ItemKind.EVENT,
            schedule = Schedule(WORK_TODAY, "14:00", "15:30"),
            series = SeriesPlace("s1", WORK_TODAY),
        )
        for ((access, measured) in listOf(accessAs(SpaceRole.EDITOR) to WORK_TODAY, null to "2026-12-24")) {
            work.updatesFollowing.clear()
            var stored = shown
            work.onLoad = { _, _ -> RepositoryResult.Content(stored) }
            val vm = work.factory(access, directoryOf()).itemDetailsViewModel(ItemKind.EVENT, "e1")
            runCurrent()
            vm.onAction(ItemDetailsAction.SetTimeFrom("15:00"))
            stored = shown.copy(schedule = shown.schedule.copy(date = "2026-12-24"), version = "v2")
            work.elsewhere.emit(Unit)
            runCurrent()
            vm.onAction(ItemDetailsAction.ApplyScope(CalendarChangeScope.FUTURE_EVENTS))
            runCurrent()
            assertEquals(measured, work.updatesFollowing.single().first.schedule.date)
            vm.close()
        }
    }

    @Test fun `an edit of a listed task that waits names what its person saw when the list is read meanwhile`() =
        runTest(dispatcher) {
            var stored = listOf(aTask("a"), aTask("b"))
            work.onTasks = { RepositoryResult.Content(stored) }
            val answer = CompletableDeferred<Unit>()
            val vm = work.factory(accessAs(SpaceRole.EDITOR)).tasksViewModel({ WORK_TODAY }, TasksStart())
            runCurrent()
            work.onUpdate = { item, change ->
                answer.await()
                RepositoryResult.Content(if (change is ItemChange.Title) item.copy(title = change.text) else item)
            }
            vm.onAction(TasksAction.Rename("a", "Mine"))
            vm.onAction(TasksAction.SetNotes("b", "Mine"))
            vm.onAction(TasksAction.FlagTask("b", true))
            runCurrent()
            stored = listOf(aTask("a"), aTask("b").copy(description = "Eva's", version = "v2"))
            work.elsewhere.emit(Unit)
            runCurrent()
            answer.complete(Unit)
            runCurrent()

            assertEquals(listOf("v1", "v2", "v2"), work.updates.map { it.first.version })
            assertEquals<List<ItemChange?>>(listOf(null, ItemChange.Description(""), null), work.updatedOver)
            vm.close()
        }

    @Test fun `a task answered while another one waited names what its person saw also once nothing waits`() =
        runTest(dispatcher) {
            work.onTasks = { RepositoryResult.Content(listOf(aTask("a"), aTask("b"))) }
            val vm = work.factory(accessAs(SpaceRole.EDITOR)).tasksViewModel({ WORK_TODAY }, TasksStart())
            runCurrent()
            work.onUpdate = { item, _ ->
                RepositoryResult.Content(if (item.id == "b") item.copy(title = "Eva's", version = "v2") else item)
            }
            vm.onAction(TasksAction.SetNotes("b", "Mine"))
            vm.onAction(TasksAction.Rename("a", "Mine"))
            runCurrent()
            // The row still shows the title it had, on the version of the answer.
            vm.onAction(TasksAction.Rename("b", "Mine"))
            runCurrent()

            assertEquals(
                listOf("b" to "v1", "a" to "v1", "b" to "v2"),
                work.updates.map { (item) -> item.id to item.version },
            )
            assertEquals<List<ItemChange?>>(listOf(null, null, ItemChange.Title("Task b")), work.updatedOver)
            vm.close()
        }

    @Test fun `a task read again after an own write names nothing where its person saw what was read`() =
        runTest(dispatcher) {
            var stored = listOf(aTask("a"), aTask("b"))
            work.onTasks = { RepositoryResult.Content(stored) }
            val answer = CompletableDeferred<Unit>()
            val vm = work.factory(accessAs(SpaceRole.EDITOR)).tasksViewModel({ WORK_TODAY }, TasksStart())
            runCurrent()
            work.onUpdate = { item, change ->
                if (item.id == "a") answer.await()
                RepositoryResult.Content(
                    if (change is ItemChange.Title) item.copy(title = change.text, version = "v2") else item,
                )
            }
            vm.onAction(TasksAction.Rename("b", "Mine"))
            vm.onAction(TasksAction.SetNotes("a", "Mine"))
            runCurrent()
            stored = listOf(aTask("a"), aTask("b").copy(title = "Eva's", version = "v3"))
            work.elsewhere.emit(Unit)
            runCurrent()
            vm.onAction(TasksAction.Rename("b", "Mine too"))
            answer.complete(Unit)
            runCurrent()

            assertEquals(listOf("b", "a", "b"), work.updates.map { (item) -> item.id })
            assertEquals("v3", work.updates.last().first.version)
            assertNull(work.updatedOver.last(), "The person replaced Eva's title, not their own before it")
            vm.close()
        }

    @Test fun `a project a space refused leaves the list with the next read`() = runTest(dispatcher) {
        work.onTasks = { RepositoryResult.Content(listOf(aTask("a").copy(tenant = Tenant.Space("s1")))) }
        // The queue answers at once; the server refuses the project later, and its task stays in the version it had.
        work.onUpdate = { item, _ -> RepositoryResult.Content(item.copy(project = WORK_PROJECT)) }
        val vm = work.factory().tasksViewModel({ WORK_TODAY }, TasksStart())
        runCurrent()
        fun project() = vm.state.value.groups.flatMap { it.rows }.single().projectId
        vm.onAction(TasksAction.MoveToProject("a", WORK_PROJECT.id))
        assertEquals(WORK_PROJECT.id, project())
        runCurrent()
        assertNull(project())
        vm.close()
    }

    @Test fun `a second tick of a subtask names the first when another member was before it`() = runTest(dispatcher) {
        val sub = aTask("a").copy(parent = EntityRef("t1", "Task t1"))
        work.onTasks = { RepositoryResult.Content(listOf(aTask("t1"), sub)) }
        work.onUpdate = { item, _ -> RepositoryResult.Content(item.copy(status = TaskStatus.WONT_DO, version = "v2")) }
        val vm = sheet { aTask("t1") }
        vm.onAction(ItemDetailsAction.LoadSubtasks)
        runCurrent()
        vm.onAction(ItemDetailsAction.ToggleSubtask("a"))
        vm.onAction(ItemDetailsAction.ToggleSubtask("a"))
        runCurrent()
        assertEquals<List<ItemChange?>>(listOf(null, ItemChange.Done(true)), work.updatedOver)
        vm.close()
    }

    @Test fun `an edit of a listed task behind another one names what its person saw`() = runTest(dispatcher) {
        for ((note, over) in behind) {
            work.updatedOver.clear()
            work.onTasks = { RepositoryResult.Content(listOf(aTask("a"))) }
            work.onUpdate = { item, _ -> RepositoryResult.Content(item.copy(description = note, version = "v2")) }
            val vm = work.factory(accessAs(SpaceRole.EDITOR)).tasksViewModel({ WORK_TODAY }, TasksStart())
            runCurrent()
            vm.onAction(TasksAction.Rename("a", "Mine"))
            vm.onAction(TasksAction.SetNotes("a", "Mine"))
            vm.onAction(TasksAction.SetNotes("a", "Mine too"))
            runCurrent()
            assertEquals<List<ItemChange?>>(listOf(null, over, ItemChange.Description("Mine")), work.updatedOver)
            // Nothing waits any more: the next edit is made to the task as it is shown.
            vm.onAction(TasksAction.SetNotes("a", "Last"))
            runCurrent()
            assertNull(work.updatedOver.last())
            vm.close()
        }
    }

    @Test fun `a task skipped behind another edit names the status its person saw`() = runTest(dispatcher) {
        work.onTasks = { RepositoryResult.Content(listOf(aTask("a"))) }
        work.onUpdate = { item, _ -> RepositoryResult.Content(item.copy(status = TaskStatus.DONE, version = "v2")) }
        val vm = work.factory(accessAs(SpaceRole.EDITOR)).tasksViewModel({ WORK_TODAY }, TasksStart())
        runCurrent()
        vm.onAction(TasksAction.Rename("a", "Mine"))
        vm.onAction(TasksAction.SkipTask("a"))
        runCurrent()
        assertEquals<List<ItemChange?>>(listOf(null, ItemChange.Done(false)), work.updatedOver)
        vm.close()
    }

    private fun parentOf(vararg ids: String) =
        mapOf("parent" to FieldValue.Targets(ids.map { RelationTarget(it, "projects", it, null) }))

    @Test fun `a target chosen behind another one or a removal names what that one left`() = runTest(dispatcher) {
        val cases = listOf(
            ItemAction.Edit.AddTarget("parent", "own") to ShownTarget("own"),
            ItemAction.Edit.RemoveTarget("parent", "old") to ShownTarget(null),
        )
        for ((first, shown) in cases) {
            collections.shownTargets.clear()
            var stored = projectItem("p1", "Plan", extra = parentOf("old"))
            val vm = page(accessAs(SpaceRole.EDITOR)) { stored }
            val answer = CompletableDeferred<Unit>()
            val hold: suspend () -> RepositoryResult<Unit> = {
                answer.await()
                // Eva picks another one right after the write.
                stored = projectItem("p1", "Plan", extra = parentOf("eva"))
                RepositoryResult.Content(Unit)
            }
            collections.setRelationAnswer = hold
            collections.unitAnswer = hold
            vm.onAction(first)
            runCurrent()
            vm.onAction(ItemAction.Edit.AddTarget("parent", "next"))
            answer.complete(Unit)
            runCurrent()
            assertEquals<ShownTarget?>(shown, collections.shownTargets.last(), "$first")
            vm.close()
        }
    }

    @Test fun `choices set behind an added one name what that one left`() = runTest(dispatcher) {
        fun tagged(vararg keys: String) =
            projectItem("p1", "Plan", extra = mapOf("tags" to FieldValue.Choices(keys.toList())))
        var stored = tagged("a")
        val vm = page(accessAs(SpaceRole.EDITOR)) { stored }
        collections.updateAnswer = {
            stored = tagged("a", "new")
            RepositoryResult.Content(stored)
        }
        vm.onAction(ItemAction.Edit.AddChoice("tags", "New"))
        vm.onAction(ItemAction.Edit.SetChoices("tags", listOf("new")))
        runCurrent()
        assertEquals(2, collections.updates.size)
        assertNull(collections.updatedOver.last())
        vm.close()
    }

    @Test fun `an edit that replaces one still waiting names what that one was made over`() = runTest(dispatcher) {
        val item = projectItem("p1", "Plan", extra = mapOf("tags" to FieldValue.Choices(listOf("a"))))
        // The item as it is when the last edit goes, and what that edit names: nothing while nobody changed it.
        val eva = projectItem("p1", "Eva's", extra = mapOf("tags" to FieldValue.Choices(listOf("eva"))))
        val seen = mapOf("tags" to FieldValue.Choices(listOf("a")))
        val title = mapOf("name" to FieldValue.Text("Plan"))
        for ((now, over) in listOf(item to listOf(null, null), eva to listOf(seen, title))) {
            collections.updatedOver.clear()
            var stored = item
            val vm = page(accessAs(SpaceRole.EDITOR)) { stored }
            val answer = CompletableDeferred<Unit>()
            collections.updateAnswer = {
                answer.await()
                stored = now
                RepositoryResult.Content(stored)
            }
            vm.onAction(ItemAction.Edit.SetNumber("budget", 1.0))
            runCurrent()
            vm.onAction(ItemAction.Edit.SetChoices("tags", listOf("a", "b")))
            vm.onAction(ItemAction.Edit.SetChoices("tags", listOf("a", "b", "c"), shown = listOf("a", "b")))
            vm.onAction(ItemAction.Edit.Rename("Mine"))
            vm.onAction(ItemAction.Edit.Rename("Mine too", shown = "Mine"))
            answer.complete(Unit)
            runCurrent()
            assertEquals<List<Map<String, FieldValue?>?>>(listOf(null) + over, collections.updatedOver)
            vm.close()
        }
    }

    @Test fun `an edit made once an own write was answered names what that one left`() = runTest(dispatcher) {
        fun holding(note: String, parent: String) =
            projectItem("p1", "Plan", extra = parentOf(parent) + ("note" to FieldValue.Text(note)))
        val mine = mapOf("note" to FieldValue.Text("Mine"))
        val eva = holding("Eva's", "eva")
        // Whether the read behind the write fails or is only slow, and what the item holds once it is read.
        for ((fails, now) in listOf(false to null, true to null, false to eva, true to eva)) {
            var stored = holding("Old", "old")
            val vm = page(accessAs(SpaceRole.EDITOR)) { stored }
            for (text in listOf(true, false)) {
                collections.updatedOver.clear()
                collections.shownTargets.clear()
                val read = CompletableDeferred<Unit>()
                collections.itemAnswer = {
                    read.await()
                    if (fails) failure(FailureKind.UNAVAILABLE) else RepositoryResult.Content(stored)
                }
                stored = now ?: holding("Mine", "own")
                fun edit(note: String, target: String) =
                    if (text) ItemAction.Edit.SetText("note", note) else ItemAction.Edit.AddTarget("parent", target)
                vm.onAction(edit("Mine", "own"))
                runCurrent()
                if (fails) {
                    read.complete(Unit)
                    runCurrent()
                    collections.itemAnswer = { RepositoryResult.Content(stored) }
                }
                vm.onAction(edit("Next", "next"))
                read.complete(Unit)
                runCurrent()
                if (text) {
                    assertEquals(listOf(null, mine.takeIf { now != null }), collections.updatedOver.toList())
                } else {
                    assertEquals<ShownTarget?>(ShownTarget("own"), collections.shownTargets.last())
                }
                stored = holding("Old", "old")
                collections.itemAnswer = { RepositoryResult.Content(stored) }
                vm.onAction(ItemAction.Refresh)
                runCurrent()
            }
            vm.close()
        }
    }

    @Test fun `a choice added or toggled behind another write names what its person saw`() = runTest(dispatcher) {
        val shown = projectItem("p1", "Plan", extra = mapOf("tags" to FieldValue.Choices(listOf("a"))))
        val eva = projectItem("p1", "Plan", extra = mapOf("tags" to FieldValue.Choices(listOf("eva"))))
        val seen = mapOf("tags" to FieldValue.Choices(listOf("a")))
        val edits = listOf(ItemAction.Edit.AddChoice("tags", "New"), ItemAction.Edit.ToggleChoice("tags", "b"))
        for (edit in edits) {
            for ((now, over) in listOf(shown to null, eva to seen)) {
                collections.updatedOver.clear()
                var stored = shown
                val vm = page(accessAs(SpaceRole.EDITOR)) { stored }
                val answer = CompletableDeferred<Unit>()
                collections.updateAnswer = {
                    answer.await()
                    stored = now
                    RepositoryResult.Content(stored)
                }
                vm.onAction(ItemAction.Edit.SetNumber("budget", 1.0))
                runCurrent()
                vm.onAction(edit)
                answer.complete(Unit)
                runCurrent()
                assertEquals(listOf(null, over), collections.updatedOver.toList(), "$edit")
                vm.close()
            }
        }
    }

    @Test fun `a value set behind a relink names what the source left`() = runTest(dispatcher) {
        var stored = projectItem("p1", "Plan", extra = mapOf("note" to FieldValue.Text("Own")))
        val vm = page(accessAs(SpaceRole.EDITOR)) { stored }
        collections.unitAnswer = {
            stored = projectItem("p1", "Plan", extra = mapOf("note" to FieldValue.Text("Source")))
            RepositoryResult.Content(Unit)
        }
        vm.onAction(ItemAction.Edit.Relink("note"))
        vm.onAction(ItemAction.Edit.SetText("note", "Mine"))
        runCurrent()
        assertEquals<List<Map<String, FieldValue?>?>>(listOf(null), collections.updatedOver)
        vm.close()
    }

    @Test fun `a value set after a relink that could not be read names the one on screen`() = runTest(dispatcher) {
        var stored = projectItem("p1", "Plan", extra = mapOf("note" to FieldValue.Text("Own")))
        val vm = page(accessAs(SpaceRole.EDITOR)) { stored }
        collections.unitAnswer = {
            stored = projectItem("p1", "Plan", extra = mapOf("note" to FieldValue.Text("Eva's")))
            RepositoryResult.Content(Unit)
        }
        collections.itemAnswer = { failure(FailureKind.UNAVAILABLE) }
        vm.onAction(ItemAction.Edit.Relink("note"))
        runCurrent()
        collections.itemAnswer = { RepositoryResult.Content(stored) }
        vm.onAction(ItemAction.Edit.SetText("note", "Mine"))
        runCurrent()
        assertEquals<List<Map<String, FieldValue?>?>>(
            listOf(mapOf("note" to FieldValue.Text("Own"))),
            collections.updatedOver,
        )
        vm.close()
    }
}
