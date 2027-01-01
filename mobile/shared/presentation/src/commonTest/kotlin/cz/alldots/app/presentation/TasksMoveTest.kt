package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemMoveRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.ItemMoveOutcome
import cz.alldots.app.domain.ItemMovePreview
import cz.alldots.app.domain.ItemMoveRepository
import cz.alldots.app.domain.ItemMoveResult
import cz.alldots.app.domain.ProjectNode
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class FakeMoves : ItemMoveRepository {
    val previews = mutableListOf<Pair<String, String?>>()
    val moves = mutableListOf<Triple<String, String?, Tenant>>()
    var previewAnswer: RepositoryResult<ItemMoveOutcome<ItemMovePreview>> =
        RepositoryResult.Content(ItemMoveOutcome.Done(ItemMovePreview(true, null)))
    var moveAnswer: RepositoryResult<ItemMoveOutcome<ItemMoveResult>> =
        RepositoryResult.Content(ItemMoveOutcome.Done(ItemMoveResult.Moved))

    override suspend fun preview(itemId: String, from: Tenant, projectId: String?) =
        heldBack() ?: previewAnswer.also { previews += itemId to projectId }

    /** While set, a sent move stays unanswered until it completes. */
    var moveGate: CompletableDeferred<Unit>? = null

    override suspend fun move(
        itemId: String,
        from: Tenant,
        projectId: String?,
        to: Tenant,
    ): RepositoryResult<ItemMoveOutcome<ItemMoveResult>> {
        heldBack()?.let { return it }
        moves += Triple(itemId, projectId, to)
        moveGate?.await()
        return moveAnswer
    }
}

private val HIDDEN = ProjectRef("p-hidden", "Hidden")

@OptIn(ExperimentalCoroutinesApi::class)
class TasksMoveTest : MainDispatcherTest() {
    private val fake = FakeWork()
    private val shared = SharedProjectsFixture(fake)
    private val moves = FakeMoves()

    private fun tasks() = fake.factory(
        lists = shared.lists,
        me = { "u1" },
        choices = ProjectChoices(Tenant.Personal, fake.catalog, moves),
    ).tasksViewModel({ WORK_TODAY }, TasksStart())

    private fun row(vm: TasksViewModel, id: String) = vm.state.value.groups.flatMap { it.rows }.first { it.id == id }

    private data class Row(val from: Tenant, val project: ProjectRef?, val to: ProjectRef?, val moves: Boolean)

    @Test fun `a project of the same tenant is an edit and any other one a move`() = runTest(dispatcher) {
        val space = Tenant.Space("s1")
        val cases = listOf(
            Row(Tenant.Personal, null, OWN_PROJECT, moves = false),
            Row(space, SHARED_PROJECT, SHARED_SUBPROJECT, moves = false),
            Row(Tenant.Personal, OWN_PROJECT, null, moves = false),
            Row(space, SHARED_PROJECT, null, moves = true),
            Row(Tenant.Personal, OWN_PROJECT, SHARED_PROJECT, moves = true),
            Row(space, SHARED_PROJECT, OWN_PROJECT, moves = true),
            Row(space, SHARED_PROJECT, OTHER_SHARED, moves = true),
        )
        cases.forEach { case ->
            fake.updates.clear()
            moves.previews.clear()
            shared.tasks = listOf(aTask("t", project = case.project).copy(tenant = case.from))
            val vm = tasks()
            runCurrent()

            vm.onAction(TasksAction.MoveToProject("t", case.to?.id))
            runCurrent()

            if (case.moves) {
                assertEquals(listOf<Pair<String, String?>>("t" to case.to?.id), moves.previews, "$case")
                assertTrue(fake.updates.isEmpty(), "$case")
                assertEquals(case.project?.id, row(vm, "t").projectId, "$case")
                assertTrue(moves.moves.isEmpty(), "nothing is written before the confirmation")
            } else {
                assertEquals(listOf<ItemChange>(ItemChange.Project(case.to?.id)), fake.updates.map { it.second })
                assertTrue(moves.previews.isEmpty(), "$case")
            }
        }
    }

    @Test fun `a confirmed move replaces the tenant and project of the row and is no undo step`() =
        runTest(dispatcher) {
            shared.tasks = listOf(aTask("t", project = OWN_PROJECT))
            val vm = tasks()
            runCurrent()
            vm.onAction(TasksAction.MoveToProject("t", SHARED_PROJECT.id))
            runCurrent()

            shared.tasks = listOf(aTask("t", project = SHARED_PROJECT).inSpace())
            val revision = fake.undo.revision.value
            vm.onAction(TasksAction.ConfirmMove)
            runCurrent()

            assertEquals(listOf(Triple("t", SHARED_PROJECT.id as String?, Tenant.Space("s1") as Tenant)), moves.moves)
            assertEquals("s1", row(vm, "t").spaceId)
            assertEquals(ItemMoveView(), vm.state.value.move)
            assertEquals(revision, fake.undo.revision.value)
        }

    @Test fun `a batch writes the other changes first and moves nothing when one failed`() = runTest(dispatcher) {
        shared.tasks = listOf(aTask("t", project = OWN_PROJECT))
        val vm = tasks()
        runCurrent()
        val batch = TasksAction.Batch(
            listOf(TasksAction.Rename("t", "New"), TasksAction.MoveToProject("t", SHARED_PROJECT.id)),
        )

        fake.onUpdate = { _, _ -> RepositoryResult.Failure(FailureKind.REJECTED) }
        vm.onAction(batch)
        runCurrent()
        assertTrue(moves.previews.isEmpty())

        fake.onUpdate = { item, _ -> RepositoryResult.Content(item) }
        vm.onAction(batch)
        runCurrent()
        assertEquals(1, moves.previews.size)
        assertEquals(ItemChange.Title("New"), fake.updates.last().second)
    }

    @Test fun `tasks moved together ask one after the other and a dismissal drops the rest`() = runTest(dispatcher) {
        shared.tasks = listOf("a", "b", "c").map { aTask(it, project = OWN_PROJECT) }
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.Batch(listOf("a", "b", "c").map { TasksAction.MoveToProject(it, SHARED_PROJECT.id) }))
        runCurrent()
        assertEquals(listOf("a"), moves.previews.map { it.first })

        vm.onAction(TasksAction.ConfirmMove)
        runCurrent()
        assertEquals(listOf("a", "b"), moves.previews.map { it.first })

        vm.onAction(TasksAction.DismissMove)
        runCurrent()
        assertEquals(listOf("a", "b"), moves.previews.map { it.first })
        assertEquals(1, moves.moves.size)
    }

    @Test fun `a waiting move of a task that left the list is reported as not made`() = runTest(dispatcher) {
        val (first, second) = listOf("a", "b").map { aTask(it, project = OWN_PROJECT) }
        shared.tasks = listOf(first, second)
        val vm = tasks()
        runCurrent()
        vm.onAction(TasksAction.Batch(listOf("a", "b").map { TasksAction.MoveToProject(it, SHARED_PROJECT.id) }))
        runCurrent()

        shared.tasks = listOf(first)
        vm.onAction(TasksAction.Refresh)
        runCurrent()
        vm.onAction(TasksAction.ConfirmMove)
        runCurrent()

        assertEquals(listOf("a"), moves.previews.map { it.first })
        assertEquals(FailureKind.REJECTED, vm.state.value.notice)
    }

    @Test fun `a refusal and a missing connection are shown and the row stays`() = runTest(dispatcher) {
        val cases = listOf<Pair<RepositoryResult<ItemMoveOutcome<ItemMovePreview>>, ItemMoveView>>(
            RepositoryResult.Content(ItemMoveOutcome.Refused(ItemMoveRefusal.OWNER_REQUIRED))
                to ItemMoveView(refusal = ItemMoveRefusal.OWNER_REQUIRED),
            RepositoryResult.Failure(FailureKind.UNAVAILABLE) to ItemMoveView(failure = FailureKind.UNAVAILABLE),
        )
        cases.forEach { (answer, shown) ->
            shared.tasks = listOf(aTask("t", project = OWN_PROJECT))
            moves.previewAnswer = answer
            val vm = tasks()
            runCurrent()

            vm.onAction(TasksAction.MoveToProject("t", SHARED_PROJECT.id))
            runCurrent()

            assertEquals(shown, vm.state.value.move)
            assertNull(row(vm, "t").spaceId)
        }
    }

    @Test fun `a project the person can only read is refused without a request`() = runTest(dispatcher) {
        shared.tasks = listOf(aTask("t", project = OWN_PROJECT))
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.MoveToProject("t", READ_ONLY_PROJECT.id))
        runCurrent()

        assertEquals(ItemMoveRefusal.READ_ONLY, vm.state.value.move.refusal)
        assertTrue(moves.previews.isEmpty())
    }

    @Test fun `a new move after a refused one asks the waiting moves again`() = runTest(dispatcher) {
        shared.tasks = listOf("a", "b", "c").map { aTask(it, project = OWN_PROJECT) }
        moves.previewAnswer = RepositoryResult.Content(ItemMoveOutcome.Refused(ItemMoveRefusal.OWNER_REQUIRED))
        val vm = tasks()
        runCurrent()
        vm.onAction(TasksAction.Batch(listOf("a", "b").map { TasksAction.MoveToProject(it, SHARED_PROJECT.id) }))
        runCurrent()

        vm.onAction(TasksAction.MoveToProject("c", SHARED_PROJECT.id))
        runCurrent()

        assertEquals(listOf("a", "b"), moves.previews.map { it.first })
    }

    @Test fun `a shared task's new project is not held over what a later read says at the same version`() =
        runTest(dispatcher) {
            val task = aTask("t", project = SHARED_PROJECT).inSpace()
            shared.tasks = listOf(task)
            fake.onUpdate = { item, change ->
                assertEquals(SHARED_SUBPROJECT.id, (change as ItemChange.Project).projectId)
                RepositoryResult.Content(item.copy(project = SHARED_SUBPROJECT))
            }
            val vm = tasks()
            runCurrent()

            vm.onAction(TasksAction.MoveToProject("t", SHARED_SUBPROJECT.id))
            runCurrent()
            vm.onAction(TasksAction.Refresh)
            runCurrent()

            assertEquals(SHARED_PROJECT.id, row(vm, "t").projectId)
        }

    @Test fun `a write answered after the move changes nothing of the moved row`() = runTest(dispatcher) {
        listOf(true, false).forEach { saved ->
            shared.tasks = listOf(aTask("t", project = OWN_PROJECT))
            val moveGate = CompletableDeferred<Unit>().also { moves.moveGate = it }
            val write = CompletableDeferred<Unit>()
            fake.onUpdate = { item, _ ->
                write.await()
                if (saved) RepositoryResult.Content(item) else RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            }
            val vm = tasks()
            runCurrent()
            vm.onAction(TasksAction.MoveToProject("t", SHARED_PROJECT.id))
            runCurrent()
            vm.onAction(TasksAction.ConfirmMove)
            vm.onAction(TasksAction.Rename("t", "New"))
            runCurrent()

            shared.tasks = listOf(aTask("t", project = SHARED_PROJECT).inSpace())
            moveGate.complete(Unit)
            runCurrent()
            write.complete(Unit)
            runCurrent()

            assertEquals("s1", row(vm, "t").spaceId, "saved $saved")
            assertEquals(SHARED_PROJECT.id, row(vm, "t").projectId, "saved $saved")
            vm.close()
        }
    }

    @Test fun `a move to a project the list does not know changes nothing and says why`() = runTest(dispatcher) {
        val space = Tenant.Space("s1")
        val nodes = listOf(OWN_PROJECT, SHARED_PROJECT).map { it.node() }
        val closed = ProjectNode("p-closed", "Old", null, closed = true)
        val cases = listOf(
            Triple("p-gone", emptySet<Tenant>(), FailureKind.NOT_FOUND),
            Triple("p-gone", setOf<Tenant>(space), FailureKind.UNAVAILABLE),
            Triple(OWN_PROJECT.id, setOf<Tenant>(space), null),
            Triple("p-closed", setOf<Tenant>(space), null),
            // The task is in it already, though neither the list nor its tree has it.
            Triple(HIDDEN.id, setOf<Tenant>(space), null),
        )
        cases.forEach { (project, unanswered, notice) ->
            fake.updates.clear()
            moves.previews.clear()
            val current = if (project == HIDDEN.id) HIDDEN else OWN_PROJECT
            fake.projectTreeAnswer =
                RepositoryResult.Content(ProjectTree.of(nodes + closed, emptySet(), unanswered))
            shared.tasks = listOf(aTask("t", project = current))
            val vm = tasks()
            runCurrent()

            vm.onAction(TasksAction.MoveToProject("t", project))
            runCurrent()

            assertEquals(notice, vm.state.value.notice, "$project $unanswered")
            assertTrue(fake.updates.isEmpty() && moves.previews.isEmpty(), project)
            assertEquals(current.id, row(vm, "t").projectId, project)
            vm.close()
        }
    }

    @Test fun `a batch with a move to an unknown project makes its other changes`() = runTest(dispatcher) {
        shared.tasks = listOf(aTask("t", project = OWN_PROJECT))
        val vm = tasks()
        runCurrent()

        vm.onAction(
            TasksAction.Batch(
                listOf(TasksAction.MoveToProject("t", "p-gone"), TasksAction.FlagTask("t", true)),
            ),
        )
        runCurrent()

        assertEquals(listOf<ItemChange>(ItemChange.Flagged(true)), fake.updates.map { it.second })
        assertEquals(FailureKind.NOT_FOUND, vm.state.value.notice)
    }
}
