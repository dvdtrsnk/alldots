package cz.alldots.app.presentation

import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.SeriesPlace
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.note.NotePathStep
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * What a write says its person saw when the item changed elsewhere while they typed or picked: the value the typing
 * began over, not the one the screen holds by the time the text is committed.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class TypedOverTest : MainDispatcherTest() {
    private val work = FakeWork()
    private val collections = FakeCollections()
    private val screens = CollectionViewModelFactory(
        collections,
        collections,
        items = work.itemRepository,
        undo = work.undo,
        access = accessAs(SpaceRole.EDITOR),
    )

    private fun sheet(kind: ItemKind, item: () -> WorkItem): ItemDetailsViewModel {
        work.onLoad = { _, _ -> RepositoryResult.Content(item()) }
        return work.factory(accessAs(SpaceRole.EDITOR), directoryOf()).itemDetailsViewModel(kind, item().id)
    }

    @Test fun `a text of the sheet names what the field showed when the typing began`() = runTest(dispatcher) {
        val event = aTask("e1").copy(
            kind = ItemKind.EVENT,
            title = "Eva's",
            description = "Eva's note",
            place = "Eva's place",
            url = "https://eva.example",
        )
        val cases = listOf(
            ItemDetailsAction.SetTitle("Mine", "Plan") to ItemChange.Title("Plan"),
            ItemDetailsAction.SetDescription("Mine", "") to ItemChange.Description(""),
            ItemDetailsAction.SetPlace("Mine", "Office") to ItemChange.Place("Office"),
            ItemDetailsAction.SetUrl("https://m.example", "https://a.example") to ItemChange.Url("https://a.example"),
            ItemDetailsAction.SetTitle("Mine") to null,
        )
        for ((action, over) in cases) {
            val vm = sheet(ItemKind.EVENT) { event }
            runCurrent()

            vm.onAction(action)
            runCurrent()

            assertEquals(over, work.updatedOver.last(), "$action")
            vm.close()
        }
        assertEquals(cases.size, work.updates.size)
    }

    @Test fun `a change that waits for its scope names what the sheet showed when it was made`() =
        runTest(dispatcher) {
            var stored = aTask("s1@$WORK_TODAY").copy(
                kind = ItemKind.EVENT,
                title = "Plan",
                schedule = Schedule(WORK_TODAY, "14:00", "15:30"),
                series = SeriesPlace("s1", WORK_TODAY),
            )
            val vm = sheet(ItemKind.EVENT) { stored }
            runCurrent()
            vm.onAction(ItemDetailsAction.SetTitle("Mine"))
            runCurrent()
            assertTrue(vm.state.value.askingScope)
            stored = stored.copy(title = "Eva's", version = "v2")
            work.elsewhere.emit(Unit)
            runCurrent()

            vm.onAction(ItemDetailsAction.ApplyScope(CalendarChangeScope.THIS_EVENT))
            runCurrent()

            assertEquals(ItemChange.Title("Mine"), work.updates.single().second)
            assertEquals<ItemChange?>(ItemChange.Title("Plan"), work.updatedOver.single())
            vm.close()
        }

    @Test fun `a project picked over one that is still being written names that one`() = runTest(dispatcher) {
        val answers = CompletableDeferred<Unit>()
        work.onUpdate = { item, _ ->
            answers.await()
            RepositoryResult.Content(item)
        }
        val vm = sheet(ItemKind.TASK) { aTask("t1") }
        runCurrent()
        vm.onAction(ItemDetailsAction.LoadChoices)
        runCurrent()

        vm.onAction(ItemDetailsAction.SelectProject(WORK_PROJECT.id))
        vm.onAction(ItemDetailsAction.SelectProject(HOME_PROJECT.id))
        answers.complete(Unit)
        runCurrent()

        assertEquals(
            listOf(ItemChange.Project(WORK_PROJECT.id), ItemChange.Project(HOME_PROJECT.id)),
            work.updates.map { it.second },
        )
        assertEquals<ItemChange?>(ItemChange.Project(WORK_PROJECT.id), work.updatedOver.last())
        vm.close()
    }

    @Test fun `each field of a task's card names what the card showed where the list shows another value`() =
        runTest(dispatcher) {
            val task = aTask("a", from = "09:00", project = HOME_PROJECT).copy(description = " Eva's note\n")
            work.onTasks = { RepositoryResult.Content(listOf(task)) }
            val vm = work.factory().tasksViewModel({ WORK_TODAY }, TasksStart())
            runCurrent()
            val opened = ShownTask("Plan", "", WORK_TODAY, null, null, WORK_PROJECT.id, flagged = true)
            val shownNow = ShownTask(task.title, "Eva's note", WORK_TODAY, "09:00", null, HOME_PROJECT.id, false)
            val actions = listOf(
                TasksAction.Rename("a", "Mine"),
                TasksAction.SetNotes("a", "Mine"),
                TasksAction.FlagTask("a", flagged = true),
                TasksAction.Reschedule("a", WORK_TODAY, "10:00", null),
                TasksAction.MoveToProject("a", null),
            )

            // The card is of a task the list does not show by now.
            vm.onAction(TasksAction.SetFlaggedOnly(true))
            assertTrue(vm.state.value.groups.all { it.rows.isEmpty() })
            vm.onAction(TasksAction.Batch(actions, opened))
            runCurrent()
            assertEquals(
                listOf<ItemChange?>(
                    ItemChange.Title("Plan"),
                    ItemChange.Description(""),
                    ItemChange.Flagged(true),
                    ItemChange.Reschedule(Schedule(WORK_TODAY, null, null)),
                    ItemChange.Project(WORK_PROJECT.id),
                ),
                work.updatedOver,
            )
            vm.close()

            work.updatedOver.clear()
            val again = work.factory().tasksViewModel({ WORK_TODAY }, TasksStart())
            runCurrent()
            again.onAction(TasksAction.Batch(actions, shownNow))
            runCurrent()
            assertEquals<List<ItemChange?>>(
                List(4) { null } + ItemChange.Project(HOME_PROJECT.id),
                work.updatedOver,
            )
            again.close()
        }

    private fun projectOf(eva: Map<String, FieldValue>): CollectionItem = projectItem("p1", "Eva's", extra = eva)

    @Test fun `a text of an item's page names what the field showed when the typing began`() = runTest(dispatcher) {
        val item = projectOf(mapOf("note" to FieldValue.Text("Eva's note"), "budget" to FieldValue.Number(5.0)))
        collections.itemAnswer = { RepositoryResult.Content(item) }
        collections.updateAnswer = { RepositoryResult.Content(item) }
        val cases = listOf(
            ItemAction.Edit.Rename("Mine", "Plan") to mapOf("name" to FieldValue.Text("Plan")),
            ItemAction.Edit.Rename("Mine", "") to mapOf("name" to null),
            ItemAction.Edit.SetText("note", "Mine", "Old") to mapOf("note" to FieldValue.Text("Old")),
            ItemAction.Edit.SetText("note", "Mine", "") to mapOf("note" to null),
            ItemAction.Edit.SetNumber("budget", 7.0, "3,5") to mapOf("budget" to FieldValue.Number(3.5)),
            ItemAction.Edit.SetText("note", "Mine") to null,
            ItemAction.Edit.SetText("note", "Mine", "Eva's note") to null,
        )
        for ((edit, over) in cases) {
            val vm = screens.itemViewModel("p1", "projects")
            runCurrent()

            vm.onAction(edit)
            runCurrent()

            assertEquals<Map<String, FieldValue?>?>(over, collections.updatedOver.last(), "$edit")
            vm.close()
        }
        assertEquals(cases.size, collections.updates.size)
    }

    @Test fun `a cell of a table names what it showed when the typing began for the row it was typed in`() =
        runTest(dispatcher) {
            val note = mapOf("note" to FieldValue.Text("E"))
            val rows = listOf("p1", "p2").map { projectItem(it, "Eva's", extra = note) }
            collections.queryAnswer = { _, _ -> page(*rows.toTypedArray()) }
            collections.updateAnswer = {
                RepositoryResult.Content(rows.first { it.id == collections.updates.last().first })
            }
            val vm = screens.collectionViewModel(CollectionTarget.Whole("projects", null))
            vm.onAction(CollectionAction.Table.Show)
            runCurrent()

            vm.onAction(CollectionAction.Table.SetText(listOf("p1", "p2"), "note", "Mine", mapOf("p1" to "Old")))
            vm.onAction(CollectionAction.Table.SetText(listOf("p2"), "name", "Mine", mapOf("p2" to "Plan")))
            runCurrent()

            assertEquals(
                listOf(
                    "p1" to mapOf("note" to FieldValue.Text("Old")),
                    "p2" to null,
                    "p2" to mapOf("name" to FieldValue.Text("Plan")),
                ),
                collections.updates.map { it.first }.zip(collections.updatedOver),
            )
            vm.close()
        }

    @Test fun `a cell changed while its row is being written names what it showed then`() = runTest(dispatcher) {
        val row = projectItem("p1", "Plan", extra = mapOf("note" to FieldValue.Text("Old")))
        collections.queryAnswer = { _, _ -> page(row) }
        val answers = CompletableDeferred<Unit>()
        collections.updateAnswer = {
            answers.await()
            // The server's answer brings a note another member wrote.
            val theirs = row.values + ("note" to FieldValue.Text("Eva's"))
            RepositoryResult.Content(row.copy(values = theirs, version = "v2"))
        }
        val vm = screens.collectionViewModel(CollectionTarget.Whole("projects", null))
        vm.onAction(CollectionAction.Table.Show)
        runCurrent()

        vm.onAction(CollectionAction.Table.SetNumber(listOf("p1"), "budget", 5.0))
        runCurrent()
        vm.onAction(CollectionAction.Table.SetText(listOf("p1"), "note", "Mine"))
        answers.complete(Unit)
        runCurrent()

        assertEquals<List<Map<String, FieldValue?>?>>(
            listOf(null, mapOf("note" to FieldValue.Text("Old"))),
            collections.updatedOver,
        )
        vm.close()
    }

    private fun TestScope.note(pages: FakeNotePages): NoteEditorViewModel {
        pages.paths["p1"] = listOf(NotePathStep("p1", "Eva's", "pages"))
        return NoteEditorViewModelFactory(pages, FakeJournalRepository())
            .noteEditorViewModel(NoteEditorSource.Page("p1", titleEditable = true))
            .also { runCurrent() }
    }

    @Test fun `a title of a note names the one the typing began over`() = runTest(dispatcher) {
        val pages = FakeNotePages()
        for ((action, over) in listOf(
            NoteEditorAction.SetTitle("Mine", "Trip") to "Trip",
            NoteEditorAction.SetTitle("Mine too") to "Eva's",
        )) {
            val vm = note(pages)
            vm.onAction(action)
            runCurrent()
            assertEquals(over, pages.renamedOver.last())
            assertNull(vm.state.value.problem)
            vm.close()
        }
    }

    @Test fun `a title sent once more while it is on its way is written once`() = runTest(dispatcher) {
        val pages = FakeNotePages()
        val vm = note(pages)
        // Return sends the title, and so does the field that then loses the keyboard.
        vm.onAction(NoteEditorAction.SetTitle("Mine"))
        vm.onAction(NoteEditorAction.SetTitle("Mine", "Mine"))
        runCurrent()
        vm.onAction(NoteEditorAction.SetTitle("Mine", "Mine"))
        runCurrent()
        assertEquals<List<String?>>(listOf("Eva's"), pages.renamedOver)
        vm.close()
    }
}
