package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemMoveAudience
import cz.alldots.app.core.ItemMoveRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.DeleteImpact
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.ProjectMoveOutcome
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The detail of a project: where it sits in the tree, what it counts, and closing what is below it. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemProjectTest : MainDispatcherTest() {
    private val fake = FakeCollections()
    private val factory = CollectionViewModelFactory(fake, fake)

    private val parentProject = treeProject("a", "Parent project")
    private val childProject = treeProject("b", "Child project", parentId = "a")
    private val grandchildProject = treeProject("c", "Grandchild project", parentId = "b")
    private val closedChild = treeProject("e", "Closed child project", parentId = "a", status = "done")
    private val otherProject = treeProject("d", "Other project")
    private var everyone: List<CollectionItem> =
        listOf(parentProject, childProject, grandchildProject, closedChild, otherProject)

    private fun TestScope.open(id: String = "a"): ItemViewModel {
        fake.schemaAnswer = { RepositoryResult.Content(testSchema.withDatabase(nestedProjectsDb)) }
        fake.itemAnswer = { requested -> everyone.first { it.id == requested }.let { RepositoryResult.Content(it) } }
        fake.queryAnswer = { _, _ -> page(*everyone.toTypedArray()) }
        val vm = factory.itemViewModel(id, "projects")
        runCurrent()
        return vm
    }

    private fun ItemViewModel.project() = assertNotNull(state.value.project)

    private fun line(id: String, title: String, closed: Boolean = false) = ProjectLine(id, title, null, closed)

    @Test fun `a project shows the project above it and every project below it with its depth`() =
        runTest(dispatcher) {
            val vm = open("b")

            val project = vm.project()

            assertEquals(line("a", "Parent project"), project.parent)
            assertEquals(listOf(SubprojectLine(line("c", "Grandchild project"), 1)), project.subprojects)
            assertTrue(project.includeSubprojects)
            assertNull(project.closeOffer)
            assertEquals(false, project.closing)
            vm.close()
        }

    @Test fun `the subprojects of a project come parents first with their depth and whether they are closed`() =
        runTest(dispatcher) {
            val vm = open("a")

            assertEquals(
                listOf(
                    SubprojectLine(line("b", "Child project"), 1),
                    SubprojectLine(line("c", "Grandchild project"), 2),
                    SubprojectLine(line("e", "Closed child project", closed = true), 1),
                ),
                vm.project().subprojects,
            )
            vm.close()
        }

    @Test fun `a project names the shared projects missing from its related collections`() = runTest(dispatcher) {
        fake.missingProjects = listOf("Garden")

        val vm = open("a")

        assertEquals(listOf("Garden"), vm.state.value.unavailableProjects)
        vm.close()
    }

    @Test fun `a project tells its own colour or that it has none`() = runTest(dispatcher) {
        everyone = listOf(
            projectItem("a", "Blue project", extra = mapOf("color" to FieldValue.Text("#007AFF"))),
            otherProject,
        )
        val coloured = open("a")
        assertEquals("#007AFF", coloured.project().color)
        coloured.close()
        val plain = open("d")
        assertNull(plain.project().color)
        plain.close()
    }

    @Test fun `a top level project has no parent`() = runTest(dispatcher) {
        val vm = open("d")

        assertNull(vm.project().parent)
        assertTrue(vm.project().subprojects.isEmpty())
        vm.close()
    }

    @Test fun `an item of another database has no project view and reads no projects`() = runTest(dispatcher) {
        fake.itemAnswer = { RepositoryResult.Content(fileItem("f1", "Invoice")) }
        val vm = factory.itemViewModel("f1", "files")
        runCurrent()

        assertEquals(ItemPhase.CONTENT, vm.state.value.phase)
        assertNull(vm.state.value.project)
        assertTrue(fake.queries.isEmpty())
        vm.close()
    }

    @Test fun `a project whose list of projects fails to read is still a detail without its project view`() =
        runTest(dispatcher) {
            fake.schemaAnswer = { RepositoryResult.Content(testSchema.withDatabase(nestedProjectsDb)) }
            fake.itemAnswer = { RepositoryResult.Content(parentProject) }
            fake.queryAnswer = { _, _ -> failure(FailureKind.UNAVAILABLE) }

            val vm = factory.itemViewModel("a", "projects")
            runCurrent()

            assertEquals(ItemPhase.CONTENT, vm.state.value.phase)
            assertNull(vm.state.value.project)
            vm.close()
        }

    @Test fun `a parent of a project whose tree cannot be read is refused and nothing is written`() =
        runTest(dispatcher) {
            val edits = listOf(
                ItemAction.Edit.AddTarget("parent", "d"),
                ItemAction.Edit.RemoveTarget("parent", "d"),
            )
            for (edit in edits) {
                fake.schemaAnswer = { RepositoryResult.Content(testSchema.withDatabase(nestedProjectsDb)) }
                fake.itemAnswer = { RepositoryResult.Content(parentProject) }
                fake.queryAnswer = { _, _ -> failure(FailureKind.UNAVAILABLE) }
                val vm = factory.itemViewModel("a", "projects")
                runCurrent()

                vm.onAction(edit)
                runCurrent()

                assertEquals(ItemWriteFailure("parent", FailureKind.UNAVAILABLE), vm.state.value.writeFailure, "$edit")
                assertTrue(fake.projectMoves.isEmpty() && fake.calls.none { "parent" in it }, fake.calls.toString())
                vm.close()
            }
        }

    // Counting the subprojects.

    @Test fun `the related collections count the subprojects too until the person leaves them out`() =
        runTest(dispatcher) {
            val vm = open("a")

            assertEquals(listOf("a" to true), fake.relatedCalls)

            vm.onAction(ItemAction.Project.SetIncludeSubprojects(false))
            runCurrent()

            assertEquals(listOf("a" to true, "a" to false), fake.relatedCalls)
            assertEquals(false, vm.project().includeSubprojects)
            vm.close()
        }

    @Test fun `counting the subprojects again reads the related collections again`() = runTest(dispatcher) {
        val vm = open("a")
        vm.onAction(ItemAction.Project.SetIncludeSubprojects(false))
        runCurrent()

        vm.onAction(ItemAction.Project.SetIncludeSubprojects(true))
        runCurrent()

        assertEquals(listOf("a" to true, "a" to false, "a" to true), fake.relatedCalls)
        assertTrue(vm.project().includeSubprojects)
        vm.close()
    }

    @Test fun `choosing what is already chosen reads nothing again`() = runTest(dispatcher) {
        val vm = open("a")

        vm.onAction(ItemAction.Project.SetIncludeSubprojects(true))
        runCurrent()

        assertEquals(listOf("a" to true), fake.relatedCalls)
        vm.close()
    }

    @Test fun `the choice of an item that is no project is ignored`() = runTest(dispatcher) {
        fake.itemAnswer = { RepositoryResult.Content(fileItem("f1", "Invoice")) }
        val vm = factory.itemViewModel("f1", "files")
        runCurrent()
        val reads = fake.relatedCalls.size

        vm.onAction(ItemAction.Project.SetIncludeSubprojects(false))
        runCurrent()

        assertEquals(reads, fake.relatedCalls.size)
        assertNull(vm.state.value.project)
        vm.close()
    }

    // Closing the subprojects too.

    private fun ItemViewModel.setStatus(status: String) {
        onAction(ItemAction.Edit.SetChoices("status", listOf(status)))
    }

    @Test fun `closing a project with active subprojects offers to close them too`() = runTest(dispatcher) {
        val vm = open("a")

        vm.setStatus("done")
        runCurrent()

        assertEquals(CloseOffer("done", 2), vm.project().closeOffer)
        vm.close()
    }

    @Test fun `archiving a project offers the same`() = runTest(dispatcher) {
        val vm = open("a")

        vm.setStatus("archived")
        runCurrent()

        assertEquals(CloseOffer("archived", 2), vm.project().closeOffer)
        vm.close()
    }

    @Test fun `a project with no active subproject offers nothing`() = runTest(dispatcher) {
        val vm = open("d")

        vm.setStatus("done")
        runCurrent()

        assertNull(vm.project().closeOffer)
        vm.close()
    }

    @Test fun `a project whose subprojects are all closed offers nothing`() = runTest(dispatcher) {
        everyone = listOf(parentProject, treeProject("e", "Closed child project", "a", status = "done"))
        val vm = open("a")

        vm.setStatus("done")
        runCurrent()

        assertNull(vm.project().closeOffer)
        vm.close()
    }

    @Test fun `setting a status that keeps the project open offers nothing and takes an offer back`() =
        runTest(dispatcher) {
            val vm = open("a")
            vm.setStatus("done")
            runCurrent()

            vm.setStatus("longTerm")
            runCurrent()

            assertNull(vm.project().closeOffer)
            vm.close()
        }

    @Test fun `a write of another property offers nothing and leaves the offer as it is`() = runTest(dispatcher) {
        val vm = open("a")
        vm.setStatus("done")
        runCurrent()

        vm.onAction(ItemAction.Edit.SetChoices("tags", listOf("a")))
        runCurrent()

        assertEquals(CloseOffer("done", 2), vm.project().closeOffer)
        vm.close()
    }

    @Test fun `a status write that fails offers nothing`() = runTest(dispatcher) {
        fake.updateAnswer = { failure(FailureKind.UNAVAILABLE) }
        val vm = open("a")

        vm.setStatus("done")
        runCurrent()

        assertNull(vm.project().closeOffer)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.writeFailure?.kind)
        vm.close()
    }

    @Test fun `a status written to a multi value or to none offers nothing`() = runTest(dispatcher) {
        val vm = open("a")

        vm.onAction(ItemAction.Edit.SetChoices("status", listOf("done", "archived")))
        runCurrent()
        assertNull(vm.project().closeOffer)

        vm.onAction(ItemAction.Edit.SetChoices("status", emptyList()))
        runCurrent()
        assertNull(vm.project().closeOffer)
        vm.close()
    }

    @Test fun `the offer is dropped when the next read finds no active subproject`() = runTest(dispatcher) {
        val vm = open("a")
        everyone = listOf(
            parentProject,
            treeProject("b", "Child project", "a", status = "done"),
            treeProject("c", "Grandchild project", "b", status = "done"),
        )

        vm.setStatus("done")
        runCurrent()

        assertNull(vm.project().closeOffer)
        vm.close()
    }

    @Test fun `a status write of a project whose projects could not be read offers nothing`() = runTest(dispatcher) {
        fake.schemaAnswer = { RepositoryResult.Content(testSchema.withDatabase(nestedProjectsDb)) }
        fake.itemAnswer = { RepositoryResult.Content(parentProject) }
        fake.queryAnswer = { _, _ -> failure(FailureKind.UNAVAILABLE) }
        val vm = factory.itemViewModel("a", "projects")
        runCurrent()
        fake.updates.clear()

        vm.setStatus("done")
        runCurrent()

        assertNull(vm.state.value.project)
        assertNull(vm.state.value.writeFailure)
        assertEquals(1, fake.updates.size)
        vm.close()
    }

    @Test fun `closing the subprojects writes the status of the project on each active one in tree order`() =
        runTest(dispatcher) {
            val vm = open("a")
            vm.setStatus("done")
            runCurrent()
            fake.updates.clear()
            val readsBefore = fake.itemReads

            vm.onAction(ItemAction.Project.CloseSubprojects)
            runCurrent()

            val done = mapOf<String, FieldValue?>("status" to FieldValue.Choices(listOf("done")))
            assertEquals(listOf(Triple("b", "v-b", done), Triple("c", "v-c", done)), fake.updates)
            assertNull(vm.project().closeOffer)
            assertEquals(false, vm.project().closing)
            assertNull(vm.state.value.writeFailure)
            assertTrue(fake.itemReads > readsBefore)
            vm.close()
        }

    @Test fun `archiving the project archives its subprojects`() = runTest(dispatcher) {
        val vm = open("a")
        vm.setStatus("archived")
        runCurrent()
        fake.updates.clear()

        vm.onAction(ItemAction.Project.CloseSubprojects)
        runCurrent()

        assertEquals(
            listOf("b", "c"),
            fake.updates.map { it.first },
        )
        assertTrue(fake.updates.all { it.third["status"] == FieldValue.Choices(listOf("archived")) })
        vm.close()
    }

    @Test fun `closing stops at the first subproject that fails and keeps the offer`() = runTest(dispatcher) {
        val vm = open("a")
        vm.setStatus("done")
        runCurrent()
        fake.updates.clear()
        fake.updateAnswer = { failure(FailureKind.UNAVAILABLE) }

        vm.onAction(ItemAction.Project.CloseSubprojects)
        runCurrent()

        assertEquals(listOf("b"), fake.updates.map { it.first })
        assertEquals(CloseOffer("done", 2), vm.project().closeOffer)
        assertEquals(false, vm.project().closing)
        assertEquals(ItemWriteFailure("status", FailureKind.UNAVAILABLE), vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `closing shows that it is closing until the writes are answered and ignores a second request`() =
        runTest(dispatcher) {
            val vm = open("a")
            vm.setStatus("done")
            runCurrent()
            fake.updates.clear()
            val answer = CompletableDeferred<RepositoryResult<CollectionItem>>()
            fake.updateAnswer = { answer.await() }

            vm.onAction(ItemAction.Project.CloseSubprojects)
            runCurrent()
            assertTrue(vm.project().closing)
            vm.onAction(ItemAction.Project.CloseSubprojects)
            runCurrent()

            assertEquals(1, fake.updates.size)
            fake.updateAnswer = { RepositoryResult.Content(childProject) }
            answer.complete(RepositoryResult.Content(childProject))
            runCurrent()
            assertEquals(false, vm.project().closing)
            vm.close()
        }

    @Test fun `closing without an offer writes nothing`() = runTest(dispatcher) {
        val vm = open("a")

        vm.onAction(ItemAction.Project.CloseSubprojects)
        runCurrent()

        assertTrue(fake.updates.isEmpty())
        vm.close()
    }

    @Test fun `dismissing the offer takes it back and writes nothing`() = runTest(dispatcher) {
        val vm = open("a")
        vm.setStatus("done")
        runCurrent()
        fake.updates.clear()

        vm.onAction(ItemAction.Project.DismissCloseOffer)

        assertNull(vm.project().closeOffer)
        assertTrue(fake.updates.isEmpty())
        vm.close()
    }

    @Test fun `dismissing an offer of an item that is no project changes nothing`() = runTest(dispatcher) {
        fake.itemAnswer = { RepositoryResult.Content(fileItem("f1", "Invoice")) }
        val vm = factory.itemViewModel("f1", "files")
        runCurrent()
        val before = vm.state.value

        vm.onAction(ItemAction.Project.DismissCloseOffer)
        vm.onAction(ItemAction.Project.CloseSubprojects)
        runCurrent()

        assertEquals(before, vm.state.value)
        vm.close()
    }

    // What deleting a project reaches.

    @Test fun `deleting a project states how many subprojects it leaves at the top level`() = runTest(dispatcher) {
        fake.impactAnswer = { RepositoryResult.Content(DeleteImpact(emptyList(), 0, 0, 0, 0, 0, 0, subprojects = 2)) }
        val vm = open("a")

        vm.onAction(ItemAction.Deletion.Request)
        runCurrent()

        assertEquals(2, vm.state.value.deletion?.impact?.subprojects)
        vm.close()
    }

    @Test fun `a delete impact without subprojects counts none`() = runTest(dispatcher) {
        val vm = open("d")

        vm.onAction(ItemAction.Deletion.Request)
        runCurrent()

        assertEquals(0, vm.state.value.deletion?.impact?.subprojects)
        vm.close()
    }

    // The generic picker of a relation that points at projects.

    @Test fun `the picker of a relation to projects offers each open project with the names above it`() =
        runTest(dispatcher) {
            val vm = open("d")

            vm.onAction(ItemAction.Picker.Open("parent"))
            runCurrent()

            assertEquals(
                listOf(
                    TargetView("a", "projects", "Parent project", null, listOf("Parent project")),
                    TargetView("b", "projects", "Child project", null, listOf("Parent project", "Child project")),
                    TargetView(
                        "c", "projects", "Grandchild project", null,
                        listOf("Parent project", "Child project", "Grandchild project"),
                    ),
                    TargetView("d", "projects", "Other project", null, listOf("Other project")),
                ),
                vm.state.value.picker?.candidates,
            )
            vm.close()
        }

    @Test fun `the picker of a relation to projects finds a project by the name of the one above it`() =
        runTest(dispatcher) {
            val vm = open("d")
            vm.onAction(ItemAction.Picker.Open("parent"))
            runCurrent()

            vm.onAction(ItemAction.Picker.Search("child project"))
            runCurrent()

            assertEquals(listOf("b", "c"), vm.state.value.picker?.candidates?.map { it.id })
            vm.close()
        }

    // A parent of another tenant.

    private val moves = FakeItemMoves()

    private fun TestScope.openToMove(outcome: ProjectMoveOutcome): ItemViewModel {
        fake.moveProjectAnswer = { RepositoryResult.Content(outcome) }
        fake.schemaAnswer = { RepositoryResult.Content(testSchema.withDatabase(nestedProjectsDb)) }
        fake.itemAnswer = { requested -> RepositoryResult.Content(everyone.first { it.id == requested }) }
        fake.queryAnswer = { _, _ -> page(*everyone.toTypedArray()) }
        val vm = CollectionViewModelFactory(fake, fake, moves = moves).itemViewModel("d", "projects")
        runCurrent()
        vm.onAction(ItemAction.Edit.AddTarget("parent", "a"))
        runCurrent()
        return vm
    }

    private val sharedParent = ProjectMoveOutcome.NeedsItemMove(ProjectRef("a", "Parent project", spaceId = "space-a"))

    @Test fun `a parent of another tenant is asked about and the project moves only once confirmed`() =
        runTest(dispatcher) {
            val vm = openToMove(sharedParent)

            assertEquals(ItemMoveAudience.OTHERS_SEE, vm.state.value.move.offer?.audience)
            assertEquals(listOf("preview d a"), moves.calls)

            vm.onAction(ItemAction.ConfirmMove)
            runCurrent()

            assertEquals(listOf("preview d a", "move d a Space(id=space-a)"), moves.calls)
            assertEquals(ItemMoveView(), vm.state.value.move)
            vm.close()
        }

    @Test fun `a dismissed parent of another tenant writes nothing`() = runTest(dispatcher) {
        val vm = openToMove(sharedParent)

        vm.onAction(ItemAction.DismissMove)
        vm.onAction(ItemAction.ConfirmMove)
        runCurrent()

        assertEquals(listOf("preview d a"), moves.calls)
        assertEquals(ItemMoveView(), vm.state.value.move)
        vm.close()
    }

    @Test fun `a parent that sharing refuses is shown and moves nothing`() = runTest(dispatcher) {
        ItemMoveRefusal.entries.forEach { refusal ->
            val vm = openToMove(ProjectMoveOutcome.RefusedBySharing(refusal))

            assertEquals(ItemMoveView(refusal = refusal), vm.state.value.move, "$refusal")
            vm.close()
        }
        assertTrue(moves.calls.isEmpty())
    }

    @Test fun `an older parent write asks nothing once another parent is chosen`() = runTest(dispatcher) {
        val held = CompletableDeferred<Unit>()
        val vm = openToMove(ProjectMoveOutcome.Moved)
        var asked = 0
        fake.moveProjectAnswer = {
            asked += 1
            if (asked > 1) RepositoryResult.Content(ProjectMoveOutcome.Moved)
            else held.await().let { RepositoryResult.Content(sharedParent) }
        }

        vm.onAction(ItemAction.Edit.AddTarget("parent", "a"))
        runCurrent()
        vm.onAction(ItemAction.Edit.AddTarget("parent", "e"))
        // The read after the older write fails, so the newer choice is dropped before its turn.
        fake.itemAnswer = { failure(FailureKind.UNAVAILABLE) }
        held.complete(Unit)
        runCurrent()

        assertEquals(ItemMoveView(), vm.state.value.move)
        assertTrue(moves.calls.isEmpty())
        vm.close()
    }

    @Test fun `a parent written where the project is asks nothing`() = runTest(dispatcher) {
        val vm = openToMove(ProjectMoveOutcome.Moved)

        assertEquals(listOf<Pair<String, String?>>("d" to "a"), fake.projectMoves)
        assertEquals(ItemMoveView(), vm.state.value.move)
        assertTrue(moves.calls.isEmpty())
        vm.close()
    }

    @Test fun `the page offers to close only what the person may write, also after it is read again`() =
        runTest(dispatcher) {
            val read = treeProject("f", "Read child", parentId = "a").copy(readOnly = true)
            val cases = listOf(listOf(childProject, closedChild, read) to 1, listOf(closedChild, read) to null)
            for ((below, count) in cases) {
                everyone = listOf(parentProject) + below
                fake.updates.clear()
                val vm = open("a")
                vm.setStatus("done")
                runCurrent()
                vm.onAction(ItemAction.Refresh)
                runCurrent()

                assertEquals(count?.let { CloseOffer("done", it) }, vm.project().closeOffer)
                fake.updates.clear()
                vm.onAction(ItemAction.Project.CloseSubprojects)
                runCurrent()
                assertEquals(listOfNotNull(count?.let { "b" }), fake.updates.map { it.first })
                vm.close()
            }
        }
}
