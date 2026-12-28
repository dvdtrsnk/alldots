package cz.alldots.app.data

import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.ClockTime
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.ShownTarget
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

/**
 * A change of a space is compared with what its screen showed when the screen says so, which is not always what the
 * device read last.
 */
class SpaceShownValuesTest : SpaceConflictFixture() {
    /**
     * A write of the item that says what its screen showed, `null` for nothing. [theirs] is the change of another
     * member, [screen] the value before and after it as a screen shows them, and [held] reads the server's.
     */
    private class Write<T>(
        val name: String,
        val theirs: SpaceItemServer.() -> Unit,
        val screen: Pair<T, T>,
        val mine: String,
        val held: SpaceItemServer.() -> String?,
        val send: suspend SpaceConflictFixture.Device.(T?) -> RepositoryResult<*>,
    )

    private fun at(hour: Int) = CalendarSchedule(CalendarDay(2026, 11, 23), null, ClockTime(hour * 60), null)

    /** The version of the item in the last answer the device read. */
    private var readVersion = server.version

    private val writes = listOf(
        Write<String>(
            "a value of a row",
            theirs = { edit("name" to "Eva's") },
            screen = "Plan" to "Eva's",
            mine = "Mine",
            held = { text("name") },
        ) { shown ->
            val schema = assertIs<RepositoryResult.Content<CollectionSchema>>(lists.schema()).value
            table.update(
                schema.databases.first { it.key == "tasks" },
                CONFLICT_ITEM,
                "$readVersion",
                mapOf("name" to FieldValue.Text("Mine")),
                shown?.let { mapOf("name" to FieldValue.Text(it)) },
            )
        },
        Write<ShownTarget>(
            "a relation of a row",
            theirs = { pickProject("p3") },
            screen = ShownTarget("p1") to ShownTarget("p3"),
            mine = "p2",
            held = { project },
        ) { shown -> table.setRelation(CONFLICT_ITEM, "project", "p2", shown) },
        Write<String>(
            "the title of a page",
            theirs = { edit("title" to "Eva's") },
            screen = "Plan" to "Eva's",
            mine = "Mine",
            held = { text("title") },
        ) { shown -> pages.rename(CONFLICT_ITEM, "Mine", shown) },
        Write<CalendarSchedule>(
            "a move in the calendar",
            theirs = { edit("timeFrom" to "15:00") },
            screen = at(hour = 9) to at(hour = 15),
            mine = "11:00",
            held = { text("timeFrom") },
        ) { shown ->
            val entry = entry(CalendarEntryKind.TASK, ClockTime(9 * 60)).copy(version = "$readVersion")
            calendar.reschedule(entry, at(hour = 11), shown)
        },
    )

    /** What becomes of [write] over [shown], on a device that did or did not read the other member's change. */
    private suspend fun <T> TestScope.sent(write: Write<T>, readsTheirs: Boolean, shown: Write<T>.() -> T?): String {
        val before = write.held(server)
        val device = Device(this)
        device.schema()
        device.lists.schema()
        device.read()
        write.theirs(server)
        val theirs = write.held(server)
        assertEquals(false, before == theirs, write.name)
        if (readsTheirs) {
            device.readAgain()
            readVersion = server.version
        }
        device.disconnect()
        assertIs<RepositoryResult.Content<*>>(write.send(device, write.shown()), write.name)
        device.reconnect()
        val held = write.held(server)
        assertEquals(if (held == write.mine) 0 else 1, device.refused().size, write.name)
        assertEquals(true, held == write.mine || held == theirs, write.name)
        return if (held == write.mine) "written" else "refused"
    }

    @Test fun `a value the device read behind the screen stays when the screen still showed the old one`() = runTest {
        for (index in writes.indices) {
            val old = SpaceShownValuesTest().run { sent(writes[index], readsTheirs = true) { screen.first } }
            val nothing = SpaceShownValuesTest().run { sent(writes[index], readsTheirs = true) { null } }
            assertEquals("refused" to "written", old to nothing, writes[index].name)
        }
    }

    @Test fun `a value the screen showed is replaced although the device keeps an older answer`() = runTest {
        for (index in writes.indices) {
            val new = SpaceShownValuesTest().run { sent(writes[index], readsTheirs = false) { screen.second } }
            val nothing = SpaceShownValuesTest().run { sent(writes[index], readsTheirs = false) { null } }
            assertEquals("written" to "refused", new to nothing, writes[index].name)
        }
    }

    @Test fun `a target picked after a removed one is written unless another member picked one`() = runTest {
        for (theirs in listOf(null, "p3")) {
            val test = SpaceShownValuesTest()
            test.run {
                val device = Device(this@runTest)
                device.schema()
                device.read()
                device.disconnect()
                assertIs<RepositoryResult.Content<*>>(
                    device.table.setRelation(CONFLICT_ITEM, "project", "p2", ShownTarget("p1")),
                )
                assertIs<RepositoryResult.Content<*>>(device.table.unlinkEdge(CONFLICT_ITEM, "project", "p2"))
                assertIs<RepositoryResult.Content<*>>(
                    device.table.setRelation(CONFLICT_ITEM, "project", "p4", ShownTarget(null)),
                )
                theirs?.let(server::pickProject)
                device.reconnect()
                assertEquals(theirs ?: "p4", server.project)
                assertEquals(theirs == null, device.refused().isEmpty())
            }
        }
    }
}
