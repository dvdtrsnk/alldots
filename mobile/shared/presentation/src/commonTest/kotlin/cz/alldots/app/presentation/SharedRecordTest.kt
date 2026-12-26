package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SharedRecord
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.Tenant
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
                ItemAction.Page.Save("Other"),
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
}
