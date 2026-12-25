package cz.alldots.app.data

import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.Schedule
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** What the list of refused changes says of the values that were not written over another member's. */
class RefusedValuesTest : SpaceConflictFixture() {
    /** The values listed of the refused [change], after another member did [meanwhile]. */
    private suspend fun TestScope.refusedValues(
        change: ItemChange,
        meanwhile: SpaceItemServer.() -> Unit,
    ): List<Triple<String, String?, String?>> = Device(this).let { device ->
        device.schema()
        device.members()
        val item = device.read()
        device.disconnect()
        device.change(item, change)
        server.meanwhile()
        device.reconnect()
        assertEquals(1, device.refused().size)
        device.refusedValues()
    }

    @Test fun `a refused text is listed with both texts under the name of its property`() = runTest {
        val values = refusedValues(ItemChange.Title("Mine")) { edit("name" to "Eva's") }
        assertEquals(listOf(Triple("Name", "Mine", "Eva's")), values)
    }

    @Test fun `a refused day and time are listed as a person writes them`() = runTest {
        val move = ItemChange.Reschedule(Schedule("2026-11-24", "10:00", null))
        val values = refusedValues(move) { edit("date" to "2026-12-01", "timeFrom" to "15:00") }
        assertEquals(listOf(Triple("Date", "24 Nov 2026", "1 Dec 2026"), Triple("Starts", "10:00", "15:00")), values)
    }

    @Test fun `a refused option is listed by its label`() = runTest {
        val values = refusedValues(ItemChange.WontDo) { edit("status" to "done") }
        assertEquals(listOf(Triple("Status", "Won't do", "Done")), values)
    }

    @Test fun `a refused project is listed by its title when the device can name both`() = runTest {
        val values = refusedValues(ItemChange.Project(null)) { pickProject("p3") }
        assertEquals(listOf(Triple("Project", "", "Project p3")), values)
    }

    @Test fun `a refused project the device cannot name is listed by its property alone`() = runTest {
        val values = refusedValues(ItemChange.Project("p2")) { pickProject("p3") }
        assertEquals(listOf(Triple("Project", null, null)), values)
    }

    @Test fun `a refused assignee is listed by the name of the member`() = runTest {
        server.assign("u2")
        val values = refusedValues(ItemChange.Assignees(emptyList())) { assign("u1") }
        assertEquals(listOf(Triple("Assigned to", "", "Eva")), values)
    }

    @Test fun `a refused repetition is listed by its property alone`() = runTest {
        val values = refusedValues(ItemChange.Repeat(TaskRepeat.DAILY)) { repeat("weekly") }
        assertEquals(listOf(Triple("Repeat", null, null)), values)
    }

    @Test fun `without a kept schema a refused change is listed without values`() = runTest {
        val device = Device(this)
        val item = device.read()
        device.disconnect()
        device.change(item, ItemChange.Title("Mine"))
        server.edit("name" to "Eva's")
        device.reconnect()
        assertEquals(listed, device.refused())
        assertTrue(device.refusedValues().isEmpty())
    }
}
