package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Closing a project from the table of a collection, and with it the projects below. */
@OptIn(ExperimentalCoroutinesApi::class)
class CollectionCloseOffersTest : ProjectSectionsTestBase() {
    private val done = mapOf<String, FieldValue?>("status" to FieldValue.Choices(listOf("done")))

    /** The collection, whose writes the projects read afterwards show. */
    private fun TestScope.openWritable(): CollectionViewModel {
        val vm = open()
        fake.updateAnswer = { RepositoryResult.Content(write()) }
        return vm
    }

    private fun write(): CollectionItem {
        val (id, _, change) = fake.updates.last()
        val item = all.first { it.id == id }
        val written = item.copy(
            values = item.values + change.mapNotNull { (key, value) -> value?.let { key to it } },
            version = "${item.version}+",
        )
        all = all.map { if (it.id == id) written else it }
        matching = matching.map { if (it.id == id) written else it }
        return written
    }

    private fun CollectionViewModel.setStatus(status: String, vararg ids: String) =
        onAction(CollectionAction.Table.SetChoices(ids.toList(), "status", listOf(status)))

    @Test fun `a closed project offers to close the active ones below it with its status`() = runTest(dispatcher) {
        for (status in listOf("done", "archived")) {
            all = everyone
            matching = everyone
            val vm = openWritable()
            vm.setStatus(status, "p1")
            assertNull(vm.state.value.closeOffer, "Not before the server has the status")
            runCurrent()
            assertEquals(CloseOffer(status, 1), vm.state.value.closeOffer)

            fake.updates.clear()
            vm.onAction(CollectionAction.Table.Subprojects.Close)
            assertNull(vm.state.value.closeOffer)
            assertTrue(vm.state.value.saving)
            runCurrent()
            val change = mapOf<String, FieldValue?>("status" to FieldValue.Choices(listOf(status)))
            assertEquals(listOf(Triple("p2", "v-p2", change)), fake.updates)
            assertNull(vm.state.value.closeOffer)
            assertFalse(vm.state.value.saving)
            assertTrue(vm.rowOf(SECTION_A, "p1").closed, "The collection is read again")
            vm.close()
        }
    }

    @Test fun `a member who can only read any more closes nothing below`() = runTest(dispatcher) {
        serve()
        val access = accessAs(SpaceRole.EDITOR)
        val vm = CollectionViewModelFactory(fake, fake, access = access)
            .collectionViewModel(CollectionTarget.Whole("projects", null))
        runCurrent()
        fake.updateAnswer = { RepositoryResult.Content(write()) }
        vm.setStatus("done", "p1")
        runCurrent()
        assertEquals(CloseOffer("done", 1), vm.state.value.closeOffer)

        fake.updates.clear()
        access.writeRefused()
        runCurrent()
        vm.onAction(CollectionAction.Table.Subprojects.Close)
        runCurrent()

        assertTrue(fake.updates.isEmpty())
        vm.close()
    }

    @Test fun `the offer counts projects the collection does not hold`() = runTest(dispatcher) {
        serve()
        val vm = factory.collectionViewModel(CollectionTarget.OfItem("projects", "people", "person", false))
        runCurrent()
        assertNull(vm.state.value.tree)
        fake.updateAnswer = { RepositoryResult.Content(write()) }
        matching = listOf(parentProject)
        vm.onAction(CollectionAction.Refresh)
        runCurrent()

        vm.setStatus("done", "p1")
        runCurrent()

        assertEquals(CloseOffer("done", 1), vm.state.value.closeOffer)
        vm.close()
    }

    @Test fun `nothing is offered when several are closed or a project opens or has nothing active below`() =
        runTest(dispatcher) {
            val changes = listOf(
                CollectionAction.Table.SetChoices(listOf("p1", "p4"), "status", listOf("done")),
                CollectionAction.Table.SetChoices(listOf("p3"), "status", listOf("inProgress")),
                CollectionAction.Table.SetChoices(listOf("p2"), "status", listOf("done")),
                CollectionAction.Table.SetText(listOf("p1"), "name", "Renamed"),
            )
            for (change in changes) {
                all = everyone
                val vm = openWritable()
                fake.updates.clear()
                vm.onAction(change)
                runCurrent()
                assertTrue(fake.updates.isNotEmpty())
                assertNull(vm.state.value.closeOffer, "$change")
                vm.close()
            }
        }

    @Test fun `a refused status and one whose projects cannot be read offer nothing`() = runTest(dispatcher) {
        val vm = openWritable()
        fake.updateAnswer = { failure(FailureKind.REJECTED) }
        vm.setStatus("done", "p1")
        runCurrent()
        assertNull(vm.state.value.closeOffer)

        vm.onAction(CollectionAction.DismissWriteFailure)
        fake.updateAnswer = { RepositoryResult.Content(write()) }
        fake.queryAnswer = { _, _ -> failure(FailureKind.UNAVAILABLE) }
        vm.setStatus("done", "p1")
        runCurrent()
        assertNull(vm.state.value.closeOffer)
        assertNull(vm.state.value.writeFailure, "The status itself is saved")
        vm.close()
    }

    @Test fun `an offer that is left or replaced writes nothing`() = runTest(dispatcher) {
        val vm = openWritable()
        vm.setStatus("done", "p1")
        runCurrent()
        fake.updates.clear()
        vm.onAction(CollectionAction.Table.Subprojects.Leave)
        assertNull(vm.state.value.closeOffer)
        vm.onAction(CollectionAction.Table.Subprojects.Close)
        runCurrent()
        assertTrue(fake.updates.isEmpty())

        vm.setStatus("archived", "p1")
        runCurrent()
        assertEquals(CloseOffer("archived", 1), vm.state.value.closeOffer)
        vm.setStatus("inProgress", "p1")
        runCurrent()
        assertNull(vm.state.value.closeOffer)
        vm.close()
    }

    @Test fun `a read that fails ends neither the offer nor a write on its way`() = runTest(dispatcher) {
        val vm = openWritable()
        vm.setStatus("done", "p1")
        runCurrent()
        val sent = CompletableDeferred<Unit>()
        fake.updateAnswer = {
            sent.await()
            RepositoryResult.Content(write())
        }
        vm.onAction(CollectionAction.Table.SetFlag(listOf("p1"), "pinned", true))
        runCurrent()

        fake.queryAnswer = { _, _ -> failure(FailureKind.UNAVAILABLE) }
        vm.onAction(CollectionAction.Refresh)
        runCurrent()
        assertEquals(CollectionPhase.ERROR, vm.state.value.phase)
        assertEquals(CloseOffer("done", 1), vm.state.value.closeOffer)
        assertTrue(vm.state.value.saving)

        sent.complete(Unit)
        runCurrent()
        assertFalse(vm.state.value.saving)
        vm.close()
    }

    @Test fun `a closing that fails says so and is offered again for the projects still active`() =
        runTest(dispatcher) {
            all = everyone + treeProject("p6", "Second child", parentId = "p1", tags = listOf("a"))
            val vm = openWritable()
            vm.setStatus("done", "p1")
            runCurrent()
            assertEquals(CloseOffer("done", 2), vm.state.value.closeOffer)
            fake.updates.clear()
            fake.updateAnswer = {
                if (fake.updates.size > 1) failure(FailureKind.UNAVAILABLE) else RepositoryResult.Content(write())
            }

            vm.onAction(CollectionAction.Table.Subprojects.Close)
            runCurrent()

            assertEquals(Failed(FailureKind.UNAVAILABLE), vm.state.value.writeFailure)
            assertEquals(CloseOffer("done", 1), vm.state.value.closeOffer)
            assertFalse(vm.state.value.saving)

            fake.updates.clear()
            fake.updateAnswer = { RepositoryResult.Content(write()) }
            vm.onAction(CollectionAction.Table.Subprojects.Close)
            runCurrent()
            assertEquals(listOf(done), fake.updates.map { it.third })
            assertNull(vm.state.value.closeOffer)
            vm.close()
        }

    @Test fun `a project closed meanwhile waits for the closing and keeps its own offer`() = runTest(dispatcher) {
        all = everyone + treeProject("p5", "Below the other", parentId = "p4")
        val vm = openWritable()
        vm.setStatus("done", "p1")
        runCurrent()
        val gate = CompletableDeferred<Unit>()
        fake.updateAnswer = {
            val written = write()
            if (written.id == "p2") {
                gate.await()
                failure(FailureKind.UNAVAILABLE)
            } else {
                RepositoryResult.Content(written)
            }
        }
        vm.onAction(CollectionAction.Table.Subprojects.Close)
        runCurrent()
        vm.setStatus("archived", "p4")
        runCurrent()
        assertNull(vm.state.value.closeOffer)

        gate.complete(Unit)
        runCurrent()
        assertEquals(CloseOffer("archived", 1), vm.state.value.closeOffer)
        assertEquals(Failed(FailureKind.UNAVAILABLE), vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `the offer leaves out the projects the person only reads`() = runTest(dispatcher) {
        val read = treeProject("p5", "Read", parentId = "p1").copy(readOnly = true)
        for ((below, offer) in listOf(listOf(childProject, read) to CloseOffer("done", 1), listOf(read) to null)) {
            all = listOf(parentProject) + below
            matching = all
            val vm = openWritable()

            vm.setStatus("done", "p1")
            runCurrent()

            assertEquals(offer, vm.state.value.closeOffer)
            vm.close()
        }
    }
}
