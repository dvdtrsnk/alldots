package cz.alldots.app.presentation

import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.LastingIds
import cz.alldots.app.domain.ProjectNode
import cz.alldots.app.domain.ProjectSharingStatus
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RelationTarget
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SyncChanges
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

private const val MADE = "made"

/** The device knows the project it made under [MADE] as [server] now. */
private fun knownAs(server: String) = LastingIds { if (it == MADE) server else it }

/** A screen opened with the id the device made goes by the id the server knows the project by. */
@OptIn(ExperimentalCoroutinesApi::class)
class LastingProjectIdTest : MainDispatcherTest() {
    @Test fun `a list of the subtree marks no item of the project itself as a subproject's`() = runTest(dispatcher) {
        val fake = FakeCollections()
        val own = fileItem("own", "Own")
        val targets = FieldValue.Targets(listOf(RelationTarget("p1", "projects", "Parent", null)))
        fake.queryAnswer = { _, _ -> page(own.copy(values = own.values + ("projects" to targets))) }
        val vm = CollectionViewModelFactory(fake, fake, lastingIds = knownAs("p1"))
            .collectionViewModel(CollectionTarget.OfItem("files", "projects", MADE, includeSubprojects = true))
        runCurrent()

        assertEquals(listOf<String?>(null), vm.state.value.sections.flatMap { it.rows }.map { it.subproject })
        vm.close()
    }

    @Test fun `the page of a project refuses to move it under its own subproject at once`() = runTest(dispatcher) {
        val projects = listOf(treeProject("a", "Parent"), treeProject("b", "Child", parentId = "a"))
        val fake = FakeCollections()
        fake.schemaAnswer = { RepositoryResult.Content(testSchema.withDatabase(nestedProjectsDb)) }
        fake.itemAnswer = { RepositoryResult.Content(projects.first()) }
        fake.queryAnswer = { _, _ -> page(*projects.toTypedArray()) }
        val vm = CollectionViewModelFactory(fake, fake, lastingIds = knownAs("a")).itemViewModel(MADE, "projects")
        runCurrent()

        vm.onAction(ItemAction.Edit.AddTarget("parent", "b"))
        runCurrent()

        assertEquals("parent", vm.state.value.writeFailure?.propertyKey)
        assertTrue(fake.projectMoves.isEmpty())
        vm.close()
    }

    @Test fun `sharing does not call the project a part of a shared one`() = runTest(dispatcher) {
        val sharing = FakeSharing(sharingOf(ProjectSharingStatus.SHARED, rootProjectId = PROJECT))
        val factory = ProjectSharingViewModelFactory(
            sharing,
            FakeSpaces(),
            MutableSharedFlow(),
            lastingIds = knownAs(PROJECT),
        )
        val vm = factory.sharingViewModel(MADE)
        runCurrent()

        assertFalse(vm.state.value.isPartOfShared)
        vm.close()
    }

    @Test fun `the mail of a project goes by the server's id`() = runTest(dispatcher) {
        val mail = ScriptedMailRepository()
        val vm = MailViewModelFactory(
            mail,
            mail,
            ScriptedMailDraftRepository(),
            ScriptedMailboxRepository(),
            mail,
            mail,
            mailSpaces(),
            sync = SyncChanges(),
            threadLists = MemoryMailThreadListCache(),
            lastingIds = knownAs("pr1"),
        ).threadsViewModel(MailListStart(projectId = MADE))
        runCurrent()

        assertEquals("pr1", vm.state.value.projectId)
        vm.close()
    }

    private class Change(val name: String, val tree: ProjectNode, val project: ProjectRef)

    @Test fun `an open task list keeps the tasks of its project however the project changes elsewhere`() =
        runTest(dispatcher) {
            val before = ProjectRef("p", "Garden")
            listOf(
                Change("renamed", ProjectNode("p", "Orchard", null), ProjectRef("p", "Orchard")),
                Change("moved under another", ProjectNode("p", "Garden", "home"), ProjectRef("p", "Garden")),
                Change(
                    "shared",
                    ProjectNode("p", "Garden", null, tenant = Tenant.Space("s")),
                    before.copy(spaceId = "s"),
                ),
                Change("returned", ProjectNode("p", "Garden", null), before),
                Change("made on another device", ProjectNode("p", "Garden", null), before),
            ).forEach { change ->
                val work = FakeWork()
                var project = before
                work.projectAnswer = RepositoryResult.Content(listOf(before))
                val tree = ProjectTree.of(listOf(ProjectNode("p", "Garden", null)))
                work.projectTreeAnswer = RepositoryResult.Content(tree)
                work.onTasks = { RepositoryResult.Content(listOf<WorkItem>(aTask("t", project = project))) }
                val vm = work.factory().tasksViewModel({ WORK_TODAY }, TasksStart(projectId = "p"))
                runCurrent()

                project = change.project
                work.projectAnswer = RepositoryResult.Content(listOf(change.project))
                work.projectTreeAnswer = RepositoryResult.Content(ProjectTree.of(listOf(change.tree)))
                assertTrue(work.elsewhere.tryEmit(Unit), change.name)
                runCurrent()

                assertEquals("p", vm.state.value.projectId, change.name)
                assertEquals(listOf("t"), vm.state.value.groups.flatMap { it.rows }.map { it.id }, change.name)
                vm.close()
            }
        }
}
