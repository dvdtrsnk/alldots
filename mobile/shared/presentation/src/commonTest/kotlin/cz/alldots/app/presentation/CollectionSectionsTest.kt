package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.PropertyOption
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.ValueKind
import cz.alldots.app.domain.ValueOrigin
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The sections of a database that declares a section property, and moving an item between them. */
@OptIn(ExperimentalCoroutinesApi::class)
class CollectionSectionsTest : MainDispatcherTest() {
    private val fake = FakeCollections()
    private val factory = CollectionViewModelFactory(fake, fake)
    private val taggedProjects = projectsDb.copy(facetBarProperty = "tags")

    private fun tagged(id: String, title: String, vararg tags: String): CollectionItem =
        projectItem(
            id,
            title,
            extra = if (tags.isEmpty()) emptyMap() else mapOf("tags" to FieldValue.Choices(tags.toList())),
        )

    private fun TestScope.open(
        vararg items: CollectionItem,
        schema: CollectionSchema = testSchema.with(taggedProjects),
    ): CollectionViewModel {
        fake.schemaAnswer = { RepositoryResult.Content(schema) }
        fake.queryAnswer = { _, _ -> page(*items) }
        val vm = factory.collectionViewModel(CollectionTarget.Whole("projects", null))
        runCurrent()
        return vm
    }

    private fun CollectionViewModel.layout(): List<Pair<String, List<String>>> =
        state.value.sections.map { section -> "${section.kind}:${section.key}" to section.rows.map { it.id } }

    @Test fun `a declared property sections the list by its values in option order with the unsorted last`() =
        runTest(dispatcher) {
            val vm = open(
                tagged("p1", "Alpha", "z"),
                tagged("p2", "Beta", "b", "a"),
                tagged("p3", "Gamma"),
                tagged("p4", "Delta", "b"),
            )
            assertEquals(
                listOf(
                    "OPTION:a" to listOf("p2"),
                    "OPTION:b" to listOf("p2", "p4"),
                    "OPTION:z" to listOf("p1"),
                    "UNSORTED:" to listOf("p3"),
                ),
                vm.layout(),
            )
            val a = vm.state.value.sections.first()
            assertEquals("A", a.label)
            assertTrue(vm.state.value.sectionsMovable)
            vm.close()
        }

    @Test fun `the rows of every section follow the order of the status options with the rows without one last`() =
        runTest(dispatcher) {
            fun item(id: String, status: String?, vararg tags: String) = projectItem(
                id,
                id,
                status = status,
                extra = if (tags.isEmpty()) emptyMap() else mapOf("tags" to FieldValue.Choices(tags.toList())),
            )
            val vm = open(
                item("p1", "done", "a"),
                item("p2", "longTerm", "a"),
                item("p3", null, "a"),
                item("p4", "inProgress", "a"),
                item("p5", "longTerm", "a"),
                item("p6", "done"),
                item("p7", "longTerm"),
            )
            assertEquals(
                listOf("OPTION:a" to listOf("p4", "p2", "p5", "p1", "p3"), "UNSORTED:" to listOf("p7", "p6")),
                vm.layout(),
            )
            vm.close()
        }

    @Test fun `the unsorted section stays while empty and a tag nobody holds has no section`() = runTest(dispatcher) {
        val vm = open(tagged("p1", "Alpha", "a"))
        assertEquals(listOf("OPTION:a" to listOf("p1"), "UNSORTED:" to emptyList()), vm.layout())
        vm.close()
    }

    @Test fun `ordering by title keeps the tag sections`() = runTest(dispatcher) {
        val vm = open(tagged("p1", "Alpha", "a"), tagged("p2", "Beta", "a"))
        vm.onAction(CollectionAction.SelectSort(SortAxis.TITLE))
        runCurrent()
        assertEquals(SortAxis.TITLE, vm.state.value.selectedSort)
        assertEquals(listOf("OPTION:a" to listOf("p1", "p2"), "UNSORTED:" to emptyList()), vm.layout())
        vm.close()
    }

    @Test fun `an item moved on the answer of its last move names the section it is shown in`() = runTest(dispatcher) {
        val vm = open(tagged("p1", "Alpha", "a"))
        fake.updateAnswer = { RepositoryResult.Content(tagged("p1", "Alpha", "b").copy(version = "v2")) }
        vm.onAction(CollectionAction.MoveToSection("p1", "a", "b"))
        runCurrent()
        vm.onAction(CollectionAction.MoveToSection("p1", "b", "a"))
        runCurrent()
        val shown = mapOf("tags" to FieldValue.Choices(listOf("b")))
        assertEquals<List<Map<String, FieldValue?>?>>(listOf(null, shown), fake.updatedOver)
        vm.close()
    }

    @Test fun `a board keeps its status columns and moves nothing`() = runTest(dispatcher) {
        val vm = open(tagged("p1", "Alpha", "a"))
        vm.onAction(CollectionAction.SelectLayout(CollectionLayout.BOARD))
        runCurrent()
        assertTrue(vm.state.value.sections.all { it.kind == SectionKind.OPTION && it.key != "a" })
        assertFalse(vm.state.value.sectionsMovable)
        vm.onAction(CollectionAction.MoveToSection("p1", "a", "b"))
        runCurrent()
        assertTrue(fake.updates.isEmpty())
        assertEquals(FailureKind.REJECTED, vm.state.value.writeFailure?.kind)
        vm.close()
    }

    private fun schemaWithTag(
        key: String,
        label: String,
        color: String? = null,
        icon: String? = null,
    ): CollectionSchema = testSchema.with(
        taggedProjects.copy(
            properties = taggedProjects.properties.map { property ->
                if (property.key != "tags") {
                    property
                } else {
                    property.copy(
                        options = property.options.map {
                            if (it.key == key) it.copy(label = label, color = color ?: it.color, icon = icon) else it
                        },
                    )
                }
            },
        ),
    )

    @Test fun `editing an area writes the changed fields and shows the database again with the choice changed`() =
        runTest(dispatcher) {
            val vm = open(tagged("p1", "Alpha", "a"))
            fake.schemaAnswer = { RepositoryResult.Content(schemaWithTag("a", "Home", "#FF3B30", "house.fill")) }
            vm.onAction(CollectionAction.EditSection("a", " Home ", "#FF3B30", "house.fill"))
            runCurrent()
            assertEquals(
                listOf("updateOption:id-tags:a:Home:#FF3B30:icon=house.fill", "refreshSchema"),
                fake.calls.take(2),
            )
            val section = vm.state.value.sections.first { it.key == "a" }
            assertEquals("Home", section.label)
            assertEquals("#FF3B30", section.color)
            assertEquals("house.fill", section.icon)
            assertEquals(listOf("p1"), section.rows.map { it.id })
            assertNull(vm.state.value.writeFailure)
            vm.close()
        }

    @Test fun `a refused edit of an area reports the failure and leaves the sections`() = runTest(dispatcher) {
        fake.updateOptionAnswer = { _, _, _ -> failure(FailureKind.REJECTED) }
        val vm = open(tagged("p1", "Alpha", "a"))
        val before = vm.layout()
        vm.onAction(CollectionAction.EditSection("a", "Home", null, null))
        runCurrent()
        assertEquals(before, vm.layout())
        assertEquals(FailureKind.REJECTED, vm.state.value.writeFailure?.kind)
        assertEquals("A", vm.state.value.sections.first { it.key == "a" }.label)
        vm.close()
    }

    @Test fun `an edit that went through but whose database could not be opened again reports the failure`() =
        runTest(dispatcher) {
            val vm = open(tagged("p1", "Alpha", "a"))
            fake.schemaAnswer = { failure(FailureKind.UNAVAILABLE) }
            vm.onAction(CollectionAction.EditSection("a", "Home", null, null))
            runCurrent()
            assertEquals(listOf("updateOption:id-tags:a:Home:null", "refreshSchema"), fake.calls.take(2))
            assertEquals(FailureKind.UNAVAILABLE, vm.state.value.writeFailure?.kind)
            assertEquals(listOf("p1"), vm.state.value.sections.first { it.key == "a" }.rows.map { it.id })
            vm.close()
        }

    @Test fun `an edit of a choice the section property does not have is rejected without a write`() =
        runTest(dispatcher) {
            val vm = open(tagged("p1", "Alpha", "a"))
            vm.onAction(CollectionAction.EditSection("missing", "Home", null, null))
            runCurrent()
            assertTrue(fake.calls.none { it.startsWith("updateOption") })
            assertEquals(FailureKind.REJECTED, vm.state.value.writeFailure?.kind)
            vm.close()
        }

    @Test fun `an edit that changes nothing or has an empty name writes nothing`() = runTest(dispatcher) {
        val vm = open(tagged("p1", "Alpha", "a"))
        vm.onAction(CollectionAction.EditSection("a", null, null, null))
        vm.onAction(CollectionAction.EditSection("a", "   ", null, null))
        runCurrent()
        assertTrue(fake.calls.none { it.startsWith("updateOption") })
        assertNull(vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `a second edit while one is being written is ignored`() = runTest(dispatcher) {
        val answer = CompletableDeferred<RepositoryResult<PropertyOption>>()
        fake.updateOptionAnswer = { _, _, _ -> answer.await() }
        val vm = open(tagged("p1", "Alpha", "a"))
        vm.onAction(CollectionAction.EditSection("a", "Home", null, null))
        runCurrent()
        vm.onAction(CollectionAction.EditSection("a", "Garden", null, null))
        runCurrent()
        assertEquals(1, fake.calls.count { it.startsWith("updateOption") })
        answer.complete(RepositoryResult.Content(PropertyOption("a", "Home", null)))
        runCurrent()
        vm.close()
    }

    @Test fun `the state names the property a section is a value of and none for other sections`() =
        runTest(dispatcher) {
            val vm = open(tagged("p1", "Alpha", "a"))
            assertEquals("tags", vm.state.value.sectionPropertyKey)
            vm.onAction(CollectionAction.SelectLayout(CollectionLayout.BOARD))
            runCurrent()
            assertEquals("status", vm.state.value.sectionPropertyKey)
            vm.close()

            val plain = open(tagged("p1", "Alpha", "a"), schema = testSchema)
            plain.onAction(CollectionAction.SelectSort(SortAxis.TITLE))
            runCurrent()
            assertNull(plain.state.value.sectionPropertyKey)
            plain.onAction(CollectionAction.SelectSort(SortAxis.GROUP))
            runCurrent()
            assertEquals("status", plain.state.value.sectionPropertyKey)
            plain.close()
        }

    @Test fun `a database without the declaration is sectioned as before and reads no facet`() = runTest(dispatcher) {
        val vm = open(tagged("p1", "Alpha", "a"), schema = testSchema)
        assertTrue(vm.state.value.sections.none { it.kind == SectionKind.UNSORTED })
        assertFalse(vm.state.value.sectionsMovable)
        assertTrue(fake.facetQueries.isEmpty())
        vm.close()
    }

    @Test fun `a declaration naming a property that is no select sections nothing`() = runTest(dispatcher) {
        val vm = open(tagged("p1", "Alpha", "a"), schema = testSchema.with(projectsDb.copy(facetBarProperty = "note")))
        assertTrue(vm.state.value.sections.none { it.kind == SectionKind.UNSORTED })
        assertFalse(vm.state.value.sectionsMovable)
        vm.close()
    }

    @Test fun `moving between tags swaps the tag at once keeps the others and takes the saved item`() =
        runTest(dispatcher) {
            val answer = CompletableDeferred<RepositoryResult<CollectionItem>>()
            fake.updateAnswer = { answer.await() }
            val vm = open(tagged("p1", "Alpha", "a", "z"))
            vm.onAction(CollectionAction.MoveToSection("p1", "a", "b"))
            runCurrent()
            val written = mapOf<String, FieldValue?>("tags" to FieldValue.Choices(listOf("z", "b")))
            assertEquals(Triple("p1", "v-p1", written), fake.updates.single())
            assertEquals(
                listOf("OPTION:b" to listOf("p1"), "OPTION:z" to listOf("p1"), "UNSORTED:" to emptyList()),
                vm.layout(),
            )
            answer.complete(RepositoryResult.Content(tagged("p1", "Alpha saved", "b")))
            runCurrent()
            assertEquals(listOf("OPTION:b" to listOf("p1"), "UNSORTED:" to emptyList()), vm.layout())
            assertEquals("Alpha saved", vm.state.value.sections.first().rows.single().title)
            assertNull(vm.state.value.writeFailure)
            vm.close()
        }

    @Test fun `a moved item that only the queue knows keeps the values its answer leaves out`() = runTest(dispatcher) {
        val vm = open(tagged("p1", "Alpha", "a"))
        fake.updateAnswer = {
            val made = tagged("p1", "Alpha", "b")
            RepositoryResult.Content(made.copy(values = made.values.filterKeys { it == "tags" }, version = "queued"))
        }
        vm.onAction(CollectionAction.MoveToSection("p1", from = "a", to = "b"))
        runCurrent()
        val row = vm.state.value.sections.first { it.key == "b" }.rows.single()
        assertEquals("Alpha", row.title)
        assertEquals("inProgress", row.group?.key)
        vm.close()
    }

    @Test fun `moving to a tag the item already holds only removes the one it left`() = runTest(dispatcher) {
        fake.updateAnswer = { RepositoryResult.Content(tagged("p1", "Alpha", "b")) }
        val vm = open(tagged("p1", "Alpha", "a", "b"))
        vm.onAction(CollectionAction.MoveToSection("p1", "a", "b"))
        runCurrent()
        assertEquals(mapOf<String, FieldValue?>("tags" to FieldValue.Choices(listOf("b"))), fake.updates.single().third)
        vm.close()
    }

    @Test fun `moving to the unsorted section clears the tags`() = runTest(dispatcher) {
        fake.updateAnswer = { RepositoryResult.Content(tagged("p1", "Alpha")) }
        val vm = open(tagged("p1", "Alpha", "a", "b"))
        vm.onAction(CollectionAction.MoveToSection("p1", "a", ""))
        runCurrent()
        assertEquals(mapOf<String, FieldValue?>("tags" to null), fake.updates.single().third)
        assertEquals(listOf("UNSORTED:" to listOf("p1")), vm.layout())
        vm.close()
    }

    @Test fun `moving out of the unsorted section adds the tag`() = runTest(dispatcher) {
        fake.updateAnswer = { RepositoryResult.Content(tagged("p1", "Alpha", "a")) }
        val vm = open(tagged("p1", "Alpha"), tagged("p2", "Beta", "a"))
        vm.onAction(CollectionAction.MoveToSection("p1", "", "a"))
        runCurrent()
        assertEquals(mapOf<String, FieldValue?>("tags" to FieldValue.Choices(listOf("a"))), fake.updates.single().third)
        assertEquals(listOf("OPTION:a" to listOf("p1", "p2"), "UNSORTED:" to emptyList()), vm.layout())
        vm.close()
    }

    @Test fun `a refused move puts the item back and reports the failure`() = runTest(dispatcher) {
        fake.updateAnswer = { failure(FailureKind.REJECTED) }
        val vm = open(tagged("p1", "Alpha", "a"))
        val before = vm.layout()
        vm.onAction(CollectionAction.MoveToSection("p1", "a", "b"))
        runCurrent()
        assertEquals(before, vm.layout())
        assertEquals(FailureKind.REJECTED, vm.state.value.writeFailure?.kind)
        vm.close()
    }

    @Test fun `a refused move leaves an item that a newer read replaced`() = runTest(dispatcher) {
        val answer = CompletableDeferred<RepositoryResult<CollectionItem>>()
        fake.updateAnswer = { answer.await() }
        val vm = open(tagged("p1", "Alpha", "a"))
        vm.onAction(CollectionAction.MoveToSection("p1", "a", "b"))
        runCurrent()
        fake.queryAnswer = { _, _ -> page(tagged("p1", "Alpha", "z")) }
        vm.onAction(CollectionAction.Refresh)
        runCurrent()
        answer.complete(failure(FailureKind.UNAVAILABLE))
        runCurrent()
        assertEquals(listOf("OPTION:z" to listOf("p1"), "UNSORTED:" to emptyList()), vm.layout())
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.writeFailure?.kind)
        vm.close()
    }

    @Test fun `a second move of an item still being written is ignored`() = runTest(dispatcher) {
        val answer = CompletableDeferred<RepositoryResult<CollectionItem>>()
        fake.updateAnswer = { answer.await() }
        val vm = open(tagged("p1", "Alpha", "a"))
        vm.onAction(CollectionAction.MoveToSection("p1", "a", "b"))
        runCurrent()
        vm.onAction(CollectionAction.MoveToSection("p1", "b", ""))
        runCurrent()
        assertEquals(1, fake.updates.size)
        answer.complete(RepositoryResult.Content(tagged("p1", "Alpha", "b")))
        runCurrent()
        vm.close()
    }

    @Test fun `a move to the same section or of an item not loaded writes nothing`() = runTest(dispatcher) {
        val vm = open(tagged("p1", "Alpha", "a"))
        vm.onAction(CollectionAction.MoveToSection("p1", "a", "a"))
        vm.onAction(CollectionAction.MoveToSection("missing", "a", "b"))
        runCurrent()
        assertTrue(fake.updates.isEmpty())
        assertNull(vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `a derived value is not moved`() = runTest(dispatcher) {
        val derived = tagged("p1", "Alpha", "a")
            .copy(origins = mapOf("tags" to ValueOrigin(ValueKind.DERIVED, emptyList(), null)))
        val vm = open(derived)
        vm.onAction(CollectionAction.MoveToSection("p1", "a", "b"))
        runCurrent()
        assertTrue(fake.updates.isEmpty())
        assertEquals(FailureKind.REJECTED, vm.state.value.writeFailure?.kind)
        vm.close()
    }

    @Test fun `a system section property is sectioned but not movable`() = runTest(dispatcher) {
        val system = taggedProjects.copy(
            properties = taggedProjects.properties.map { if (it.key == "tags") it.copy(system = true) else it },
        )
        val vm = open(tagged("p1", "Alpha", "a"), schema = testSchema.with(system))
        assertEquals(SectionKind.OPTION, vm.state.value.sections.first().kind)
        assertFalse(vm.state.value.sectionsMovable)
        vm.onAction(CollectionAction.MoveToSection("p1", "a", "b"))
        runCurrent()
        assertTrue(fake.updates.isEmpty())
        assertEquals(FailureKind.REJECTED, vm.state.value.writeFailure?.kind)
        vm.close()
    }

    @Test fun `a system section property cannot be edited`() = runTest(dispatcher) {
        val system = taggedProjects.copy(
            properties = taggedProjects.properties.map { if (it.key == "tags") it.copy(system = true) else it },
        )
        val vm = open(tagged("p1", "Alpha", "a"), schema = testSchema.with(system))
        vm.onAction(CollectionAction.EditSection("a", "Home", null, null))
        runCurrent()
        assertTrue(fake.calls.none { it.startsWith("updateOption") })
        assertEquals(FailureKind.REJECTED, vm.state.value.writeFailure?.kind)
        vm.close()
    }

    @Test fun `a single select section property holds only the section moved to`() {
        val status = assertNotNull(projectsDb.property("status"))
        assertEquals(PropertyKind.SELECT, status.kind)
        val moved = movedChoices(status, listOf("inProgress"), "inProgress", "done")
        assertEquals(FieldValue.Choices(listOf("done")), moved)
        assertNull(movedChoices(status, listOf("inProgress"), "inProgress", ""))
    }

    @Test fun `the sheet offers the section property even when the schema knew none of its tags`() =
        runTest(dispatcher) {
            val untagged = taggedProjects.copy(
                properties = taggedProjects.properties.map {
                    if (it.key == "tags") it.copy(options = emptyList()) else it
                },
            )
            fake.facetsAnswer = {
                RepositoryResult.Content(
                    listOf(
                        cz.alldots.app.domain.FacetResult(
                            "tags",
                            listOf(cz.alldots.app.domain.FacetValue("a", "Client", null, 1)),
                        ),
                    ),
                )
            }
            val vm = open(tagged("p1", "Alpha", "a"), schema = testSchema.with(untagged))
            vm.onAction(CollectionAction.Filter.Open)
            runCurrent()
            assertTrue("tags" in fake.facetQueries.last().second)
            val tags = assertNotNull(vm.state.value.filterSheet).groups.single { it.propertyKey == "tags" }
            assertEquals(listOf("Client"), tags.options.map { it.label })
            vm.close()
        }

    @Test fun `the row subtitle includes the project's tags`() = runTest(dispatcher) {
        val vm = open(tagged("p1", "Alpha", "a", "b"))
        val row = vm.state.value.sections.first().rows.single()
        assertEquals(
            listOf<FieldContent>(FieldContent.Choices(listOf(OptionView("a", "A", null), OptionView("b", "B", null)))),
            row.subtitle,
        )
        vm.close()
    }
}

private fun CollectionSchema.with(database: CollectionDatabase) =
    copy(databases = databases.map { if (it.id == database.id) database else it })
