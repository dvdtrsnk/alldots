package cz.alldots.app.data

import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RefusedValue
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.SessionUser
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** What the list of refused changes says of the values that were not written over another member's. */
class RefusedValuesTest : SpaceConflictFixture() {
    /** The values listed of the refused [change], after another member did [meanwhile]. */
    private suspend fun TestScope.refusedValues(
        change: ItemChange,
        locale: String = "en",
        meanwhile: SpaceItemServer.() -> Unit,
    ): List<Triple<String, String?, String?>> = Device(this).let { device ->
        device.layer.store.people.keep(account, SessionUser("u9", "me@s.example", locale, "user", "Me"))
        device.schema()
        device.members()
        device.project()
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

    @Test fun `a refused text that reads as a truth value is listed as any other text`() = runTest {
        val values = refusedValues(ItemChange.Title("True")) { edit("name" to "false") }
        assertEquals(listOf(Triple("Name", "True", "false")), values)
    }

    @Test fun `a refused day and time are listed as a person writes them`() = runTest {
        val move = ItemChange.Reschedule(Schedule("2026-11-24", "10:00", null))
        val values = refusedValues(move) { edit("date" to "2026-12-01", "timeFrom" to "15:00") }
        assertEquals(listOf(Triple("Date", "24 Nov 2026", "1 Dec 2026"), Triple("Starts", "10:00", "15:00")), values)
    }

    @Test fun `a refused day is listed to a Czech person as they write it`() = runTest {
        val move = ItemChange.Reschedule(Schedule("2026-11-24", "09:00", null))
        val values = refusedValues(move, locale = "cs") { edit("date" to "2026-12-01") }
        assertEquals(listOf(Triple("Date", "24. 11. 2026", "1. 12. 2026")), values)
    }

    @Test fun `a refused day with a time is listed with it`() = runTest {
        server.edit("date" to "2026-11-23T08:00")
        val move = ItemChange.Reschedule(Schedule("2026-11-24T10:00", "09:00", null))
        val values = refusedValues(move) { edit("date" to "2026-12-01T15:30") }
        assertEquals(listOf(Triple("Date", "24 Nov 2026 10:00", "1 Dec 2026 15:30")), values)
    }

    @Test fun `the time of an event of another zone is listed on the clock of the space`() = runTest {
        server.values["timeZone"] = JsonPrimitive("America/New_York")
        val move = ItemChange.Reschedule(Schedule("2026-11-24", "10:00", null))
        val values = refusedValues(move) { edit("timeFrom" to "11:00") }
        assertEquals("Starts" to "16:00", values.last().let { it.first to it.third })
    }

    @Test fun `a refused option is listed by its label`() = runTest {
        val values = refusedValues(ItemChange.WontDo) { edit("status" to "done") }
        assertEquals(listOf(Triple("Status", "Won't do", "Done")), values)
    }

    @Test fun `a refused removal of a project is listed with the project that stayed`() = runTest {
        val cleared = refusedValues(ItemChange.Project(null)) { pickProject("p3") }
        assertEquals(listOf(Triple("Project", "", "Project p3")), cleared)
    }

    @Test fun `a refused project the device read is listed by its title`() = runTest {
        val values = refusedValues(ItemChange.Project("p4")) { pickProject("p3") }
        assertEquals(listOf(Triple("Project", "Kept project", "Project p3")), values)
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

    @Test fun `a refused description is listed as its words and sent again as it is stored`() = runTest {
        val stored = "<!-- alldots:block type=text indent=0 -->\n*a*&#x20;"
        val cases = listOf(
            Triple("description", RefusedValue("Notes", "a ", "b"), ItemChange.Description(stored)),
            Triple("name", RefusedValue("Name", stored, "**b**"), ItemChange.Title(stored)),
            Triple("place", RefusedValue("Place", stored, "**b**"), ItemChange.Place(stored)),
        )
        cases.forEach { (key, listed, change) ->
            server.edit(key to "before")
            val device = offlineChange(change) { edit(key to "**b**") }
            val value = device.layer.status.first().refused.single().values.single()
            assertEquals(listed, value)
            // v0.2.2 takes a queue with any other field here for damaged, and overwrites it.
            val file = readCacheFile("${device.layer.store.root}/$account/queue.json").orEmpty()
            val kept = parseJsonObject(file)?.getValue("failures")?.jsonArray?.single()?.jsonObject
            val fields = kept?.getValue("values")?.jsonArray?.single()?.jsonObject?.keys
            assertEquals(setOf("property", "mine", "theirs"), fields)

            device.sendRefusedAgain()
            assertEquals(stored, server.text(key))
            assertTrue(device.refused().isEmpty())
        }
    }

    @Test fun `a refused value is listed as it was kept and also with a field the app does not know`() = runTest {
        val written = """{"version":$OFFLINE_FILE_VERSION,"account":"$account","writes":[],""" +
            """"failures":[{"route":"PATCH /api/items/:id","kind":"REJECTED","at":"$QUEUED_AT",""" +
            """"values":[{"property":"Notes","mine":"*a*","theirs":"24. 11. 2026","isNote":true}]}]}"""
        assertTrue(writeCacheFile("${layer().store.root}/$account/queue.json", written))
        val device = Device(this)
        device.read()
        val values = device.layer.status.first().refused.single().values
        assertEquals(listOf(RefusedValue("Notes", "*a*", "24. 11. 2026")), values)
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
