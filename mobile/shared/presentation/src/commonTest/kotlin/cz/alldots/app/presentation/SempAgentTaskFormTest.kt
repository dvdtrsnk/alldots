package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SempTaskField
import cz.alldots.app.core.SempTaskRule
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempTaskChange
import cz.alldots.app.domain.SempTaskDraft
import cz.alldots.app.domain.SempTaskTrigger
import cz.alldots.app.domain.SempTaskWrite
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val WEEKLY = SempTaskRule.Weekly(listOf(1, 3), "09:00")

/** The automatic tasks of the page: the form that creates and edits one, and running one now. */
@OptIn(ExperimentalCoroutinesApi::class)
class SempAgentTaskFormTest : MainDispatcherTest() {
    private val agent = FakeSempProjectAgentRepository().apply {
        tasksAnswer = RepositoryResult.Content(
            listOf(
                sempTask("t1", name = "Morning", task = "Plan", rule = WEEKLY, label = "Mon, Wed"),
                sempTask("t2", rule = null, label = "On a new issue"),
            ),
        )
    }

    private fun TestScope.page(space: SempSpace? = null): SempProjectAgentViewModel {
        val vm = sempAgentFactory(agent, space = space).projectAgentViewModel("p1")
        runCurrent()
        return vm
    }

    private fun TestScope.act(vm: SempProjectAgentViewModel, action: SempProjectAgentAction) {
        vm.onAction(action)
        runCurrent()
    }

    @Test fun `creating a task sends its name rule and task and shows the answered entry in both tenants`() =
        runTest(dispatcher) {
            for (space in listOf(null, SempSpaceFixture(SpaceRole.EDITOR).space)) {
                agent.created.clear()
                val vm = page(space)
                act(vm, SempProjectAgentAction.OpenTaskForm(null))
                assertEquals(SempTaskForm(null, "", "", SempTaskRule.DailyTime("08:00"), ""), vm.state.value.form)

                vm.onAction(SempProjectAgentAction.SaveTaskForm(" Report ", " Sum up\n", WEEKLY))
                assertEquals(true, vm.state.value.form?.saving)
                runCurrent()

                assertEquals("p1" to SempTaskDraft("Report", WEEKLY, "Sum up"), agent.created.single())
                assertNull(vm.state.value.form)
                val row = vm.state.value.tasks.last()
                assertEquals("new", row.id)
                assertEquals("Report", row.name)
                assertEquals(WEEKLY, row.rule)
                assertEquals(space == null, row.threadId != null)
                vm.close()
            }
        }

    @Test fun `changing the rule of a weekly task sends only the new rule and shows its label`() = runTest(dispatcher) {
        val vm = page()
        act(vm, SempProjectAgentAction.OpenTaskForm("t1"))
        assertEquals(SempTaskForm("t1", "Morning", "Plan", WEEKLY, "Mon, Wed"), vm.state.value.form)
        val changed = SempTaskRule.Interval(30)
        agent.tasksAnswer = RepositoryResult.Content(
            listOf(sempTask("t1", name = "Morning", task = "Plan", rule = changed, label = "Every 30 minutes")),
        )

        act(vm, SempProjectAgentAction.SaveTaskForm("Morning", "Plan", changed))

        assertEquals("t1" to SempTaskChange(rule = changed), agent.edited.single())
        assertNull(vm.state.value.form)
        assertEquals("Every 30 minutes", vm.state.value.tasks.single().ruleLabel)
        vm.close()
    }

    @Test fun `a task whose rule the app does not edit keeps its label and sends no rule`() = runTest(dispatcher) {
        val vm = page()
        assertEquals(listOf(WEEKLY, null), vm.state.value.tasks.map { it.rule })
        act(vm, SempProjectAgentAction.OpenTaskForm("t2"))
        assertNull(vm.state.value.form?.rule)
        assertEquals("On a new issue", vm.state.value.form?.ruleLabel)

        act(vm, SempProjectAgentAction.SaveTaskForm("Issues", "Do t2", SempTaskRule.DailyTime("08:00")))

        assertEquals("t2" to SempTaskChange(name = "Issues"), agent.edited.single())
        vm.close()
    }

    @Test fun `a form saved without a change closes and sends nothing`() = runTest(dispatcher) {
        val vm = page()
        act(vm, SempProjectAgentAction.OpenTaskForm("t1"))

        act(vm, SempProjectAgentAction.SaveTaskForm("Morning", "Plan ", WEEKLY))

        assertNull(vm.state.value.form)
        assertTrue(agent.edited.isEmpty())
        vm.close()
    }

    @Test fun `a refused field is named in the form which stays open and can be saved again`() = runTest(dispatcher) {
        for (taskId in listOf(null, "t1")) {
            agent.createAnswer = RepositoryResult.Content(SempTaskWrite.Refused(SempTaskField.RULE))
            agent.editAnswer = RepositoryResult.Content(SempTaskWrite.Refused(SempTaskField.RULE))
            val vm = page()
            act(vm, SempProjectAgentAction.OpenTaskForm(taskId))
            val save = SempProjectAgentAction.SaveTaskForm("Report", "Sum up", SempTaskRule.Interval(0))

            act(vm, save)

            val form = assertNotNull(vm.state.value.form)
            assertEquals(taskId, form.taskId)
            assertEquals(SempTaskField.RULE, form.refusal)
            assertFalse(form.saving || form.failed)
            assertEquals(2, vm.state.value.tasks.size)

            agent.createAnswer = null
            agent.editAnswer = RepositoryResult.Content(SempTaskWrite.Done(Unit))
            act(vm, save)
            assertNull(vm.state.value.form)
            vm.close()
        }
    }

    @Test fun `a save that failed for another reason keeps the form and says so`() = runTest(dispatcher) {
        agent.editAnswer = sempFailure()
        val vm = page()
        act(vm, SempProjectAgentAction.OpenTaskForm("t1"))

        act(vm, SempProjectAgentAction.SaveTaskForm("Evening", "Plan", WEEKLY))

        assertEquals(true, vm.state.value.form?.failed)
        assertNull(vm.state.value.form?.refusal)
        assertEquals("Morning", vm.state.value.tasks.first().name)
        vm.close()
    }

    @Test fun `an edit is shown and said to be incomplete when the tasks cannot be read after it`() =
        runTest(dispatcher) {
            val vm = page()
            act(vm, SempProjectAgentAction.OpenTaskForm("t1"))
            agent.tasksAnswer = sempFailure()

            act(vm, SempProjectAgentAction.SaveTaskForm("Evening", "Plan", WEEKLY))

            assertNull(vm.state.value.form)
            assertEquals("Evening", vm.state.value.tasks.first().name)
            assertTrue(vm.state.value.partialFailure)
            vm.close()
        }

    @Test fun `the form closes on request but not while it is being saved`() = runTest(dispatcher) {
        val vm = page()
        act(vm, SempProjectAgentAction.OpenTaskForm("t1"))
        act(vm, SempProjectAgentAction.CloseTaskForm)
        assertNull(vm.state.value.form)

        act(vm, SempProjectAgentAction.OpenTaskForm("t1"))
        vm.onAction(SempProjectAgentAction.SaveTaskForm("Evening", "Plan", WEEKLY))
        vm.onAction(SempProjectAgentAction.CloseTaskForm)
        vm.onAction(SempProjectAgentAction.OpenTaskForm(null))
        assertEquals("t1", vm.state.value.form?.taskId)
        vm.close()
    }

    @Test fun `running a task now sends its trigger and says how it was taken`() = runTest(dispatcher) {
        val cases = listOf(
            Triple(RepositoryResult.Content(SempTaskTrigger.STARTED), SempTaskStart.STARTED, false),
            Triple(RepositoryResult.Content(SempTaskTrigger.ALREADY_RUNNING), SempTaskStart.ALREADY_RUNNING, false),
            Triple(sempFailure<SempTaskTrigger>(FailureKind.REJECTED), SempTaskStart.IDLE, true),
        )
        for ((answer, start, failed) in cases) {
            agent.ran.clear()
            agent.runAnswer = answer
            val vm = page()

            vm.onAction(SempProjectAgentAction.RunTask("t1"))
            assertEquals(SempTaskStart.STARTING, vm.state.value.tasks.first().start)
            vm.onAction(SempProjectAgentAction.RunTask("t1"))
            runCurrent()

            assertEquals(listOf("t1"), agent.ran)
            assertEquals(listOf(start, SempTaskStart.IDLE), vm.state.value.tasks.map { it.start })
            assertEquals(failed, vm.state.value.changeFailed)
            vm.close()
        }
    }

    @Test fun `a task that is off or that an event starts is not run on request`() = runTest(dispatcher) {
        agent.tasksAnswer = RepositoryResult.Content(
            listOf(sempTask("on"), sempTask("off", enabled = false), sempTask("event", rule = null, onEvent = true)),
        )
        val vm = page()
        assertEquals(listOf(true, false, false), vm.state.value.tasks.map { it.canRun })

        for (id in listOf("off", "event", "on")) act(vm, SempProjectAgentAction.RunTask(id))

        assertEquals(listOf("on"), agent.ran)
        vm.close()
    }

    @Test fun `the page of a personal project offers every edit and no connection of a server`() = runTest(dispatcher) {
        val vm = page()

        val state = vm.state.value
        assertTrue(state.canEdit && state.canManage)
        assertFalse(state.inSpace)
        assertEquals(1, agent.grantReads)
        act(vm, SempProjectAgentAction.ChooseServer)
        assertNull(vm.state.value.choice)
        assertTrue(vm.state.value.databases.isEmpty())
        vm.close()
    }
}
