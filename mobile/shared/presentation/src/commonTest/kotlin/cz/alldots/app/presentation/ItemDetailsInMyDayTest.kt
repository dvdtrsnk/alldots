package cz.alldots.app.presentation

import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.core.TimelineVisibility
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** The "In my day" switch of the Podrobnosti sheet of a task or event in a space. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemDetailsInMyDayTest : MainDispatcherTest() {
    private val fake = FakeWork()

    private fun open(
        item: WorkItem,
        role: SpaceRole? = SpaceRole.EDITOR,
        me: String? = "u1",
    ): ItemDetailsViewModel {
        fake.onLoad = { _, _ -> RepositoryResult.Content(item) }
        val factory = if (role == null) fake.factory() else fake.factory(accessAs(role), directoryOf(me = me))
        return factory.itemDetailsViewModel(item.kind, item.id)
    }

    @Test fun `the switch shows the day by the rule and the member's own value`() = runTest(dispatcher) {
        val cases = listOf(
            aTask("t1", assignees = listOf("u1")) to true,
            aTask("t1") to true,
            aTask("t1", assignees = listOf("u2")) to false,
            aTask("t1", assignees = listOf("u2")).copy(timelineVisibility = TimelineVisibility.SHOWN) to true,
            aTask("t1", assignees = listOf("u1")).copy(timelineVisibility = TimelineVisibility.HIDDEN) to false,
            aTask("t1").copy(kind = ItemKind.EVENT) to true,
            aTask("t1").copy(kind = ItemKind.EVENT, timelineVisibility = TimelineVisibility.HIDDEN) to false,
        )
        for ((item, shown) in cases) {
            val vm = open(item)
            runCurrent()

            assertEquals(shown, vm.state.value.inMyDay, "${item.kind} ${item.assignees} ${item.timelineVisibility}")
            vm.close()
        }
    }

    @Test fun `a personal item offers no switch`() = runTest(dispatcher) {
        val vm = open(aTask("t1", assignees = listOf("u1")), role = null)
        runCurrent()

        assertNull(vm.state.value.inMyDay)
        vm.close()
    }

    @Test fun `on writes shown and off writes hidden and the sheet shows it at once`() = runTest(dispatcher) {
        val vm = open(aTask("t1", assignees = listOf("u2")))
        runCurrent()

        vm.onAction(ItemDetailsAction.SetInMyDay(true))
        assertEquals(true, vm.state.value.inMyDay)
        runCurrent()
        vm.onAction(ItemDetailsAction.SetInMyDay(false))
        assertEquals(false, vm.state.value.inMyDay)
        runCurrent()

        assertEquals(listOf(ItemChange.InMyDay(true), ItemChange.InMyDay(false)), fake.updates.map { it.second })
        vm.close()
    }

    @Test fun `a viewer can set it and the value that already holds is not written again`() = runTest(dispatcher) {
        val viewer = open(aTask("t1", assignees = listOf("u2")), role = SpaceRole.VIEWER)
        runCurrent()

        viewer.onAction(ItemDetailsAction.SetInMyDay(true))
        runCurrent()
        assertEquals(listOf<ItemChange>(ItemChange.InMyDay(true)), fake.updates.map { it.second })
        viewer.close()

        fake.updates.clear()
        val same = open(aTask("t1", assignees = listOf("u1")))
        runCurrent()
        same.onAction(ItemDetailsAction.SetInMyDay(true))
        runCurrent()
        assertEquals(emptyList(), fake.updates)
        same.close()
    }

    @Test fun `only an occurrence that is not stored has a viewer's own values cover its series`() =
        runTest(dispatcher) {
            val stored = aTask("t1", seriesId = "s1")
            val cases = listOf(
                Triple(SpaceRole.VIEWER, stored.copy(id = "s1@2026-10-16"), true),
                Triple(SpaceRole.VIEWER, stored.copy(id = "s1@2026-10-16", kind = ItemKind.EVENT), true),
                Triple(SpaceRole.VIEWER, stored, false),
                Triple(SpaceRole.VIEWER, aTask("t1"), false),
                Triple(SpaceRole.EDITOR, stored.copy(id = "s1@2026-10-16"), false),
                Triple(SpaceRole.OWNER, stored.copy(id = "s1@2026-10-16"), false),
                Triple(null, stored.copy(id = "s1@2026-10-16"), false),
            )
            for ((role, item, marked) in cases) {
                val vm = open(item, role)
                runCurrent()

                assertEquals(marked, vm.state.value.ownValuesOfSeries, "$role ${item.kind} ${item.id}")
                vm.close()
            }
        }
}
