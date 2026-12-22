package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

@OptIn(ExperimentalCoroutinesApi::class)
class MemberPickerViewModelTest : MainDispatcherTest() {
    private val spaces = FakeSpaces()

    private fun picker(vararg initial: String) = MemberPickerViewModel(directoryOf(spaces), initial.toList())

    private fun MemberPickerViewModel.marked() = state.value.rows.filter { it.chosen }.map { it.member.userId }

    @Test fun `the active members are listed by name with the initial ones marked`() = runTest(dispatcher) {
        val vm = picker("u3")
        assertEquals(MemberPickerPhase.LOADING, vm.state.value.phase)
        runCurrent()

        assertEquals(MemberPickerPhase.CONTENT, vm.state.value.phase)
        assertEquals(
            listOf(
                MemberPickerRow(EVA_MEMBER, chosen = true),
                MemberPickerRow(JANA, chosen = false),
                MemberPickerRow(UNNAMED, chosen = false),
            ),
            vm.state.value.rows,
        )
        vm.close()
    }

    @Test fun `a former member who is not assigned is never offered`() = runTest(dispatcher) {
        val vm = picker("u1")
        runCurrent()

        vm.onAction(MemberPickerAction.Toggle("u4"))
        runCurrent()

        assertEquals(listOf("u3", "u1", "u2"), vm.state.value.rows.map { it.member.userId })
        assertEquals(listOf("u1"), vm.marked())
        vm.close()
    }

    @Test fun `a former member who is assigned is shown as former and once removed is gone for good`() =
        runTest(dispatcher) {
            val vm = picker("u4", "u1")
            runCurrent()
            assertEquals(MemberPickerRow(KAREL_FORMER, chosen = true), vm.state.value.rows.first { it.member.former })
            assertEquals(listOf("u1", "u4"), vm.marked())

            vm.onAction(MemberPickerAction.Toggle("u4"))
            runCurrent()
            assertEquals(listOf("u1"), vm.marked())
            assertEquals(listOf(false, false, false), vm.state.value.rows.map { it.member.former })

            vm.onAction(MemberPickerAction.Toggle("u4"))
            runCurrent()
            assertEquals(listOf("u1"), vm.marked())
            assertEquals(listOf("u3", "u1", "u2"), vm.state.value.rows.map { it.member.userId })
            vm.close()
        }

    @Test fun `marking and unmarking an active member changes only that row and an unknown id nothing`() =
        runTest(dispatcher) {
            val vm = picker()
            runCurrent()
            val before = vm.state.value

            vm.onAction(MemberPickerAction.Toggle("nobody"))
            runCurrent()
            assertEquals(before, vm.state.value)

            vm.onAction(MemberPickerAction.Toggle("u2"))
            runCurrent()
            assertEquals(listOf("u2"), vm.marked())
            vm.onAction(MemberPickerAction.Toggle("u2"))
            runCurrent()
            assertEquals(before, vm.state.value)
            vm.close()
        }

    @Test fun `confirming hands over exactly the marked members with the initial ones first`() = runTest(dispatcher) {
        val vm = picker("u3", "u4")
        runCurrent()
        vm.onAction(MemberPickerAction.Toggle("u1"))
        vm.onAction(MemberPickerAction.Toggle("u3"))
        vm.onAction(MemberPickerAction.Toggle("u2"))
        runCurrent()

        vm.onAction(MemberPickerAction.Confirm)
        runCurrent()
        vm.close()

        assertEquals(listOf(MemberPickerEffect.Confirmed(listOf("u4", "u1", "u2"))), vm.effects.toList())
    }

    @Test fun `confirming before the members are read hands over nothing`() = runTest(dispatcher) {
        val vm = picker("u1")
        vm.onAction(MemberPickerAction.Confirm)
        runCurrent()
        vm.close()

        assertEquals(emptyList(), vm.effects.toList())
    }

    @Test fun `an unreadable members list is an error that a retry reads again`() = runTest(dispatcher) {
        spaces.spaces = emptyList()
        val vm = picker("u1")
        runCurrent()
        assertEquals(MemberPickerPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)

        vm.onAction(MemberPickerAction.Confirm)
        runCurrent()

        spaces.spaces = listOf(FAMILY)
        vm.onAction(MemberPickerAction.Retry)
        runCurrent()
        assertEquals(MemberPickerPhase.CONTENT, vm.state.value.phase)
        assertEquals(listOf("u1"), vm.marked())
        vm.close()
        assertEquals(emptyList(), vm.effects.toList())
    }

    @Test fun `a closed picker ignores actions`() = runTest(dispatcher) {
        val vm = picker("u1")
        runCurrent()
        val before = vm.state.value
        vm.close()

        vm.onAction(MemberPickerAction.Toggle("u3"))
        vm.onAction(MemberPickerAction.Confirm)
        vm.onAction(MemberPickerAction.Retry)
        runCurrent()

        assertEquals(before, vm.state.value)
        assertEquals(emptyList(), vm.effects.toList())
    }

    private val ondra = member("u5", "Ondra", SpaceRole.EDITOR)

    @Test fun `a change lists the members again in place and keeps every mark`() = runTest(dispatcher) {
        val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        val vm = MemberPickerViewModel(directoryOf(spaces), listOf("u3", "u4"), changes)
        runCurrent()
        vm.onAction(MemberPickerAction.Toggle("u2"))
        val phases = mutableListOf<MemberPickerPhase>()
        backgroundScope.launch { vm.state.collect { phases += it.phase } }
        runCurrent()

        spaces.members += ondra
        changes.emit(Unit)
        runCurrent()

        assertEquals(setOf("u1", "u2", "u3", "u4", "u5"), vm.state.value.rows.map { it.member.userId }.toSet())
        assertEquals(setOf("u2", "u3", "u4"), vm.marked().toSet())
        assertEquals(setOf(MemberPickerPhase.CONTENT), phases.toSet())
        vm.close()
    }

    @Test fun `a change while the members cannot be read leaves the list and its marks`() = runTest(dispatcher) {
        val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        val vm = MemberPickerViewModel(directoryOf(spaces), listOf("u3"), changes)
        runCurrent()
        val before = vm.state.value

        spaces.spaces = emptyList()
        changes.emit(Unit)
        runCurrent()

        assertEquals(before, vm.state.value)
        vm.close()
    }

    @Test fun `the picker of a window follows the changes the window learns of and opens from the kept members`() =
        runTest(dispatcher) {
            val work = FakeWork()
            spaces.keptMembers = spaces.members
            val vm = work.factory().memberPickerViewModel(directoryOf(spaces), listOf("u1"))
            runCurrent()
            assertEquals(MemberPickerPhase.CONTENT, vm.state.value.phase)

            spaces.keptMembers = spaces.members + ondra
            work.elsewhere.emit(Unit)
            runCurrent()

            assertEquals(1, vm.state.value.rows.count { it.member.userId == "u5" })
            assertEquals(listOf("u1"), vm.marked())
            vm.close()
        }
}
