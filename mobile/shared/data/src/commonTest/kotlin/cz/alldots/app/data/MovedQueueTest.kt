package cz.alldots.app.data

import io.ktor.http.HttpMethod
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

private const val OPTION_PATH = "/api/properties/$PROPERTY/options/open"
private const val RENAMED = """"name":"First""""
private const val RENAMED_AGAIN = """"name":"Second""""
private const val TICKED = """"status":"done""""

/** What happens to the project while the device is without a connection. */
private enum class Meanwhile(val startsShared: Boolean, val happen: MovedServer.() -> Unit) {
    SHARED(false, { share() }),
    ENDED(true, { end() }),
    SHARED_ENDED_AND_SHARED_AGAIN(false, {
        share()
        end()
        share(SECOND_SPACE)
    }),
}

@OptIn(ExperimentalCoroutinesApi::class)
class MovedQueueTest : MovedItemsFixture() {
    /** A day of work without a connection, all of it on the project's items. */
    private suspend fun MovedDevice.day(space: String?) {
        disconnect()
        layer.observed(UNANSWERED)
        val task = create("Paint", space = space)
        create("Buy paint", parent = task, space = space)
        type(task, "Bucket\n", cz.alldots.app.domain.PageDocument("", ""), space)
        rename(MOVED_TASK, "Plan B", version = "1", space = space)
        at(space).send(HttpMethod.Put, "/api/items/$MOVED_TASK/personal", body = """{"values":{"pinned":true}}""")
        at(space).send(HttpMethod.Patch, "/api/items/$MOVED_TASK", body = """{"properties":{"status":"done"}}""")
        at(space).send(HttpMethod.Patch, OPTION_PATH, body = """{"label":"Open"}""")
        at(space).send(HttpMethod.Put, "/api/items/$MOVED_TASK/relations/parent/$ROOT_PROJECT")
        type(MOVED_NOTE, "Base\nMore\n", cz.alldots.app.domain.PageDocument("Base\n", "\"1\""), space)
        at(space).send(HttpMethod.Delete, "/api/items/$DOOMED_TASK")
    }

    @Test fun `a day recorded offline is applied once to the addresses it was recorded with`() = runTest {
        for (meanwhile in Meanwhile.entries) {
            val test = MovedQueueTest()
            with(test) {
                val device = MovedDevice(this@runTest)
                val space = FIRST_SPACE.takeIf { meanwhile.startsShared }
                if (meanwhile.startsShared) server.share()
                device.schema(space)
                device.day(space)
                val recorded = device.queued().writes.map { it.wireAddress() }

                meanwhile.happen(server)
                device.reconnect()
                device.layer.pages.writeWaiting()
                runCurrent()

                val queue = device.queued()
                assertTrue(queue.writes.isEmpty(), "$meanwhile still waits: ${queue.writes}")
                assertTrue(queue.failures.isEmpty(), "$meanwhile listed: ${queue.failures}")
                assertTrue(device.waitingPages().isEmpty(), "$meanwhile text waits")
                val sent = server.requests.filter { it.method != "GET" && !it.path.endsWith("page.md") }
                assertEquals(recorded, sent.map { Triple(it.space, "${it.method} ${it.path}", it.key) }, "$meanwhile")
                val made = server.named("Paint").single()
                assertEquals(1, server.named("Buy paint").size, "$meanwhile")
                assertEquals("Bucket", server.row(made).page?.trimEnd(), "$meanwhile")
                assertEquals("Base\nMore\n", server.row(MOVED_NOTE).page, "$meanwhile")
                assertEquals("Plan B", server.row(MOVED_TASK).name, "$meanwhile")
                assertTrue(DOOMED_TASK !in server.rows, "$meanwhile")
            }
        }
    }

    private fun QueuedWrite.wireAddress() = Triple(
        space,
        "$method $path",
        headers.firstOrNull { it.first() == "Idempotency-Key" }?.get(1),
    )

    @Test fun `a create and a keyed action whose answers were lost exist once`() = runTest {
        val device = MovedDevice(this)
        device.disconnect()
        device.layer.observed(UNANSWERED)
        device.create("Paint")
        device.at(null).send(HttpMethod.Post, "/api/items/$MOVED_TASK/links/mail/add", body = "{}")
        server.loseNextAnswer = true
        device.reconnect()
        server.loseNextAnswer = true
        server.share()
        device.reconnect()
        device.reconnect()

        assertEquals(1, server.named("Paint").size)
        assertEquals(1, server.applied.count { it.startsWith("POST /api/databases") })
        assertTrue(device.queued().writes.isEmpty())
        val creates = server.requests.filter { it.path.startsWith("/api/databases/") && it.path.endsWith("/items") }
        assertEquals(1, creates.map { it.space to it.key }.distinct().size)
        assertEquals(null, creates.first().space)
    }

    /** An offline change of the personal task over [version], which answers the version the app names next. */
    private suspend fun MovedDevice.change(properties: String, version: String, itemId: String = MOVED_TASK): String {
        val body = """{"properties":{$properties},"ifVersion":"$version"}"""
        val answer = assertIs<ApiResponse.Success>(at(null).send(HttpMethod.Patch, "/api/items/$itemId", body = body))
        return checkNotNull(parseJsonObject(answer.body)?.text("version")) { answer.body }
    }

    private fun MovedServer.editByAnother(name: String? = null, description: String? = null, status: String? = null) {
        val row = row(MOVED_TASK)
        name?.let { row.name = it }
        description?.let { row.values["description"] = it }
        status?.let { row.values["status"] = it }
        row.version += 1
    }

    /**
     * Two changes of one personal task made offline, the project shared before they are sent; [first] and [second] are
     * what each sets and [between] what happens on the server right after the first one is done.
     */
    private class Two(
        val name: String,
        val first: String,
        val second: String,
        val between: MovedServer.() -> Unit = {},
        val sharedBefore: Boolean = true,
        /** What happens on the server while the two wait. */
        val meanwhile: MovedServer.() -> Unit = {},
        val expectedName: String,
        val expectedStatus: String = "notDone",
    )

    @Test fun `a later own change of an item whose project was shared goes out`() = runTest {
        val cases = listOf(
            Two("two renames", RENAMED, RENAMED_AGAIN, expectedName = "Second"),
            Two("a rename and a tick", RENAMED, TICKED, expectedName = "First", expectedStatus = "done"),
            Two(
                "the first one answered before the sharing",
                RENAMED,
                RENAMED_AGAIN,
                between = { share() },
                sharedBefore = false,
                expectedName = "Second",
            ),
            Two(
                "the first one sent again over a change of the person's other device",
                RENAMED,
                TICKED,
                between = { share() },
                sharedBefore = false,
                meanwhile = { editByAnother(description = "Mine elsewhere") },
                expectedName = "First",
                expectedStatus = "done",
            ),
            Two(
                "another member changed another property between",
                RENAMED,
                RENAMED_AGAIN,
                between = { editByAnother(description = "Theirs") },
                expectedName = "Second",
            ),
        )
        for (case in cases) {
            val test = MovedQueueTest()
            with(test) {
                val device = MovedDevice(this@runTest)
                server.row(MOVED_TASK).values["status"] = "notDone"
                device.disconnect()
                device.layer.observed(UNANSWERED)
                val version = device.change(case.first, "1")
                device.change(case.second, version)
                if (case.sharedBefore) server.share()
                case.meanwhile(server)
                server.afterWrite = { case.between(server) }
                device.reconnect()

                assertTrue(device.queued().writes.isEmpty(), "${case.name} still waits: ${device.queued().writes}")
                assertTrue(device.queued().failures.isEmpty(), "${case.name}: ${device.queued().failures}")
                assertEquals(case.expectedName, server.row(MOVED_TASK).name, case.name)
                assertEquals(case.expectedStatus, server.row(MOVED_TASK).values["status"], case.name)
            }
        }
    }

    @Test fun `a task created offline is ticked after its project was shared`() = runTest {
        val device = MovedDevice(this)
        device.disconnect()
        device.layer.observed(UNANSWERED)
        val body = """{"properties":{"name":"Paint","status":"notDone"},""" +
            """"relations":[{"propertyKey":"project","targetItemIds":["$ROOT_PROJECT"]}]}"""
        val path = "/api/databases/${databaseId("tasks", null)}/items"
        val answer = assertIs<ApiResponse.Success>(device.at(null).send(HttpMethod.Post, path, body = body))
        val created = checkNotNull(parseJsonObject(answer.body))
        device.change(TICKED, checkNotNull(created.text("version")), checkNotNull(created.text("id")))
        server.share()
        device.reconnect()

        assertTrue(device.queued().failures.isEmpty(), "${device.queued().failures}")
        assertEquals("done", server.row(server.named("Paint").single()).values["status"])
    }

    @Test fun `a later own change over another member's value is listed with both values`() = runTest {
        val cases = listOf(
            // Written between the two.
            Two("renamed between", RENAMED, RENAMED_AGAIN, { editByAnother(name = "Eva's") }, expectedName = "Eva's"),
            // Written before the first, which only sets what was empty and so goes out over it.
            Two(
                "renamed before an own change of another property",
                """"description":"Mine"""",
                RENAMED_AGAIN,
                expectedName = "Eva's",
            ),
        )
        for (case in cases) {
            val test = MovedQueueTest()
            with(test) {
                val device = MovedDevice(this@runTest)
                device.schema(FIRST_SPACE)
                device.disconnect()
                device.layer.observed(UNANSWERED)
                val version = device.change(case.first, "1")
                device.change(case.second, version)
                server.share()
                if (case.first != RENAMED) server.editByAnother(name = "Eva's")
                server.afterWrite = { case.between(server) }
                device.reconnect()

                val refused = device.status().refused.single()
                assertEquals(listOf("Second" to "Eva's"), refused.values.map { it.mine to it.theirs }, case.name)
                assertEquals(case.expectedName, server.row(MOVED_TASK).name, case.name)
            }
        }
    }

    @Test fun `a status another member set first is not the person's own`() = runTest {
        val device = MovedDevice(this)
        server.row(MOVED_TASK).values["status"] = "notDone"
        device.schema(FIRST_SPACE)
        device.disconnect()
        device.layer.observed(UNANSWERED)
        val version = device.change(TICKED, "1")
        device.change(TICKED.replace("done", "notDone"), version)
        server.share()
        server.editByAnother(status = "done")
        device.reconnect()

        val refused = device.status().refused.single()
        assertEquals(listOf("notDone" to "done"), refused.values.map { it.mine to it.theirs })
        assertEquals("done", server.row(MOVED_TASK).values["status"])
    }

    @Test fun `a status held already when a personal change was sent again is not stored by it`() = runTest {
        val device = MovedDevice(this)
        server.row(MOVED_TASK).values["status"] = "notDone"
        device.schema(FIRST_SPACE)
        device.disconnect()
        device.layer.observed(UNANSWERED)
        val version = device.change(TICKED, "1")
        device.change(TICKED.replace("done", "notDone"), version)
        server.editByAnother(status = "done")
        server.afterWrite = {
            server.share()
            server.editByAnother(description = "Theirs")
        }
        device.reconnect()

        val refused = device.status().refused.single()
        assertEquals(listOf("notDone" to "done"), refused.values.map { it.mine to it.theirs })
    }

    private suspend fun TestScope.staleRename(theirs: String): MovedDevice {
        val device = MovedDevice(this)
        device.schema(FIRST_SPACE)
        device.item(MOVED_TASK)
        device.disconnect()
        device.layer.observed(UNANSWERED)
        device.rename(MOVED_TASK, "Mine", version = "1")
        server.share()
        server.row(MOVED_TASK).name = theirs
        server.row(MOVED_TASK).version = 2
        device.reconnect()
        return device
    }

    @Test fun `a stale change is read where the item is and written over an equal value`() = runTest {
        val device = staleRename(theirs = "Mine")

        assertTrue(device.queued().writes.isEmpty())
        assertTrue(device.queued().failures.isEmpty())
        assertTrue(Recorded(FIRST_SPACE, "GET", "/api/items/$MOVED_TASK", null) in server.requests)
        assertTrue(server.requests.filter { it.method == "PATCH" }.all { it.space == null })
    }

    @Test fun `a stale change over another member's value is listed with both values`() = runTest {
        val device = staleRename(theirs = "Eva's")

        val refused = device.status().refused.single()
        assertEquals(listOf("Mine" to "Eva's"), refused.values.map { it.mine to it.theirs })
        assertEquals("Eva's", server.row(MOVED_TASK).name)
    }

    @Test fun `a write told on its read that the item moved counts no attempt`() = runTest {
        val device = staleRename(theirs = "Mine")

        assertEquals(0, device.queued().settled.last().write.attempts)
        assertEquals(FIRST_SPACE, device.queued().settled.last().write.shownIn)
    }

    @Test fun `a change refused before is sent again to the address it was made with`() = runTest {
        val device = MovedDevice(this)
        device.disconnect()
        device.layer.observed(UNANSWERED)
        device.rename(MOVED_TASK, "Plan B")
        server.share()
        server.role = "viewer"
        device.reconnect()
        val refused = device.status().refused.single()
        assertTrue(refused.canRetry)

        server.role = "editor"
        server.requests.clear()
        device.layer.retry(refused.id)
        device.reconnect()

        assertEquals("Plan B", server.row(MOVED_TASK).name)
        assertTrue(server.requests.filter { it.method == "PATCH" }.all { it.space == null })
        assertTrue(device.status().refused.isEmpty())
    }

    @Test fun `rows that wait are shown in the lists of the tenant their items are in`() = runTest {
        val device = MovedDevice(this)
        device.schema()
        device.schema(FIRST_SPACE)
        server.writesDown = true
        device.create("Paint")
        device.rename(MOVED_TASK, "Plan B")
        server.share()
        device.item(ROOT_PROJECT)
        device.item(MOVED_TASK)
        runCurrent()

        val shared = device.rows(FIRST_SPACE)
        assertTrue("Paint" in shared && "Plan B" in shared, "$shared")
        val own = device.rows(null)
        assertTrue("Paint" !in own && "Plan B" !in own, "$own")
        assertEquals(listOf(FIRST_SPACE, FIRST_SPACE), device.queued().writes.map { it.shownIn })
        assertEquals(listOf(null, null), device.queued().writes.map { it.space })
    }

    @Test fun `of an item moved out of a kept project the change is listed and the deletion is done`() = runTest {
        server.share()
        val device = MovedDevice(this)
        device.connect()
        device.item(MOVED_TASK, FIRST_SPACE)
        device.disconnect()
        device.layer.observed(UNANSWERED)
        device.rename(MOVED_TASK, "Mine", space = FIRST_SPACE)
        device.at(FIRST_SPACE).send(HttpMethod.Delete, "/api/items/$DOOMED_TASK")
        server.movedOut += listOf(MOVED_TASK, DOOMED_TASK)

        device.reconnect()

        assertTrue(device.queued().writes.isEmpty())
        assertEquals(listOf("/api/items/$MOVED_TASK"), device.queued().failures.map { it.write?.path })
    }
}
