package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.PropertyOption
import cz.alldots.app.domain.RelationTarget
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SortSpec
import cz.alldots.app.domain.ValueKind
import cz.alldots.app.domain.ValueOrigin
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The collection drawn as a table: its columns and cells, ordering by a column, and editing items from it. */
@OptIn(ExperimentalCoroutinesApi::class)
class CollectionTableTest : MainDispatcherTest() {
    private val fake = FakeCollections()
    private val work = FakeWork()
    private val factory = CollectionViewModelFactory(fake, fake, items = work.itemRepository, undo = work.undo)

    private val alpha = projectItem("p1", "Alpha", "inProgress", "2027-01-31", person = "Work")
    private val beta = projectItem("p2", "Beta", "done")

    private fun TestScope.open(vararg items: CollectionItem = arrayOf(alpha, beta)): CollectionViewModel {
        fake.queryAnswer = { _, _ -> page(*items) }
        val vm = factory.collectionViewModel(CollectionTarget.Whole("projects", null))
        vm.onAction(CollectionAction.Table.Show)
        runCurrent()
        return vm
    }

    private fun CollectionViewModel.cell(itemId: String, key: String): CollectionCell =
        assertNotNull(state.value.table).rows.first { it.itemId == itemId }.cells.first { it.propertyKey == key }

    private fun edit(vararg ids: String, done: Boolean = true) =
        CollectionAction.Table.SetChoices(ids.toList(), "status", if (done) listOf("done") else emptyList())

    @Test fun `there is no table until the screen asks for one`() = runTest(dispatcher) {
        fake.queryAnswer = { _, _ -> page(alpha) }
        val vm = factory.collectionViewModel(CollectionTarget.Whole("projects", null))
        runCurrent()
        assertNull(vm.state.value.table)
        vm.onAction(CollectionAction.Table.Show)
        runCurrent()
        assertNotNull(vm.state.value.table)
        vm.onAction(CollectionAction.Retry)
        runCurrent()
        assertNotNull(vm.state.value.table)
        vm.close()
    }

    @Test fun `every readable property but the title and the related collections is a column`() = runTest(dispatcher) {
        val vm = open()
        val table = assertNotNull(vm.state.value.table)
        assertEquals("name", table.titleKey)
        assertEquals(
            listOf("status", "date", "people", "company", "pinned", "tags", "budget", "note", "completedAt"),
            table.columns.map { it.propertyKey },
        )
        assertEquals(listOf("completedAt"), table.columns.filterNot { it.editable }.map { it.propertyKey })
        assertEquals(
            listOf("status", "date", "pinned", "budget", "completedAt"),
            table.columns.filter { it.sortable }.map { it.propertyKey },
        )
        assertEquals(FieldContent.Day("2027-01-31"), vm.cell("p1", "date").content)
        assertEquals(FieldContent.Empty, vm.cell("p2", "date").content)
        vm.close()
    }

    @Test fun `a value computed from another item is not editable`() = runTest(dispatcher) {
        val derived = projectItem(
            "p1",
            "Alpha",
            extra = mapOf("company" to FieldValue.Targets(listOf(RelationTarget("c", "companies", "Alma", null)))),
            origins = mapOf("company" to ValueOrigin(ValueKind.DERIVED, emptyList(), null)),
        )
        val vm = open(derived)
        assertFalse(vm.cell("p1", "company").editable)
        assertEquals(OriginKind.DERIVED, vm.cell("p1", "company").origin?.kind)
        assertTrue(vm.cell("p1", "people").editable)
        vm.close()
    }

    @Test fun `a column orders the rows without groups until the collection's own order comes back`() =
        runTest(dispatcher) {
            val vm = open()
            vm.onAction(CollectionAction.SelectSort(SortAxis.TITLE))
            runCurrent()

            vm.onAction(CollectionAction.Table.Sort("date", descending = true))
            runCurrent()
            assertEquals(listOf(SortSpec("date", null, true)), fake.queries.last().sort)
            assertEquals(ColumnSort("date", true), vm.state.value.table?.sort)
            assertNull(vm.state.value.selectedSort)
            assertEquals(SectionKind.NONE, vm.state.value.sections.single().kind)

            vm.onAction(CollectionAction.Table.Sort(null, descending = false))
            runCurrent()
            assertEquals(SortAxis.TITLE, vm.state.value.selectedSort)
            assertNull(vm.state.value.table?.sort)

            vm.onAction(CollectionAction.Table.Sort("date", descending = true))
            vm.onAction(CollectionAction.SelectSort(SortAxis.GROUP))
            runCurrent()
            assertNull(vm.state.value.table?.sort)
            assertEquals(SortAxis.GROUP, vm.state.value.selectedSort)
            vm.close()
        }

    @Test fun `a value shows at once on every item and is one step to undo`() = runTest(dispatcher) {
        val kinds = mutableListOf<UndoKind>()
        backgroundScope.launch { work.undo.recorded.collect { kinds += it } }
        val vm = open()
        val answers = ArrayDeque(listOf(alpha, beta).map { it.copy(values = it.values, version = "v2") })
        fake.updateAnswer = { RepositoryResult.Content(answers.removeFirst()) }
        fake.itemAnswer = { id -> RepositoryResult.Content(if (id == "p1") alpha else beta) }

        vm.onAction(CollectionAction.Table.SetNumber(listOf("p1", "p2"), "budget", 5.0))
        assertEquals(FieldContent.Number(5.0), vm.cell("p1", "budget").content)
        assertEquals(FieldContent.Number(5.0), vm.cell("p2", "budget").content)
        runCurrent()
        val change = mapOf<String, FieldValue?>("budget" to FieldValue.Number(5.0))
        assertEquals(listOf(Triple("p1", "v-p1", change), Triple("p2", "v-p2", change)), fake.updates)
        assertEquals(listOf(UndoKind.EDIT_ITEM), kinds)

        fake.updates.clear()
        fake.updateAnswer = { RepositoryResult.Content(alpha) }
        work.undo.undo()
        runCurrent()
        val cleared = mapOf<String, FieldValue?>("budget" to null)
        assertEquals(listOf(cleared, cleared), fake.updates.map { it.third })
        vm.close()
    }

    @Test fun `each kind of value is written in its own shape`() = runTest(dispatcher) {
        val writes = listOf<Pair<CollectionAction, Map<String, FieldValue?>>>(
            CollectionAction.Table.SetText(listOf("p1"), "note", " Hi ") to mapOf("note" to FieldValue.Text("Hi")),
            CollectionAction.Table.SetText(listOf("p1"), "date", "") to mapOf("date" to null),
            CollectionAction.Table.SetText(listOf("p1"), "name", "New\nname") to
                mapOf("name" to FieldValue.Text("New name")),
            CollectionAction.Table.SetNumber(listOf("p1"), "budget", 2.5) to mapOf("budget" to FieldValue.Number(2.5)),
            CollectionAction.Table.SetFlag(listOf("p1"), "pinned", true) to mapOf("pinned" to FieldValue.Flag(true)),
            edit("p1") to mapOf("status" to FieldValue.Choices(listOf("done"))),
            edit("p1", done = false) to mapOf("status" to null),
        )
        for ((action, change) in writes) {
            fake.updates.clear()
            val vm = open()
            fake.updateAnswer = { RepositoryResult.Content(alpha) }
            vm.onAction(action)
            runCurrent()
            assertEquals(listOf(change), fake.updates.map { it.third })
            vm.close()
        }
    }

    @Test fun `what would change nothing or may not be changed is not written`() = runTest(dispatcher) {
        val vm = open()
        vm.onAction(CollectionAction.Table.SetText(listOf("p1"), "name", "  "))
        vm.onAction(CollectionAction.Table.SetText(listOf("p1"), "name", "Alpha"))
        vm.onAction(edit("p2"))
        assertNull(vm.state.value.writeFailure)

        vm.onAction(CollectionAction.Table.SetText(listOf("p1"), "completedAt", "2026-01-01"))
        assertEquals(Failed(FailureKind.REJECTED), vm.state.value.writeFailure)
        runCurrent()
        assertTrue(fake.updates.isEmpty())
        vm.close()
    }

    @Test fun `choices are added and taken away beside what each item holds in one step`() = runTest(dispatcher) {
        fun tagged(item: CollectionItem, vararg keys: String) =
            item.copy(values = item.values + ("tags" to FieldValue.Choices(keys.toList())))
        val vm = open(tagged(alpha, "a", "b"), tagged(beta, "c"))
        val kinds = mutableListOf<UndoKind>()
        backgroundScope.launch { work.undo.recorded.collect { kinds += it } }
        fake.updateAnswer = { RepositoryResult.Content(alpha.copy(values = emptyMap())) }
        val ids = listOf("p1", "p2")
        vm.onAction(CollectionAction.Table.ChangeChoices(ids, "tags", added = listOf("c"), removed = listOf("a")))
        runCurrent()
        assertEquals(
            listOf<Pair<String, Map<String, FieldValue?>>>(
                "p1" to mapOf("tags" to FieldValue.Choices(listOf("b", "c"))),
            ),
            fake.updates.map { it.first to it.third },
        )
        assertEquals(listOf(UndoKind.EDIT_ITEM), kinds)

        fake.updates.clear()
        vm.onAction(CollectionAction.Table.ChangeChoices(ids, "status", listOf("done"), emptyList()))
        runCurrent()
        assertEquals(
            listOf(mapOf<String, FieldValue?>("status" to FieldValue.Choices(listOf("done")))),
            fake.updates.filter { it.first == "p1" }.map { it.third },
        )
        vm.close()
    }

    @Test fun `a change of what is being written counts from it also after a read without it`() = runTest(dispatcher) {
        fun tagged(vararg keys: String) =
            alpha.copy(values = alpha.values + ("tags" to FieldValue.Choices(keys.toList())))
        fun change(added: List<String>, removed: List<String> = emptyList()) =
            CollectionAction.Table.ChangeChoices(listOf("p1"), "tags", added, removed)
        val vm = open(tagged("a"))
        val gate = CompletableDeferred<Unit>()
        fake.updateAnswer = {
            gate.await()
            RepositoryResult.Content(tagged("a", "b").copy(version = "v2"))
        }
        vm.onAction(change(added = listOf("b")))
        runCurrent()
        // The server answers the list before it has the write, with a new name that another window gave the item.
        val read = tagged("a").let { it.copy(values = it.values + ("name" to FieldValue.Text("Renamed"))) }
        fake.queryAnswer = { _, _ -> page(read) }
        vm.onAction(CollectionAction.Refresh)
        runCurrent()

        vm.onAction(change(added = listOf("c"), removed = listOf("a")))
        val shown = vm.cell("p1", "tags").content as FieldContent.Choices
        assertEquals(listOf("b", "c"), shown.options.map { it.key })
        assertEquals("Renamed", vm.state.value.sections.single().rows.single().title)
        gate.complete(Unit)
        runCurrent()

        assertEquals(
            listOf(listOf("a", "b"), listOf("b", "c")),
            fake.updates.map { (it.third["tags"] as FieldValue.Choices).keys },
        )
        assertEquals(listOf("v-p1", "v2"), fake.updates.map { it.second })
        vm.close()
    }

    @Test fun `closing leaves the state as it was while a write runs`() = runTest(dispatcher) {
        val vm = open()
        fake.updateAnswer = { awaitCancellation() }
        vm.onAction(edit("p1"))
        runCurrent()
        val last = vm.state.value
        vm.close()
        runCurrent()
        assertTrue(last.saving)
        assertEquals(last, vm.state.value)
    }

    @Test fun `saving lasts from the first write to the last one that waits`() = runTest(dispatcher) {
        fake.schemaAnswer = { RepositoryResult.Content(testSchema.withDatabase(sectionedProjects)) }
        val vm = open()
        val gate = CompletableDeferred<Unit>()
        fake.updateAnswer = {
            gate.await()
            RepositoryResult.Content(alpha.copy(version = "v2"))
        }
        assertFalse(vm.state.value.saving)
        vm.onAction(edit("p1"))
        assertTrue(vm.state.value.saving)
        runCurrent()
        vm.onAction(CollectionAction.Table.Delete(listOf("p1")))
        vm.onAction(CollectionAction.Refresh)
        runCurrent()
        assertTrue(vm.state.value.saving, "A read in between does not end it")
        gate.complete(Unit)
        runCurrent()
        assertEquals(listOf("delete:p1"), fake.calls.filter { it.startsWith("delete:") })
        assertFalse(vm.state.value.saving)

        val option = CompletableDeferred<Unit>()
        fake.updateOptionAnswer = { _, _, _ ->
            option.await()
            failure(FailureKind.REJECTED)
        }
        vm.onAction(CollectionAction.EditSection("a", label = "Home"))
        runCurrent()
        assertTrue(vm.state.value.saving)
        option.complete(Unit)
        runCurrent()
        assertFalse(vm.state.value.saving)
        vm.close()
    }

    @Test fun `a typed number is read by the kind of its column`() = runTest(dispatcher) {
        val vm = open()
        vm.onAction(CollectionAction.Table.SetText(listOf("p1"), "budget", "many"))
        vm.onAction(CollectionAction.Table.SetText(listOf("p1"), "budget", "2,5"))
        runCurrent()
        assertEquals(
            listOf(mapOf<String, FieldValue?>("budget" to FieldValue.Number(2.5))),
            fake.updates.map { it.third },
        )
        vm.close()
    }

    @Test fun `a refused item goes back and the others keep their value`() = runTest(dispatcher) {
        val vm = open()
        val gamma = beta.copy(values = beta.values + ("budget" to FieldValue.Number(7.0)), version = "v2")
        val answers = ArrayDeque(listOf(failure(FailureKind.REJECTED), RepositoryResult.Content(gamma)))
        fake.updateAnswer = { answers.removeFirst() }

        vm.onAction(CollectionAction.Table.SetNumber(listOf("p1", "p2"), "budget", 7.0))
        runCurrent()
        assertEquals(FieldContent.Empty, vm.cell("p1", "budget").content)
        assertEquals(FieldContent.Number(7.0), vm.cell("p2", "budget").content)
        assertEquals(Failed(FailureKind.REJECTED), vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `an item keeps the relations its write does not answer with`() = runTest(dispatcher) {
        val vm = open()
        fake.updateAnswer = {
            RepositoryResult.Content(projectItem("p1", "Alpha", "done").copy(version = "v2"))
        }
        vm.onAction(edit("p1"))
        runCurrent()
        val people = vm.cell("p1", "people").content as FieldContent.Targets
        assertEquals(listOf("Work"), people.targets.map { it.title })
        vm.close()
    }

    @Test fun `a change of an item being written shows and is written after it with the new version`() =
        runTest(dispatcher) {
            val vm = open()
            val gate = CompletableDeferred<Unit>()
            val saved = projectItem("p1", "Alpha", "done").copy(version = "v2")
            fake.updateAnswer = {
                gate.await()
                RepositoryResult.Content(saved)
            }
            vm.onAction(edit("p1"))
            runCurrent()
            vm.onAction(CollectionAction.Table.SetFlag(listOf("p1"), "pinned", false))
            vm.onAction(CollectionAction.Table.SetFlag(listOf("p1"), "pinned", true))
            assertEquals(FieldContent.Flag(true), vm.cell("p1", "pinned").content)
            assertEquals(1, fake.updates.size)

            fake.updateAnswer = {
                RepositoryResult.Content(saved.copy(values = saved.values + ("pinned" to FieldValue.Flag(true))))
            }
            gate.complete(Unit)
            runCurrent()
            assertEquals(listOf("v-p1", "v2"), fake.updates.map { it.second })
            assertEquals(mapOf<String, FieldValue?>("pinned" to FieldValue.Flag(true)), fake.updates.last().third)
            assertEquals(FieldContent.Flag(true), vm.cell("p1", "pinned").content)

            fake.updates.clear()
            fake.itemAnswer = { RepositoryResult.Content(saved) }
            work.undo.undo()
            runCurrent()
            assertEquals(listOf(setOf("pinned"), setOf("status")), fake.updates.map { it.third.keys })
            vm.close()
        }

    @Test fun `a refused write takes the changes that waited for it back too`() = runTest(dispatcher) {
        val vm = open()
        val gate = CompletableDeferred<Unit>()
        fake.updateAnswer = {
            gate.await()
            failure(FailureKind.REJECTED)
        }
        vm.onAction(edit("p1"))
        runCurrent()
        vm.onAction(CollectionAction.Table.SetFlag(listOf("p1"), "pinned", true))
        gate.complete(Unit)
        runCurrent()
        assertEquals(1, fake.updates.size)
        assertEquals(FieldContent.Empty, vm.cell("p1", "pinned").content)
        assertEquals(Failed(FailureKind.REJECTED), vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `a choice made after the collection was opened is asked for until the schema names it`() =
        runTest(dispatcher) {
            val vm = open()
            assertEquals(0, fake.calls.count { it == "refreshSchema" })
            val later = beta.copy(values = beta.values + ("tags" to FieldValue.Choices(listOf("later"))))
            fake.queryAnswer = { _, _ -> page(alpha, later) }

            // The kept schema, which is older than the choice; then one that does not arrive; then one cut off.
            vm.onAction(CollectionAction.Refresh)
            runCurrent()
            fake.schemaAnswer = { failure(FailureKind.UNAVAILABLE) }
            vm.onAction(CollectionAction.Refresh)
            runCurrent()
            fake.schemaAnswer = { awaitCancellation() }
            vm.onAction(CollectionAction.Refresh)
            runCurrent()
            assertEquals(3, fake.calls.count { it == "refreshSchema" })
            val unknown = vm.state.value.table!!.columns.first { it.propertyKey == "tags" }
            assertTrue(unknown.options.none { it.key == "later" })

            val tags = projectsDb.properties.map { property ->
                if (property.key != "tags") property
                else property.copy(options = property.options + PropertyOption("later", "Later", null))
            }
            fake.schemaAnswer = {
                RepositoryResult.Content(testSchema.withDatabase(projectsDb.copy(properties = tags)))
            }
            vm.onAction(CollectionAction.Refresh)
            runCurrent()
            val content = vm.cell("p2", "tags").content as FieldContent.Choices
            assertEquals(listOf("Later"), content.options.map { it.label })
            val known = vm.state.value.table!!.columns.first { it.propertyKey == "tags" }
            assertTrue(known.options.any { it.key == "later" })
            val asked = fake.calls.count { it == "refreshSchema" }
            vm.onAction(CollectionAction.Refresh)
            runCurrent()
            assertEquals(asked, fake.calls.count { it == "refreshSchema" })
            vm.close()
        }

    @Test fun `a choice only an item of the next page holds is read with that page`() = runTest(dispatcher) {
        val vm = open()
        fake.queryAnswer = { _, _ -> page(alpha, next = "c1") }
        vm.onAction(CollectionAction.Refresh)
        runCurrent()
        val tags = projectsDb.properties.map { property ->
            if (property.key != "tags") property
            else property.copy(options = property.options + PropertyOption("later", "Later", null))
        }
        fake.schemaAnswer = { RepositoryResult.Content(testSchema.withDatabase(projectsDb.copy(properties = tags))) }
        val later = beta.copy(values = beta.values + ("tags" to FieldValue.Choices(listOf("later"))))
        fake.queryAnswer = { _, _ -> page(later) }

        vm.onAction(CollectionAction.LoadMore)
        runCurrent()

        val content = vm.cell("p2", "tags").content as FieldContent.Choices
        assertEquals(listOf("Later"), content.options.map { it.label })
        vm.close()
    }

    @Test fun `deleted items leave at once and come back with one undo`() = runTest(dispatcher) {
        val kinds = mutableListOf<UndoKind>()
        backgroundScope.launch { work.undo.recorded.collect { kinds += it } }
        val vm = open()

        vm.onAction(CollectionAction.Table.Delete(listOf("p1", "p2")))
        assertEquals(CollectionPhase.EMPTY, vm.state.value.phase)
        fake.queryAnswer = { _, _ -> page() }
        runCurrent()
        assertEquals(listOf("delete:p1", "delete:p2"), fake.calls.filter { it.startsWith("delete:") })
        assertEquals(listOf(UndoKind.DELETE_ITEM), kinds)

        work.undo.undo()
        runCurrent()
        assertEquals(listOf("p1", "p2"), work.restored)
        vm.close()
    }

    @Test fun `an item that could not be deleted is read back`() = runTest(dispatcher) {
        val vm = open()
        fake.unitAnswer = { failure(FailureKind.UNAVAILABLE) }
        vm.onAction(CollectionAction.Table.Delete(listOf("p1")))
        assertEquals(listOf("Beta"), vm.state.value.sections.single().rows.map { it.title })
        runCurrent()
        assertEquals(listOf("Alpha", "Beta"), vm.state.value.sections.single().rows.map { it.title })
        assertEquals(Failed(FailureKind.UNAVAILABLE), vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `what went through before the collection was read anew can be undone`() = runTest(dispatcher) {
        val changes = listOf<Pair<CollectionAction, UndoKind>>(
            edit("p1", "p2") to UndoKind.EDIT_ITEM,
            CollectionAction.Table.Delete(listOf("p1", "p2")) to UndoKind.DELETE_ITEM,
        )
        val kinds = mutableListOf<UndoKind>()
        backgroundScope.launch { work.undo.recorded.collect { kinds += it } }
        val bare = projectItem("p2", "Beta", "inProgress")
        for ((change, kind) in changes) {
            kinds.clear()
            val vm = open(alpha, bare)
            var written = 0
            fake.updateAnswer = {
                written += 1
                if (written > 1) awaitCancellation()
                RepositoryResult.Content(alpha.copy(version = "v2"))
            }
            fake.unitAnswer = {
                written += 1
                if (written > 1) awaitCancellation()
                RepositoryResult.Content(Unit)
            }
            vm.onAction(change)
            runCurrent()
            assertEquals(emptyList(), kinds)

            vm.onAction(CollectionAction.Retry)
            runCurrent()

            assertEquals(listOf(kind), kinds)
            vm.close()
        }
    }

    @Test fun `a cell changed on the answer of another cell's change names what the row shows`() = runTest(dispatcher) {
        val row = projectItem("p1", "Plan", extra = mapOf("note" to FieldValue.Text("Old")))
        val vm = open(row)
        // Eva cleared the note meanwhile: the answer holds none, and the row still shows it.
        val answered = row.values - "note" + ("budget" to FieldValue.Number(1.0))
        fake.updateAnswer = { RepositoryResult.Content(row.copy(values = answered, version = "v3")) }
        vm.onAction(CollectionAction.Table.SetNumber(listOf("p1"), "budget", 1.0))
        runCurrent()
        vm.onAction(CollectionAction.Table.SetText(listOf("p1"), "note", "Mine"))
        runCurrent()
        val note = mapOf("note" to FieldValue.Text("Old"))
        assertEquals<List<Map<String, FieldValue?>?>>(listOf(null, note), fake.updatedOver)

        vm.onAction(CollectionAction.Refresh)
        runCurrent()
        vm.onAction(CollectionAction.Table.SetText(listOf("p1"), "note", "Mine too"))
        runCurrent()
        assertNull(fake.updatedOver.last(), "The row was read again")
        vm.close()
    }

    @Test fun `a cell changed again while its change is being written names what that one wrote`() =
        runTest(dispatcher) {
            fun note(text: String): Map<String, FieldValue?> = mapOf("note" to FieldValue.Text(text))
            // What the answer of the first change holds, what the editor of the second showed, and what that one names.
            val cases = listOf(
                Triple("Eva's", "Mine", note("Mine")),
                Triple("Eva's", "Old", note("Mine")),
                Triple("Mine", "Mine", note("Mine")),
                Triple("Mine", "Old", note("Mine")),
            )
            for ((answered, shown, over) in cases) {
                fake.updatedOver.clear()
                val row = projectItem("p1", "Plan", extra = mapOf("note" to FieldValue.Text("Old")))
                val vm = open(row)
                val gate = CompletableDeferred<Unit>()
                fake.updateAnswer = {
                    gate.await()
                    val values = row.values + ("note" to FieldValue.Text(answered))
                    RepositoryResult.Content(row.copy(values = values, version = "v2"))
                }
                vm.onAction(CollectionAction.Table.SetText(listOf("p1"), "note", "Mine"))
                runCurrent()
                vm.onAction(CollectionAction.Table.SetText(listOf("p1"), "note", "Mine too", mapOf("p1" to shown)))
                gate.complete(Unit)
                runCurrent()

                assertEquals<List<Map<String, FieldValue?>?>>(listOf(null, over), fake.updatedOver, "$answered $shown")
                vm.close()
            }
        }
}

/** The table over the projects, whose rows are a tree in sections. */
@OptIn(ExperimentalCoroutinesApi::class)
class CollectionTableOfProjectsTest : ProjectSectionsTestBase() {
    @Test fun `a dimmed project has cells and can be edited`() = runTest(dispatcher) {
        matching = listOf(childProject)
        val vm = open()
        vm.onAction(CollectionAction.Table.Show)
        runCurrent()
        fake.updateAnswer = { RepositoryResult.Content(parentProject) }

        vm.onAction(CollectionAction.Table.SetText(listOf("p1"), "name", "Renamed"))
        val shown = vm.state.value.sections.flatMap { it.tree }.first { it.row.id == "p1" }
        assertTrue(shown.dimmed)
        assertEquals("Renamed", shown.row.title)
        runCurrent()
        assertEquals(listOf("p1"), fake.updates.map { it.first })
        vm.close()
    }

    @Test fun `a column order goes before the status order inside a section`() = runTest(dispatcher) {
        val done = treeProject("p5", "Done project", status = "done")
        matching = listOf(done, otherProject)
        all = matching
        val vm = open()
        fun ids() = vm.state.value.sections.single { it.kind == SectionKind.UNSORTED }.tree.map { it.row.id }
        assertEquals(listOf("p4", "p5"), ids())

        vm.onAction(CollectionAction.Table.Sort("name", descending = false))
        runCurrent()
        assertEquals(listOf("p5", "p4"), ids())
        vm.close()
    }

    @Test fun `a change and a deletion wait for the write of another flow`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val saved = otherProject.copy(version = "v2")
        val vm = open()
        fake.updateAnswer = {
            gate.await()
            RepositoryResult.Content(saved)
        }
        vm.onAction(CollectionAction.MoveToSection("p4", "", "a"))
        runCurrent()
        vm.onAction(CollectionAction.Table.SetText(listOf("p4"), "name", "Renamed"))
        vm.onAction(CollectionAction.Table.Delete(listOf("p4")))
        runCurrent()
        assertEquals(listOf("p4" to otherProject.version), fake.updates.map { it.first to it.second })
        assertTrue(fake.calls.none { it.startsWith("delete:") })

        gate.complete(Unit)
        runCurrent()
        assertEquals(listOf(otherProject.version, "v2"), fake.updates.map { it.second })
        assertTrue("delete:p4" in fake.calls)
        vm.close()
    }

    @Test fun `a change that waits for the write of another flow names what the row showed then`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val vm = open()
            val renamed = otherProject.values + ("name" to FieldValue.Text("Eva's"))
            fake.updateAnswer = {
                gate.await()
                RepositoryResult.Content(otherProject.copy(values = renamed, version = "v2"))
            }
            vm.onAction(CollectionAction.MoveToSection("p4", "", "a"))
            runCurrent()
            vm.onAction(CollectionAction.Table.SetText(listOf("p4"), "name", "Mine"))
            gate.complete(Unit)
            runCurrent()

            assertEquals(2, fake.updates.size)
            assertEquals<Map<String, FieldValue?>?>(
                mapOf("name" to otherProject.values["name"]),
                fake.updatedOver.last(),
            )
            vm.close()
        }

    @Test fun `a change that waits for a write is dropped with it when the collection is read anew`() =
        runTest(dispatcher) {
            val vm = open()
            fake.updateAnswer = { awaitCancellation() }
            vm.onAction(CollectionAction.MoveToSection("p4", "", "a"))
            runCurrent()
            vm.onAction(CollectionAction.Table.SetText(listOf("p4"), "name", "Renamed"))
            runCurrent()

            vm.onAction(CollectionAction.Retry)
            runCurrent()

            assertEquals(1, fake.updates.size)
            assertNull(vm.state.value.writeFailure)
            vm.close()
        }
}
