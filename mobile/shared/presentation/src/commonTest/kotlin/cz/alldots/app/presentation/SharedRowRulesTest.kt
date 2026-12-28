package cz.alldots.app.presentation

import cz.alldots.app.core.EventLock
import cz.alldots.app.core.TaskRepeat
import kotlin.test.Test
import kotlin.test.assertEquals

class SharedRowRulesTest {
    @Test
    fun aTreeIsOfOneTenantAndATaskOnlyReadKeepsItsPlace() {
        val task = TaskRow(
            id = "t", title = "T", done = false, flagged = false, date = null, timeFrom = null, timeTo = null,
            movedFrom = null, projectTitle = null, repeat = TaskRepeat.NONE, overdue = false, missed = false,
        )
        listOf(
            task to "",
            task.copy(spaceId = "s") to "s",
            task.copy(spaceId = "s", readOnly = true) to null,
        ).forEach { (row, key) -> assertEquals(key, row.treeKey, "$row") }
    }

    @Test
    fun aViewerSwitchesTheHabitOfARepeatingTaskOnly() {
        val state = ItemDetailsState()
        listOf(
            Triple(TaskRepeat.DAILY, false, true),
            Triple(TaskRepeat.NONE, false, true),
            Triple(TaskRepeat.DAILY, true, true),
            Triple(TaskRepeat.NONE, true, false),
        ).forEach { (repeat, readOnly, takes) ->
            val shown = state.copy(repeat = repeat, readOnly = readOnly)
            assertEquals(takes, shown.takesHabitSwitch, "$repeat $readOnly")
        }
        assertEquals(false, state.copy(habitSaving = true).takesHabitSwitch)
    }

    @Test
    fun onlyAViewerOfAnEventWithoutALockClicksNothing() {
        val item = CalendarItem(
            id = "e", kind = CalendarItemKind.EVENT, title = "E", color = "", date = "2026-12-22", endDate = null,
            allDay = false, startMinutes = null, endMinutes = null, hasEnd = false, done = false, missed = false,
            place = null, tentative = false, editable = false, column = 0, columns = 1, depth = 0, tasks = emptyList(),
            hostEventTitle = null, carriedFrom = null, trace = null, traceNote = null, timeFrom = null, timeTo = null,
        )
        listOf(
            item to false,
            item.copy(spaceId = "s", editable = true) to false,
            item.copy(spaceId = "s") to true,
            item.copy(spaceId = "s", calendarLock = EventLock.READ_ONLY_CALENDAR) to false,
        ).forEach { (shown, onlyReads) -> assertEquals(onlyReads, shown.onlyReads, "$shown") }
    }
}
