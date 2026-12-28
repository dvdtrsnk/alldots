package cz.alldots.app.presentation

import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.core.TaskReminder
import cz.alldots.app.core.TimelineVisibility
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

/** How the Podrobnosti sheet shows and changes the way a task reminds its person: not at all, notified or rung. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemDetailsReminderTest : MainDispatcherTest() {
    private val fake = FakeWork()
    private val invoice = aTask("t1", from = "14:00").copy(schedule = Schedule(WORK_TODAY, "14:00", null))
    private val meeting = invoice.copy(kind = ItemKind.EVENT, id = "e1")

    private fun task(item: WorkItem = invoice) {
        fake.onLoad = { _, _ -> RepositoryResult.Content(item) }
    }

    private fun sheet(kind: ItemKind = ItemKind.TASK, id: String = "t1") = fake.factory().itemDetailsViewModel(kind, id)

    @Test fun `a task shows how it reminds and an event never reminds`() = runTest(dispatcher) {
        task(invoice.copy(reminder = TaskReminder.ALARM))
        val vm = sheet()
        runCurrent()
        assertEquals(TaskReminder.ALARM, vm.state.value.reminder)
        vm.close()

        task(meeting)
        val event = sheet(ItemKind.EVENT, "e1")
        runCurrent()
        assertEquals(TaskReminder.OFF, event.state.value.reminder)
        event.close()
    }

    @Test fun `a new way to remind is written and shown at once`() = runTest(dispatcher) {
        task()
        val vm = sheet()
        runCurrent()

        vm.onAction(ItemDetailsAction.SetReminder(TaskReminder.ALARM))
        assertEquals(TaskReminder.ALARM, vm.state.value.reminder)
        runCurrent()
        vm.onAction(ItemDetailsAction.SetReminder(TaskReminder.NOTIFICATION))
        runCurrent()
        vm.onAction(ItemDetailsAction.SetReminder(TaskReminder.OFF))
        runCurrent()

        assertEquals(
            listOf(
                ItemChange.Reminder(TaskReminder.ALARM),
                ItemChange.Reminder(TaskReminder.NOTIFICATION),
                ItemChange.Reminder(TaskReminder.OFF),
            ),
            fake.updates.map { it.second },
        )
        assertEquals(TaskReminder.OFF, vm.state.value.reminder)
        vm.close()
    }

    @Test fun `the same way to remind or an event or a task without a day writes nothing`() = runTest(dispatcher) {
        val cases = listOf(
            Triple(invoice.copy(reminder = TaskReminder.ALARM), ItemKind.TASK, "t1"),
            Triple(meeting, ItemKind.EVENT, "e1"),
            Triple(invoice.copy(schedule = Schedule(null, null, null)), ItemKind.TASK, "t1"),
        )
        for ((item, kind, id) in cases) {
            task(item)
            val vm = sheet(kind, id)
            runCurrent()

            vm.onAction(ItemDetailsAction.SetReminder(TaskReminder.ALARM))
            runCurrent()

            assertEquals(emptyList(), fake.updates, "$kind ${item.schedule}")
            vm.close()
        }
    }

    @Test fun `a reminder is offered for what is in the person's day and follows the assignees and the switch`() =
        runTest(dispatcher) {
            val cases = listOf(
                emptyList<String>() to true,
                listOf("u1") to true,
                listOf("u1", "u2") to true,
                listOf("u2") to false,
            )
            fake.onUpdate = { item, change ->
                val written = when (change) {
                    is ItemChange.Assignees -> item.copy(assignees = change.userIds)
                    is ItemChange.InMyDay -> item.copy(
                        timelineVisibility =
                        if (change.shown) TimelineVisibility.SHOWN else TimelineVisibility.HIDDEN,
                    )
                    else -> item
                }
                RepositoryResult.Content(written)
            }
            for ((assignees, offered) in cases) {
                fake.onLoad = { _, _ -> RepositoryResult.Content(aTask("t1", assignees = assignees)) }
                val vm = fake.factory(accessAs(SpaceRole.EDITOR), directoryOf(me = "u1"))
                    .itemDetailsViewModel(ItemKind.TASK, "t1")
                runCurrent()

                assertEquals(offered, vm.state.value.offersReminder, "$assignees")
                vm.close()
            }

            fake.onLoad = { _, _ -> RepositoryResult.Content(aTask("t1")) }
            val vm = fake.factory(accessAs(SpaceRole.EDITOR), directoryOf(me = "u1"))
                .itemDetailsViewModel(ItemKind.TASK, "t1")
            runCurrent()
            vm.onAction(ItemDetailsAction.SetAssignees(listOf("u2")))
            runCurrent()
            assertEquals(false, vm.state.value.offersReminder)
            vm.onAction(ItemDetailsAction.SetInMyDay(true))
            runCurrent()
            assertEquals(true, vm.state.value.offersReminder)
            vm.close()
        }
}
