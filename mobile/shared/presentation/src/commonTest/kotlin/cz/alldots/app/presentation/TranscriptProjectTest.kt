package cz.alldots.app.presentation

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemMoveAudience
import cz.alldots.app.core.ItemMoveRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.ItemMoveOutcome
import cz.alldots.app.domain.ItemMovePreview
import cz.alldots.app.domain.ItemMoveRepository
import cz.alldots.app.domain.ItemMoveResult
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.TranscriptContextValue
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val OWN = ProjectRef("own", "Own")
private val FIRST = ProjectRef("first", "First", spaceId = "s1", isShared = true)
private val BELOW = ProjectRef("below", "Below", parentId = "first", spaceId = "s1")
private val SECOND = ProjectRef("second", "Second", spaceId = "s2", isShared = true)
private val LOCKED = ProjectRef("locked", "Locked", spaceId = "s3", isShared = true, readOnly = true)

private class ScriptedMoves : ItemMoveRepository {
    val calls = mutableListOf<String>()
    var changesAudience = false
    var previewAnswer: RepositoryResult<ItemMoveOutcome<ItemMovePreview>>? = null
    var result: ItemMoveResult = ItemMoveResult.Moved

    override suspend fun preview(
        itemId: String,
        from: Tenant,
        projectId: String?,
    ): RepositoryResult<ItemMoveOutcome<ItemMovePreview>> {
        heldBack()?.let { return it }
        calls += "preview $projectId"
        return previewAnswer
            ?: RepositoryResult.Content(ItemMoveOutcome.Done(ItemMovePreview(changesAudience, null)))
    }

    override suspend fun move(
        itemId: String,
        from: Tenant,
        projectId: String?,
        to: Tenant,
    ): RepositoryResult<ItemMoveOutcome<ItemMoveResult>> {
        heldBack()?.let { return it }
        calls += "move $projectId $to"
        return RepositoryResult.Content(ItemMoveOutcome.Done(result))
    }
}

private class ScriptedCatalog(var projects: RepositoryResult<List<ProjectRef>>) : CatalogRepository {
    override suspend fun projects() = heldBack() ?: projects

    override suspend fun projectTree(): RepositoryResult<ProjectTree> = error("not read")

    override suspend fun people(): RepositoryResult<List<EntityRef>> = error("not read")
}

@OptIn(ExperimentalCoroutinesApi::class)
class TranscriptProjectTest : MainDispatcherTest() {
    private val moves = ScriptedMoves()
    private val catalog = ScriptedCatalog(RepositoryResult.Content(listOf(OWN, FIRST, BELOW, SECOND, LOCKED)))

    private fun TestScope.screen(
        from: Tenant = Tenant.Personal,
        role: SpaceRole? = null,
        transcript: ScriptedTranscript = ScriptedTranscript(),
    ): TranscriptViewModel {
        val access = role?.let { SempSpaceFixture(it).access }
        val vm = TranscriptViewModel(
            "tr-1",
            transcript,
            LoggedPlayer(),
            access = access,
            projects = moveChoices(catalog, moves, from),
        )
        runCurrent()
        return vm
    }

    private fun TestScope.pick(vm: TranscriptViewModel, projectId: String?) {
        vm.onAction(TranscriptAction.Project.OpenPicker)
        runCurrent()
        vm.onAction(TranscriptAction.Project.Pick(projectId))
        runCurrent()
    }

    @Test fun `the picker offers the projects the person may write to`() = runTest(dispatcher) {
        val vm = screen()
        assertTrue(vm.state.value.canSetProject)

        vm.onAction(TranscriptAction.Project.OpenPicker)
        runCurrent()

        val picker = vm.state.value.picker
        assertEquals(TranscriptProjectsPhase.READY, picker?.phase)
        assertEquals(listOf(OWN, FIRST, BELOW, SECOND), picker?.projects)
        vm.close()
    }

    @Test fun `a list that fails is told and read again`() = runTest(dispatcher) {
        catalog.projects = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val vm = screen()

        vm.onAction(TranscriptAction.Project.OpenPicker)
        runCurrent()
        assertEquals(TranscriptProjectsPhase.ERROR, vm.state.value.picker?.phase)
        catalog.projects = RepositoryResult.Content(listOf(OWN))
        vm.onAction(TranscriptAction.Project.Retry)
        runCurrent()

        assertEquals(listOf(OWN), vm.state.value.picker?.projects)
        vm.close()
    }

    @Test fun `a project of the same tenant moves without a question`() = runTest(dispatcher) {
        val vm = screen()

        pick(vm, "own")

        assertEquals(listOf("preview own", "move own Personal"), moves.calls)
        assertNull(vm.state.value.picker)
        assertNull(vm.state.value.move.offer)
        vm.close()
    }

    @Test fun `a move between audiences asks and writes nothing before it is confirmed`() = runTest(dispatcher) {
        moves.changesAudience = true
        val cases = listOf(
            Triple(Tenant.Personal, "first", ItemMoveAudience.OTHERS_SEE),
            Triple(Tenant.Space("s1"), "own", ItemMoveAudience.OTHERS_LOSE),
            Triple(Tenant.Space("s1"), "second", ItemMoveAudience.OTHERS_CHANGE),
        )
        for ((from, project, audience) in cases) {
            moves.calls.clear()
            val vm = screen(from, role = if (from == Tenant.Personal) null else SpaceRole.EDITOR)

            pick(vm, project)
            assertEquals(audience, vm.state.value.move.offer?.audience)
            assertEquals(listOf("preview $project"), moves.calls)
            vm.onAction(TranscriptAction.Project.ConfirmMove)
            runCurrent()

            assertEquals(2, moves.calls.size)
            vm.close()
        }
    }

    @Test fun `without a project is offered and dismissing writes nothing`() = runTest(dispatcher) {
        moves.changesAudience = true
        val vm = screen(Tenant.Space("s1"), role = SpaceRole.OWNER)

        pick(vm, null)
        assertEquals(ItemMoveAudience.OTHERS_LOSE, vm.state.value.move.offer?.audience)
        vm.onAction(TranscriptAction.Project.DismissMove)
        vm.onAction(TranscriptAction.Project.ConfirmMove)
        runCurrent()

        assertEquals(listOf("preview null"), moves.calls)
        assertNull(vm.state.value.move.offer)
        vm.close()
    }

    @Test fun `a refusal a failure and copied files are shown`() = runTest(dispatcher) {
        val vm = screen()

        moves.previewAnswer =
            RepositoryResult.Content(ItemMoveOutcome.Refused(ItemMoveRefusal.READ_ONLY))
        pick(vm, "first")
        assertEquals(ItemMoveRefusal.READ_ONLY, vm.state.value.move.refusal)

        moves.previewAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        pick(vm, "first")
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.move.failure)

        moves.previewAnswer = null
        moves.result = ItemMoveResult.Preparing("t1")
        pick(vm, "first")
        assertTrue(vm.state.value.move.preparing)
        vm.close()
    }

    @Test fun `a viewer of the space of the transcript is not offered the choice`() = runTest(dispatcher) {
        val vm = screen(Tenant.Space("s1"), role = SpaceRole.VIEWER)

        vm.onAction(TranscriptAction.Project.OpenPicker)
        runCurrent()

        assertFalse(vm.state.value.canSetProject)
        assertNull(vm.state.value.picker)
        vm.close()
    }

    @Test fun `a transcript that is gone from here after the move closes nothing`() = runTest(dispatcher) {
        val transcript = ScriptedTranscript(
            listOf(
                { RepositoryResult.Content(detail()) },
                { RepositoryResult.Failure(FailureKind.NOT_FOUND) },
            ),
        )
        val vm = screen(transcript = transcript)
        val effects = mutableListOf<TranscriptEffect>()
        backgroundScope.launch { vm.effects.collect(effects::add) }

        pick(vm, "first")

        assertEquals(TranscriptPhase.CONTENT, vm.state.value.phase)
        assertEquals(emptyList<TranscriptEffect>(), effects)
        vm.close()
    }

    @Test fun `the root of a shared project is marked once the catalog is read and a subproject never`() =
        runTest(dispatcher) {
            suspend fun TestScope.marked(projectId: String, catalogFails: Boolean): Boolean? {
                catalog.projects = if (catalogFails) {
                    RepositoryResult.Failure(FailureKind.UNAVAILABLE)
                } else {
                    RepositoryResult.Content(listOf(FIRST, BELOW))
                }
                val found = detail()
                val project = found.context.project?.copy(id = projectId)
                val transcript = ScriptedTranscript(
                    listOf({ RepositoryResult.Content(found.copy(context = found.context.copy(project = project))) }),
                )
                val vm = screen(Tenant.Space("s1"), SpaceRole.EDITOR, transcript)
                return vm.state.value.project?.isShared.also { vm.close() }
            }

            assertEquals(true, marked("first", catalogFails = false))
            assertEquals(false, marked("below", catalogFails = false))
            assertEquals(false, marked("first", catalogFails = true))
        }

    @Test fun `the project the transcript already has or one not offered moves nothing`() = runTest(dispatcher) {
        val found = detail()
        val own = TranscriptContextValue("own", "Own", inherited = false)
        val withOwn = found.copy(context = found.context.copy(project = own))
        for ((picked, staysOpen) in listOf("own" to false, "locked" to true)) {
            val vm = screen(transcript = ScriptedTranscript(listOf({ RepositoryResult.Content(withOwn) })))

            pick(vm, picked)

            assertEquals(emptyList<String>(), moves.calls, picked)
            assertEquals(staysOpen, vm.state.value.picker != null, picked)
            vm.close()
        }
    }

    @Test fun `closing the picker takes it away`() = runTest(dispatcher) {
        val vm = screen()
        vm.onAction(TranscriptAction.Project.OpenPicker)
        runCurrent()

        vm.onAction(TranscriptAction.Project.ClosePicker)

        assertNull(vm.state.value.picker)
        vm.close()
    }

    @Test fun `the transcript is read again once it moved`() = runTest(dispatcher) {
        val transcript = ScriptedTranscript(
            listOf({ RepositoryResult.Content(detail()) }, { RepositoryResult.Content(detail()) }),
        )
        val vm = screen(transcript = transcript)

        pick(vm, "own")

        assertEquals(2, transcript.detailCalls.calls)
        vm.close()
    }
}
