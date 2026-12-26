package cz.alldots.app.presentation

import cz.alldots.app.core.EventShareRefusal
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.EventShareOutcome
import cz.alldots.app.domain.EventSharing
import cz.alldots.app.domain.EventSharingRepository
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SeriesPlace
import cz.alldots.app.domain.SharedEvent
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpaceProject
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.CompletableDeferred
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

private val ENTRY = ProjectRef("p-space", "Dům", "#34C759")

private data class ShareRequest(
    val eventId: String,
    val spaceId: String,
    val projectId: String?,
    val privateDetails: Boolean,
)

/** Records the requests of [EventSharingRepository] and answers [answer]. */
private class FakeEventSharing : EventSharingRepository {
    var answer: RepositoryResult<EventShareOutcome> =
        RepositoryResult.Content(EventShareOutcome.Shared(SharedEvent("s1", "space-e1")))
    val requests = mutableListOf<ShareRequest>()

    /** Holds the answer back until it completes. */
    var gate: CompletableDeferred<Unit>? = null

    /** Told the event of each request as it arrives. */
    var onShare: (String) -> Unit = {}

    override suspend fun share(
        eventId: String,
        spaceId: String,
        projectId: String?,
        privateDetails: Boolean,
    ): RepositoryResult<EventShareOutcome> {
        requests += ShareRequest(eventId, spaceId, projectId, privateDetails)
        onShare(eventId)
        gate?.await()
        return answer
    }
}

/** The offer and the request of the Podrobnosti sheet of a personal event that can move into a space. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemDetailsShareTest : MainDispatcherTest() {
    private val fake = FakeWork()
    private val spaces = FakeSpaces()
    private val events = FakeEventSharing()
    private var projectsRead = emptyList<String>()
    private var projectsAnswer: RepositoryResult<List<ProjectRef>> = RepositoryResult.Content(listOf(ENTRY))

    private val onAccountCalendar = aTask("e1").copy(kind = ItemKind.EVENT, onWritableAccountCalendar = true)

    private val sharing = EventSharing(spaces, events) { spaceId ->
        object : CatalogRepository {
            override suspend fun projects(): RepositoryResult<List<ProjectRef>> {
                projectsRead += spaceId
                return projectsAnswer
            }

            override suspend fun projectTree(): RepositoryResult<ProjectTree> =
                RepositoryResult.Failure(FailureKind.UNAVAILABLE)

            override suspend fun people() = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        }
    }

    private fun TestScope.open(item: WorkItem = onAccountCalendar, inSpace: Boolean = false): ItemDetailsViewModel {
        fake.onLoad = { _, _ -> RepositoryResult.Content(item) }
        val factory = if (inSpace) {
            fake.factory(accessAs(SpaceRole.EDITOR), directoryOf(), sharing = sharing)
        } else {
            fake.factory(sharing = sharing)
        }
        return factory.itemDetailsViewModel(item.kind, item.id).also { runCurrent() }
    }

    @Test fun `a writable account calendar offers the spaces the person can write to`() = runTest(dispatcher) {
        spaces.spaces = listOf(FAMILY, TEAM, Space("s3", SpaceRole.EDITOR, "UTC", "Klub", "cs"))
        val vm = open()

        assertTrue(vm.state.value.canShare)
        assertEquals(listOf(ShareSpace("s3", "Klub"), ShareSpace("s1", "Rodina")), vm.state.value.shareSpaces)
        vm.close()
    }

    @Test fun `a space that holds a project is not offered`() = runTest(dispatcher) {
        spaces.spaces = listOf(FAMILY.copy(project = SpaceProject("p1", "Chata")))
        val vm = open()

        assertTrue(vm.state.value.shareSpaces.isEmpty())
        vm.close()
    }

    @Test fun `a person who only reads every space has none to move the event into`() = runTest(dispatcher) {
        spaces.spaces = listOf(TEAM)
        val vm = open()

        assertTrue(vm.state.value.shareSpaces.isEmpty())
        vm.close()
    }

    @Test fun `an event that is not on a writable account calendar is not offered`() = runTest(dispatcher) {
        val cases = listOf(
            "a read-only or local calendar" to onAccountCalendar.copy(onWritableAccountCalendar = false),
            "a task" to aTask("t1").copy(onWritableAccountCalendar = true),
        )
        for ((name, item) in cases) {
            val vm = open(item)

            assertFalse(vm.state.value.canShare, name)
            assertTrue(vm.state.value.shareSpaces.isEmpty(), name)
            vm.close()
        }
    }

    @Test fun `an event of a space is not offered`() = runTest(dispatcher) {
        val vm = open(inSpace = true)

        assertFalse(vm.state.value.canShare)
        assertTrue(vm.state.value.shareSpaces.isEmpty())
        vm.close()
    }

    @Test fun `the projects of the picked space are read`() = runTest(dispatcher) {
        val vm = open()

        vm.onAction(ItemDetailsAction.LoadShareProjects("s1"))
        assertEquals(ChoicesPhase.LOADING, vm.state.value.shareProjectsPhase)
        runCurrent()

        assertEquals(listOf("s1"), projectsRead)
        assertEquals("s1", vm.state.value.shareProjectsSpaceId)
        assertEquals(listOf(ENTRY), vm.state.value.shareProjects)
        assertEquals(ChoicesPhase.READY, vm.state.value.shareProjectsPhase)
        vm.close()
    }

    @Test fun `projects that cannot be read are reported and read again when asked`() = runTest(dispatcher) {
        val vm = open()
        val before = vm.state.value
        projectsAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)

        vm.onAction(ItemDetailsAction.LoadShareProjects("s1"))
        runCurrent()

        assertEquals(
            before.copy(shareProjectsSpaceId = "s1", shareProjectsPhase = ChoicesPhase.ERROR),
            vm.state.value,
        )

        projectsAnswer = RepositoryResult.Content(listOf(ENTRY))
        vm.onAction(ItemDetailsAction.LoadShareProjects("s1"))
        runCurrent()

        assertEquals(listOf(ENTRY), vm.state.value.shareProjects)
        assertEquals(ChoicesPhase.READY, vm.state.value.shareProjectsPhase)
        vm.close()
    }

    @Test fun `spaces that cannot be read leave the sheet as it was and are read again on a retry`() =
        runTest(dispatcher) {
            spaces.spacesStep = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
            val vm = open()

            assertTrue(vm.state.value.shareSpaces.isEmpty())
            assertNull(vm.state.value.notice)

            spaces.spacesStep = null
            vm.onAction(ItemDetailsAction.Retry)
            runCurrent()

            assertEquals(listOf(ShareSpace("s1", "Rodina")), vm.state.value.shareSpaces)
            vm.close()
        }

    @Test fun `sharing sends the space the project and the private choice and says where the event is now`() =
        runTest(dispatcher) {
            val vm = open()
            val received = mutableListOf<ItemDetailsEffect>()
            backgroundScope.launch { vm.effects.collect { received += it } }
            val announced = mutableListOf<Unit>()
            backgroundScope.launch { fake.changes.events.collect { announced += it } }
            runCurrent()

            vm.onAction(ItemDetailsAction.ShareToSpace("s1", "p-space", privateDetails = true))
            assertTrue(vm.state.value.sharing)
            runCurrent()

            assertEquals(listOf(ShareRequest("e1", "s1", "p-space", true)), events.requests)
            assertEquals(listOf<ItemDetailsEffect>(ItemDetailsEffect.SharedToSpace("s1", "space-e1")), received)
            assertEquals(1, announced.size)
            assertFalse(vm.state.value.sharing)
            vm.close()
        }

    @Test fun `a refusal says why and leaves the event as it was`() = runTest(dispatcher) {
        for (refusal in EventShareRefusal.entries) {
            events.answer = RepositoryResult.Content(EventShareOutcome.Refused(refusal))
            val vm = open()
            val received = mutableListOf<ItemDetailsEffect>()
            backgroundScope.launch { vm.effects.collect { received += it } }
            val before = vm.state.value

            vm.onAction(ItemDetailsAction.ShareToSpace("s1", null, privateDetails = false))
            runCurrent()

            assertEquals(refusal, vm.state.value.shareRefusal, "$refusal")
            assertEquals(before.copy(shareRefusal = refusal), vm.state.value, "$refusal")
            assertTrue(received.isEmpty(), "$refusal")

            vm.onAction(ItemDetailsAction.DismissShareRefusal)
            assertNull(vm.state.value.shareRefusal, "$refusal")
            vm.close()
        }
    }

    @Test fun `a failed request shows a notice and leaves the event as it was`() = runTest(dispatcher) {
        events.answer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val vm = open()
        val before = vm.state.value

        vm.onAction(ItemDetailsAction.ShareToSpace("s1", null, privateDetails = false))
        runCurrent()

        assertEquals(before.copy(notice = Failed(FailureKind.UNAVAILABLE)), vm.state.value)
        vm.close()
    }

    @Test fun `the event the share removes does not close the sheet as a deleted one`() = runTest(dispatcher) {
        val answer = CompletableDeferred<Unit>()
        events.gate = answer
        val vm = open()
        val received = mutableListOf<ItemDetailsEffect>()
        backgroundScope.launch { vm.effects.collect { received += it } }

        vm.onAction(ItemDetailsAction.ShareToSpace("s1", null, privateDetails = false))
        runCurrent()
        fake.onLoad = { _, _ -> RepositoryResult.Failure(FailureKind.NOT_FOUND) }
        fake.serverChanges.emit(Unit)
        runCurrent()
        assertTrue(received.isEmpty())

        answer.complete(Unit)
        runCurrent()
        fake.serverChanges.emit(Unit)
        runCurrent()

        assertEquals(listOf<ItemDetailsEffect>(ItemDetailsEffect.SharedToSpace("s1", "space-e1")), received)
        vm.close()
    }

    private val unsuccessful = listOf<RepositoryResult<EventShareOutcome>>(
        RepositoryResult.Content(EventShareOutcome.Refused(EventShareRefusal.NOT_FOUND)),
        RepositoryResult.Failure(FailureKind.UNAVAILABLE),
    )

    @Test fun `an event that is gone after a refused or failed share closes the sheet`() = runTest(dispatcher) {
        for (answer in unsuccessful) {
            events.answer = answer
            val vm = open()
            val received = mutableListOf<ItemDetailsEffect>()
            backgroundScope.launch { vm.effects.collect { received += it } }
            vm.onAction(ItemDetailsAction.ShareToSpace("s1", null, privateDetails = false))
            runCurrent()

            fake.onLoad = { _, _ -> RepositoryResult.Failure(FailureKind.NOT_FOUND) }
            fake.serverChanges.emit(Unit)
            runCurrent()

            assertEquals(listOf<ItemDetailsEffect>(ItemDetailsEffect.Deleted), received, "$answer")
            vm.close()
        }
    }

    @Test fun `an event found gone while a share that does not succeed runs closes the sheet afterwards`() =
        runTest(dispatcher) {
            for (answer in unsuccessful) {
                val gate = CompletableDeferred<Unit>()
                events.answer = answer
                events.gate = gate
                val vm = open()
                val received = mutableListOf<ItemDetailsEffect>()
                backgroundScope.launch { vm.effects.collect { received += it } }
                vm.onAction(ItemDetailsAction.ShareToSpace("s1", null, privateDetails = false))
                runCurrent()
                fake.onLoad = { _, _ -> RepositoryResult.Failure(FailureKind.NOT_FOUND) }
                fake.serverChanges.emit(Unit)
                runCurrent()
                assertTrue(received.isEmpty(), "$answer")

                gate.complete(Unit)
                runCurrent()

                assertEquals(listOf<ItemDetailsEffect>(ItemDetailsEffect.Deleted), received, "$answer")
                vm.close()
            }
        }

    @Test fun `a second request while one is on its way is dropped`() = runTest(dispatcher) {
        val vm = open()

        vm.onAction(ItemDetailsAction.ShareToSpace("s1", null, privateDetails = false))
        vm.onAction(ItemDetailsAction.ShareToSpace("s2", null, privateDetails = false))
        runCurrent()

        assertEquals(1, events.requests.size)
        vm.close()
    }

    /** The names of the writes and shares in the order they reached the repositories. */
    private fun recordOrder(): MutableList<String> {
        val order = mutableListOf<String>()
        events.onShare = { order += "share $it" }
        fake.onUpdate = { item, _ ->
            order += "edit"
            RepositoryResult.Content(item)
        }
        return order
    }

    private val occurrence = onAccountCalendar.copy(id = "e1@2026-12-24", series = SeriesPlace("e1", "2026-12-24"))

    @Test fun `a change asked for while a share runs is not made and says so`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        events.gate = gate
        val vm = open()
        vm.onAction(ItemDetailsAction.ShareToSpace("s1", null, privateDetails = false))
        runCurrent()
        val sharing = vm.state.value

        vm.onAction(ItemDetailsAction.SetDescription("Agenda"))
        runCurrent()
        assertEquals(sharing.copy(notice = Failed(FailureKind.REJECTED)), vm.state.value)

        gate.complete(Unit)
        runCurrent()
        assertTrue(fake.updates.isEmpty())
        vm.close()
    }

    @Test fun `a share asked for while an edit runs goes out after it with the id the edit left`() =
        runTest(dispatcher) {
            val order = recordOrder()
            val gate = CompletableDeferred<Unit>()
            fake.onUpdate = { item, _ ->
                gate.await()
                order += "edit"
                RepositoryResult.Content(item.copy(id = "stored", version = "v2"))
            }
            val vm = open(occurrence)
            vm.onAction(ItemDetailsAction.SetDescription("Agenda"))
            runCurrent()

            vm.onAction(ItemDetailsAction.ShareToSpace("s1", null, privateDetails = false))
            assertTrue(vm.state.value.sharing)
            runCurrent()
            assertTrue(vm.state.value.sharing)
            assertTrue(events.requests.isEmpty())

            gate.complete(Unit)
            runCurrent()
            assertEquals(listOf("edit", "share stored"), order)
            assertFalse(vm.state.value.sharing)
            vm.close()
        }

    @Test fun `a share asked for while a split of the series runs names the event the split left`() =
        runTest(dispatcher) {
            val order = recordOrder()
            val gate = CompletableDeferred<Unit>()
            fake.onUpdateFollowing = { item, _ ->
                gate.await()
                order += "split"
                RepositoryResult.Content(item.copy(id = "e2@2026-12-24", series = SeriesPlace("e2", "2026-12-24")))
            }
            val vm = open(occurrence)
            vm.onAction(ItemDetailsAction.SetTitle("Moved"))
            vm.onAction(ItemDetailsAction.ApplyScope(CalendarChangeScope.FUTURE_EVENTS))
            runCurrent()

            vm.onAction(ItemDetailsAction.ShareToSpace("s1", null, privateDetails = false))
            runCurrent()
            assertTrue(events.requests.isEmpty())

            gate.complete(Unit)
            runCurrent()
            assertEquals(listOf("split", "share e2@2026-12-24"), order)
            vm.close()
        }

    @Test fun `a share asked for while an edit runs that fails is not sent and the notice of the edit stays`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            fake.onUpdate = { _, _ ->
                gate.await()
                RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            }
            val vm = open()
            vm.onAction(ItemDetailsAction.SetDescription("Agenda"))
            runCurrent()
            vm.onAction(ItemDetailsAction.ShareToSpace("s1", null, privateDetails = false))
            runCurrent()

            gate.complete(Unit)
            runCurrent()
            assertTrue(events.requests.isEmpty())
            assertEquals(FailureKind.UNAVAILABLE, vm.state.value.notice?.kind)
            assertFalse(vm.state.value.sharing)

            // The failed edit is answered: a share asked for now has no edit before it.
            vm.onAction(ItemDetailsAction.ShareToSpace("s1", null, privateDetails = false))
            runCurrent()
            assertEquals(1, events.requests.size)
            vm.close()
        }
}
