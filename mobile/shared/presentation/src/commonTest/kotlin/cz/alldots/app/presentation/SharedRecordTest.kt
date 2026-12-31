package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.LockRefusal
import cz.alldots.app.core.SharedRecord
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val project = target("p-shared", "projects", "Chata")

@OptIn(ExperimentalCoroutinesApi::class)
class SharedRecordTest : MainDispatcherTest() {
    private class Case(val role: SpaceRole, val mine: Boolean) {
        val canRemove = mine || role != SpaceRole.VIEWER
        // A viewer changes nothing in the space; their own record they take out on its original.
        val writes = role != SpaceRole.VIEWER
        override fun toString() = "$role mine=$mine"
    }

    private val cases = listOf(SpaceRole.EDITOR, SpaceRole.VIEWER)
        .flatMap { role -> listOf(Case(role, mine = true), Case(role, mine = false)) }

    private fun copy(case: Case) = item(
        "h-copy",
        HEALTH_DB,
        "Allergy",
        values = mapOf("projects" to targets(project), "note" to FieldValue.Text("Pollen")),
        record = SharedRecord("u1", "Karel", case.mine, case.canRemove),
    )

    private suspend fun fixture(case: Case) = BringFixture(case.role).apply {
        serve(copy(case), item("p-shared", PROJECTS, "Chata"))
        reads.queryAnswer = { _, _ -> page(copy(case)) }
        copies.original = "h-own".takeIf { case.mine }
        access.refresh()
    }

    private fun TestScope.screen(fixture: BringFixture, id: String, key: String) =
        fixture.factory().itemViewModel(id, key).also { runCurrent() }

    @Test fun `nothing of a copy can be changed by anybody`() = runTest(dispatcher) {
        cases.forEach { case ->
            val fixture = fixture(case)
            val vm = screen(fixture, "h-copy", "healthRecords")
            assertTrue(vm.state.value.readOnly, "$case")
            assertEquals(case.mine, vm.state.value.sharedRecord?.mine, "$case")

            listOf(
                ItemAction.Edit.Rename("Other"),
                ItemAction.Edit.SetText("note", "Other"),
                ItemAction.Edit.AddTarget("projects", "p-other"),
                ItemAction.Picker.Open("projects"),
                ItemAction.Page.Save("Other", "e0", ""),
                ItemAction.Deletion.Request,
                ItemAction.Deletion.Confirm,
            ).forEach(vm::onAction)
            runCurrent()

            assertEquals(emptyList(), fixture.reads.updates, "$case")
            assertEquals(emptyList(), fixture.reads.pageReplacements, "$case")
            assertEquals(emptyList(), fixture.reads.calls.filterNot { it.startsWith("item:") }, "$case")
            assertNull(vm.state.value.picker, "$case")
            assertNull(vm.state.value.deletion, "$case")
            vm.close()
        }
    }

    @Test fun `an editor links a task and a viewer does not`() = runTest(dispatcher) {
        cases.forEach { case ->
            val fixture = fixture(case)
            val vm = screen(fixture, "h-copy", "healthRecords")

            vm.onAction(ItemAction.Edit.AddTarget("tasks", "t1"))
            runCurrent()

            assertEquals(case.writes, fixture.reads.calls.any { it.endsWith(":tasks:t1") }, "$case")
            vm.close()
        }
    }

    @Test fun `taking a copy out asks first and only those who may can`() = runTest(dispatcher) {
        cases.forEach { case ->
            val fixture = fixture(case)
            val vm = screen(fixture, "h-copy", "healthRecords")

            vm.onAction(ItemAction.Edit.RemoveTarget("projects", "p-shared"))
            runCurrent()

            val asked = RecordTakeOut("Chata", others = !case.mine).takeIf { case.writes }
            assertEquals(asked, vm.state.value.question, "$case")
            assertEquals(emptyList(), fixture.copies.calls, "$case")
            vm.onAction(ItemAction.ConfirmTakeOut)
            runCurrent()
            val taken = listOf("takeOut:s1:h-copy:projects:p-shared:h-copy").takeIf { case.writes }.orEmpty()
            assertEquals(taken, fixture.copies.calls, "$case")
            assertTrue(fixture.reads.calls.none { it.startsWith("unlink") }, "$case")
            vm.close()
        }
    }

    @Test fun `a record removed on the page of the project asks the same`() = runTest(dispatcher) {
        cases.filter { it.writes }.forEach { case ->
            val fixture = fixture(case)
            fixture.serve(
                copy(case),
                item("p-shared", PROJECTS, "Chata", values = mapOf("healthRecords" to targets(recordTarget()))),
            )
            val vm = screen(fixture, "p-shared", "projects")

            vm.onAction(ItemAction.Edit.RemoveTarget("healthRecords", "h-copy"))
            runCurrent()
            assertEquals(RecordTakeOut("Chata", others = !case.mine), vm.state.value.question, "$case")
            vm.onAction(ItemAction.DismissTakeOut)
            runCurrent()

            assertNull(vm.state.value.question, "$case")
            assertEquals(emptyList(), fixture.copies.calls, "$case")
            vm.close()
        }
    }

    private fun recordTarget() = target("h-copy", "healthRecords", "Allergy")

    @Test fun `removing a shared project from the original asks only when the project shows it`() =
        runTest(dispatcher) {
            listOf(true, false).forEach { shown ->
                val fixture = BringFixture().apply {
                    serve(
                        item(
                            "h-own", HEALTH_DB, "Allergy", Tenant.Personal,
                            values = mapOf("projects" to targets(project)),
                        ),
                    )
                    copies.shownIn = if (shown) setOf("s1") else emptySet()
                }
                val vm = fixture.factory(Tenant.Personal).itemViewModel("h-own", "healthRecords")
                runCurrent()

                vm.onAction(ItemAction.Edit.RemoveTarget("projects", "p-shared"))
                runCurrent()

                assertEquals(shown, vm.state.value.question != null, "$shown")
                assertEquals(!shown, fixture.reads.calls.any { it.startsWith("unlinkEdge:h-own") }, "$shown")
                if (shown) assertEquals(false, vm.state.value.question?.others)
                vm.close()
            }
        }

    @Test fun `a shared project is not removed from the original while it cannot be told whether it shows it`() =
        runTest(dispatcher) {
            val fixture = BringFixture().apply {
                serve(
                    item(
                        "h-own", HEALTH_DB, "Allergy", Tenant.Personal,
                        values = mapOf("projects" to targets(project)),
                    ),
                )
                copies.shownIn = null
            }
            val vm = fixture.factory(Tenant.Personal).itemViewModel("h-own", "healthRecords")
            runCurrent()

            vm.onAction(ItemAction.Edit.RemoveTarget("projects", "p-shared"))
            runCurrent()

            assertNull(vm.state.value.question)
            assertEquals(FailureKind.UNAVAILABLE, vm.state.value.writeFailure?.kind)
            assertEquals(false, fixture.reads.calls.any { it.startsWith("unlinkEdge:h-own") })
            vm.close()
        }

    @Test fun `the original opens for the person it belongs to and the copy for everybody else`() =
        runTest(dispatcher) {
            cases.forEach { case ->
                val fixture = fixture(case)
                val vm = fixture.factory()
                    .collectionViewModel(CollectionTarget.OfItem("healthRecords", "projects", "p-shared"))
                val effects = mutableListOf<CollectionEffect>()
                backgroundScope.launch { vm.effects.collect { effects += it } }
                runCurrent()
                assertNotNull(vm.state.value.header, "$case")

                vm.onAction(CollectionAction.OpenItem("h-copy"))
                runCurrent()

                val opened = if (case.mine) {
                    CollectionEffect.OpenItem("h-own", "healthRecords")
                } else {
                    CollectionEffect.OpenItem("h-copy", "healthRecords", "s1")
                }
                assertEquals(listOf<CollectionEffect>(opened), effects, "$case")
                vm.close()
            }
        }

    private fun recordsOfProject(): BringFixture {
        val other = Case(SpaceRole.EDITOR, mine = false)
        return BringFixture().apply {
            val targets = targets(recordTarget(), target("h-two", "healthRecords", "Cold"))
            serve(
                copy(other),
                copy(other).copy(id = "h-two"),
                item("p-shared", PROJECTS, "Chata", values = mapOf("healthRecords" to targets)),
            )
        }
    }

    private fun TestScope.takeOut(vm: ItemViewModel, id: String) {
        vm.onAction(ItemAction.Edit.RemoveTarget("healthRecords", id))
        runCurrent()
    }

    private fun taken(id: String) = "takeOut:s1:p-shared:healthRecords:$id:$id"

    @Test fun `removing another record does not cancel a confirmed take out`() = runTest(dispatcher) {
        val fixture = recordsOfProject()
        val gate = CompletableDeferred<Unit>()
        fixture.copies.beforeAnswer = { gate.await() }
        val vm = screen(fixture, "p-shared", "projects")
        takeOut(vm, "h-copy")
        vm.onAction(ItemAction.ConfirmTakeOut)
        runCurrent()

        takeOut(vm, "h-two")
        gate.complete(Unit)
        runCurrent()

        assertEquals(listOf(taken("h-copy")), fixture.copies.answered)
        vm.close()
    }

    @Test fun `closing the page during take out lets it finish without updating state`() = runTest(dispatcher) {
        for (startBeforeClose in listOf(false, true)) {
            val fixture = recordsOfProject()
            val gate = CompletableDeferred<Unit>()
            fixture.copies.beforeAnswer = { gate.await() }
            val vm = screen(fixture, "p-shared", "projects")
            takeOut(vm, "h-copy")
            vm.onAction(ItemAction.ConfirmTakeOut)
            if (startBeforeClose) runCurrent()
            vm.close()
            val closed = vm.state.value
            gate.complete(Unit)
            runCurrent()
            assertEquals(listOf(taken("h-copy")), fixture.copies.answered)
            assertEquals(closed, vm.state.value)
        }
    }

    @Test fun `two records removed one after the other are both asked about`() = runTest(dispatcher) {
        val fixture = recordsOfProject()
        val vm = screen(fixture, "p-shared", "projects")
        val gate = CompletableDeferred<Unit>()
        val read = fixture.reads.itemAnswer
        fixture.reads.itemAnswer = { id ->
            if (id != "p-shared") gate.await()
            read(id)
        }
        takeOut(vm, "h-copy")
        takeOut(vm, "h-two")
        gate.complete(Unit)
        runCurrent()

        repeat(2) {
            vm.onAction(ItemAction.ConfirmTakeOut)
            runCurrent()
        }

        assertEquals(listOf(taken("h-copy"), taken("h-two")), fixture.copies.calls)
        assertNull(vm.state.value.question)
        vm.close()
    }

    @Test fun `a refused take out is told and the record stays`() = runTest(dispatcher) {
        val fixture = recordsOfProject()
        fixture.copies.takeOutAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val vm = screen(fixture, "p-shared", "projects")
        takeOut(vm, "h-copy")

        vm.onAction(ItemAction.ConfirmTakeOut)
        runCurrent()

        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.writeFailure?.kind)
        assertNull(vm.state.value.question)
        assertEquals(listOf(taken("h-copy")), fixture.copies.calls)
        assertTrue(fixture.reads.calls.none { it.startsWith("unlink") }, fixture.reads.calls.toString())
        vm.close()
    }

    @Test fun `a write refused for a record copy is told and the screens read again`() = runTest(dispatcher) {
        val fixture = fixture(Case(SpaceRole.EDITOR, mine = false))
        val vm = screen(fixture, "h-copy", "healthRecords")
        val list = fixture.factory()
            .collectionViewModel(CollectionTarget.OfItem("healthRecords", "projects", "p-shared"))
        runCurrent()
        fixture.reads.calls.clear()
        var queries = 0
        val answer = fixture.reads.queryAnswer
        fixture.reads.queryAnswer = { database, query ->
            queries += 1
            answer(database, query)
        }

        fixture.access.recordRefused()
        runCurrent()

        assertEquals(LockRefusal.RECORD_LOCKED, vm.state.value.refusal)
        assertEquals(LockRefusal.RECORD_LOCKED, list.state.value.refusal)
        assertTrue(fixture.reads.calls.any { it.startsWith("item:h-copy") }, fixture.reads.calls.toString())
        assertTrue(queries > 0)
        vm.close()
        list.close()
    }

    @Test fun `a record copy chosen in a table is not deleted`() = runTest(dispatcher) {
        val fixture = fixture(Case(SpaceRole.EDITOR, mine = false))
        val list = fixture.factory()
            .collectionViewModel(CollectionTarget.OfItem("healthRecords", "projects", "p-shared"))
        runCurrent()
        list.onAction(CollectionAction.Table.Show)
        runCurrent()
        fixture.reads.calls.clear()

        list.onAction(CollectionAction.Table.Delete(listOf("h-copy")))
        runCurrent()

        assertEquals(LockRefusal.RECORD_LOCKED, list.state.value.refusal)
        assertEquals(emptyList(), fixture.reads.calls.filter { it.startsWith("delete") || it.startsWith("trash") })
        list.close()
    }

    @Test fun `an edit made while a record is read before its removal waits for it`() = runTest(dispatcher) {
        val fixture = recordsOfProject()
        val gate = CompletableDeferred<Unit>()
        val vm = screen(fixture, "p-shared", "projects")
        val answer = fixture.reads.itemAnswer
        fixture.reads.itemAnswer = { id ->
            if (id == "h-copy") gate.await()
            answer(id)
        }
        takeOut(vm, "h-copy")
        takeOut(vm, "h-two")

        assertEquals(false, fixture.reads.calls.any { it.startsWith("item:h-two") })
        assertEquals(true, vm.state.value.saving)
        gate.complete(Unit)
        runCurrent()

        assertEquals(true, fixture.reads.calls.any { it.startsWith("item:h-two") })
        assertEquals(false, vm.state.value.saving)
        assertNotNull(vm.state.value.question)
        vm.close()
    }
}
