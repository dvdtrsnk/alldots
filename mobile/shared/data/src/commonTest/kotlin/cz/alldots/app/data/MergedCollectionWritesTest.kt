package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemMoveRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionQuery
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.ProjectMoveOutcome
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SortSpec
import cz.alldots.app.domain.Tenant
import io.ktor.http.HttpMethod
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

private const val PLACE = "PUT /api/shared-projects/root/place"

class MergedCollectionWritesTest {
    private class World(val server: ScriptedTenants, val reads: MergedCollectionReads) {
        val writes: CollectionWrites = MergedCollectionWrites(
            Tenant.Personal,
            { server.shared.writesOf(it) },
            reads,
            server.shared,
        )
        lateinit var projects: CollectionDatabase

        fun sent(): List<Pair<String, String>> =
            server.bodies.filter { (request, _) -> !request.contains(" GET ") && !request.endsWith("/query") }
    }

    /** `mine` and `other` are personal; `root` and its subproject `child` are shared in `s1`, `theirs` in `s2`. */
    private suspend fun world(role: String = "editor", offline: OfflineLayer? = null): World {
        val server = ScriptedTenants(offline).apply {
            projects = listOf(Shared("s1", "root", role = role), Shared("s2", "theirs"))
            fun project(id: String, parent: String? = null, vararg values: Pair<String, Any?>) = Scripted(
                id,
                "projects",
                mapOf("name" to id) + values,
                parent?.let { mapOf("parent" to listOf(Ref(it, "projects"))) }.orEmpty(),
            )
            add(MINE, project("mine", null, "pinned" to true, "pinnedOrder" to 4), project("other"))
            add("s1", project("root", null, "pinned" to true, "pinnedOrder" to 7), project("child", "root"))
            add("s2", project("theirs"))
        }
        val world = World(server, server.reads())
        world.projects = server.database(world.reads, "projects")
        world.reads.query(world.projects, CollectionQuery(sort = listOf(SortSpec("name", null, false))))
        server.bodies.clear()
        return world
    }

    private data class Move(
        val project: String,
        val to: String?,
        val outcome: ProjectMoveOutcome,
        val request: String? = null,
        val body: String? = null,
    )

    @Test
    fun aPageIsKeptOnlyWhereTheDeviceKeepsTheOfflineSet() = runTest {
        val store = OfflineStore(newTestDirectory(), StandardTestDispatcher(testScheduler))
        assertTrue(world(offline = OfflineLayer(store, backgroundScope)).writes.keepsPages)
        assertFalse(world().writes.keepsPages)
    }

    @Test fun `a page is written only for its author where the item is`() = runTest {
        val world = world()
        suspend fun write(author: String?) = world.writes.replacePage("child", "Mine", "\"v1\"", "Old", author)

        assertEquals(RepositoryResult.Failure(FailureKind.UNAUTHORIZED), write("someone else"))
        assertEquals(emptyList(), world.sent())
        write(world.writes.author())
        assertEquals(listOf("s1 PUT /api/items/child/page.md"), world.sent().map { it.first })
    }

    @Test fun `the answer of a write names its projects as a list does`() = runTest {
        val space = Tenant.Space("s1") as Tenant
        val root = Ref("root", "projects", space = "s1")
        val cases = listOf(
            "theirs" to listOf(Triple("root", space, true), Triple("child", space, false)),
            "linked" to listOf(Triple("root", space, true)),
        )
        val world = world()
        val held = listOf(Ref("root", "projects"), Ref("child", "projects"))
        world.server.add("s1", Scripted("theirs", "events", mapOf("name" to "theirs"), mapOf("project" to held)))
        val linked = mapOf("project" to listOf(root))
        world.server.add(MINE, Scripted("linked", "events", mapOf("name" to "linked"), linked))
        val events = world.server.database(world.reads, "events")
        world.reads.query(events, CollectionQuery(sort = listOf(SortSpec("name", null, false))))

        cases.forEach { (id, expected) ->
            val written = world.writes.update(events, id, "1", mapOf("name" to FieldValue.Text("new")))

            val item = assertIs<RepositoryResult.Content<CollectionItem>>(written).value
            val targets = assertIs<FieldValue.Targets>(item.values["project"]).targets
            assertEquals(expected, targets.map { Triple(it.id, it.tenant, it.shared) }, id)
        }
    }

    @Test fun `each move of a project goes where the table says`() = runTest {
        val moved = ProjectMoveOutcome.Moved
        fun needs(id: String?, space: String? = null) = ProjectMoveOutcome.NeedsItemMove(
            id?.let { ProjectRef(it, it, spaceId = space) },
        )
        val cases = listOf(
            Move("mine", "other", moved, "$MINE PUT /api/items/mine/relations/parent", "other"),
            Move("root", "mine", moved, "$MINE $PLACE", """{"parentProjectId":"mine"}"""),
            Move("root", null, moved, "$MINE $PLACE", """{"parentProjectId":null}"""),
            Move("root", "theirs", ProjectMoveOutcome.RefusedBySharing(ItemMoveRefusal.PROJECT_SHARED)),
            Move("child", "root", moved, "s1 PUT /api/items/child/relations/parent", "root"),
            Move("mine", "root", needs("root", "s1")),
            Move("child", null, needs(null)),
            Move("child", "mine", needs("mine")),
            Move("child", "theirs", needs("theirs", "s2")),
        )
        cases.forEach { case ->
            val world = world()

            val result = world.writes.moveProject(case.project, case.to, null)

            val outcome = assertIs<RepositoryResult.Content<ProjectMoveOutcome>>(result, "$case").value
            when (val expected = case.outcome) {
                is ProjectMoveOutcome.NeedsItemMove -> {
                    val to = assertIs<ProjectMoveOutcome.NeedsItemMove>(outcome, "$case").to
                    assertEquals(expected.to?.id to expected.to?.spaceId, to?.id to to?.spaceId, "$case")
                }
                else -> assertEquals(expected, outcome, "$case")
            }
            val sent = world.sent()
            if (case.request == null) {
                assertEquals(emptyList(), sent, "$case")
            } else {
                assertEquals(case.request, sent.single().first, "$case")
                val body = assertNotNull(case.body, "$case names no body")
                assertTrue(body in sent.single().second, "$case sent ${sent.single().second}")
            }
        }
    }

    @Test fun `an area of a shared project is written as the person's place, its other values in its space`() =
        runTest {
            val world = world()

            world.writes.update(
                world.projects,
                "root",
                "1",
                mapOf("tags" to FieldValue.Choices(listOf("work")), "name" to FieldValue.Text("New")),
                null,
            )

            val sent = world.sent()
            assertEquals(listOf("s1 PATCH /api/items/root", "$MINE $PLACE"), sent.map { it.first })
            assertEquals("""{"areas":["work"]}""", sent.last().second)
            assertTrue("tags" !in sent.first().second)
        }

    @Test fun `clearing the areas of a shared project sends an empty list`() = runTest {
        val world = world()

        world.writes.update(world.projects, "root", "1", mapOf("tags" to null), null)

        assertEquals(listOf("$MINE $PLACE" to """{"areas":[]}"""), world.sent())
    }

    @Test fun `a change of areas only answers the item read before it, and writes nothing without one`() = runTest {
        val areas = mapOf("tags" to FieldValue.Choices(listOf("work")))
        val read = world()

        val answer = read.writes.update(read.projects, "root", "1", areas, null)

        val item = assertIs<RepositoryResult.Content<CollectionItem>>(answer).value
        assertEquals(FieldValue.Text("root"), item.values["name"])
        assertEquals(areas.getValue("tags"), item.values["tags"])

        val unread = world()
        unread.server.failingRequests += "s1 GET /api/items/root"

        assertIs<RepositoryResult.Failure>(unread.writes.update(unread.projects, "root", "1", areas, null))
        assertEquals(emptyList(), unread.sent())
    }

    @Test fun `the areas of a shared project are written over whatever was shown`() = runTest {
        val world = world()
        val shown = mapOf("tags" to FieldValue.Choices(listOf("home")))

        val answer = world.writes.update(
            world.projects,
            "root",
            "stale",
            mapOf("tags" to FieldValue.Choices(listOf("work"))),
            shown,
        )

        assertIs<RepositoryResult.Content<CollectionItem>>(answer)
        assertEquals(listOf("$MINE $PLACE" to """{"areas":["work"]}"""), world.sent())
    }

    @Test fun `while the shared projects cannot be listed nothing that depends on them is written`() = runTest {
        val writes: List<suspend World.() -> RepositoryResult<*>> = listOf(
            { writes.delete("root") },
            { writes.moveProject("root", "mine", null) },
            { writes.update(projects, "other", "1", mapOf("pinned" to FieldValue.Flag(true)), null) },
        )
        writes.forEachIndexed { index, write ->
            val server = ScriptedTenants().apply { this.projects = listOf(Shared("s1", "root")) }
            val world = World(server, server.reads())
            world.projects = server.database(world.reads, "projects")
            server.failingRequests += "$MINE GET /api/spaces"
            server.bodies.clear()

            assertIs<RepositoryResult.Failure>(world.write(), "write $index")
            assertEquals(emptyList(), world.sent(), "write $index")
        }
    }

    @Test fun `a viewer of a shared project still places it and pins it`() = runTest {
        val world = world(role = "viewer")

        world.writes.update(world.projects, "root", "1", mapOf("tags" to FieldValue.Choices(listOf("home"))), null)

        assertEquals(listOf("$MINE $PLACE"), world.sent().map { it.first })
    }

    @Test fun `a pin gets the highest order of all tenants plus one`() = runTest {
        listOf("other", "theirs").forEach { id ->
            val world = world()

            world.writes.update(world.projects, id, "1", mapOf("pinned" to FieldValue.Flag(true)), null)

            val body = world.sent().joinToString { it.second }
            assertTrue("8" in body && "pinnedOrder" in body, "$id sent $body")
        }
    }

    @Test fun `a pin is refused while a shared project cannot say its order`() = runTest {
        val world = world()
        world.server.failing += "s1"

        val pinned = mapOf("pinned" to FieldValue.Flag(true))
        val result = world.writes.update(world.projects, "other", "1", pinned, null)

        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), result)
        assertEquals(emptyList(), world.sent())
    }

    @Test fun `a deletion of a shared root sends nothing and its subproject is deleted in the space`() = runTest {
        val world = world()

        val refused = world.writes.delete("root")

        assertEquals(RepositoryResult.Failure(FailureKind.REJECTED), refused)
        assertEquals(emptyList(), world.sent())
        world.writes.delete("child")
        assertEquals(listOf("s1 DELETE /api/items/child"), world.sent().map { it.first })
    }

    private val account = accountKey(StoredSession("https://s.example", "tok"))

    /** A creation the server answered, whose item the device still calls `made-` and the server's id. */
    private suspend fun OfflineLayer.learn(server: String) {
        val request = ApiRequest(HttpMethod.Post, "/api/databases/d/items")
        val write = QueuedWrite.of("w-$server", request, "made-$server", "2026-12-30T10:00:00Z")
        store.queue.append(account, write)
        store.queue.complete(account, write, server)
    }

    /** What [write] answers and queues while the server is away, with every made id read as the server's. */
    private suspend fun TestScope.offline(
        ids: (String) -> String,
        write: suspend CollectionWrites.((String) -> String) -> RepositoryResult<*>,
    ): Pair<String, List<String>> {
        val layer = OfflineLayer(
            OfflineStore(newTestDirectory(), StandardTestDispatcher(testScheduler)),
            backgroundScope,
        )
        val world = copiedPerson(ownLink = true, offline = layer)
        listOf("root", "child", "boris").forEach { layer.learn(it) }
        world.server.unreachable = true
        val result = world.writes.write(ids)
        val queued = layer.store.queue.state(account)?.writes.orEmpty()
            .map { "${it.space} ${it.method} ${it.path}" }
        return "$result $queued".replace("made-", "") to queued
    }

    @Test fun `a write of an item opened with the id of the device goes as one with the server's`() = runTest {
        val rows = listOf<Pair<String, suspend CollectionWrites.((String) -> String) -> RepositoryResult<*>>>(
            "delete a shared root" to { id -> delete(id("root")) },
            "delete a subproject" to { id -> delete(id("child")) },
            "move a shared root" to { id -> moveProject(id("root"), "mine", null) },
            "move a subproject" to { id -> moveProject(id("child"), null, null) },
            "take off a shared project" to { id -> unlinkEdge(id("boris"), "projects", id("root")) },
        )
        for ((name, write) in rows) {
            val expected = offline({ it }, write)
            assertEquals(expected.first, offline({ "made-$it" }, write).first, name)
        }
        val root = offline({ "made-$it" }) { id -> delete(id("root")) }
        assertEquals(emptyList(), root.second)
    }

    @Test fun `a write after the project moved goes to its new tenant`() = runTest {
        val world = world()
        world.writes.update(world.projects, "child", "1", mapOf("name" to FieldValue.Text("a")), null)
        assertTrue(world.sent().single().first.startsWith("s1 "))
        world.server.bodies.clear()

        world.server.shared.tenants.learn(listOf("child"), Tenant.Personal)
        world.writes.update(world.projects, "child", "1", mapOf("name" to FieldValue.Text("b")), null)

        assertEquals(listOf("$MINE PATCH /api/items/child"), world.sent().map { it.first })
    }

    @Test fun `a link between a file of a space and a personal project is written at the project`() = runTest {
        val world = world()
        world.server.add("s1", Scripted("file", "files", mapOf("name" to "file")))
        world.server.shared.tenants.learn(listOf("file"), Tenant.Space("s1"))
        world.server.bodies.clear()

        world.writes.link("file", "projects", "mine")
        world.writes.unlinkEdge("file", "projects", "mine")

        assertEquals(
            listOf(
                "$MINE PUT /api/items/mine/relations/files/file",
                "$MINE DELETE /api/items/mine/relations/files/file",
            ),
            world.sent().map { it.first },
        )
    }

    @Test fun `a subproject of a space made by hand loses its parent in that space`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            add("hand", Scripted("sub", "projects", mapOf("name" to "sub")))
        }
        val own = Tenant.Space("hand")
        val writes = MergedCollectionWrites(own, { server.shared.writesOf(it) }, server.reads(own), server.shared)

        val outcome = writes.moveProject("sub", null, null)

        assertEquals(RepositoryResult.Content(ProjectMoveOutcome.Moved), outcome)
        assertTrue(server.requests.last().startsWith("hand "), server.requests.toString())
    }

    /** The person `boris` of the person's own, whose copy in `s1` is linked to the shared project `root`. */
    private suspend fun copiedPerson(ownLink: Boolean, offline: OfflineLayer? = null): World {
        val world = world(offline = offline)
        val shared = Ref("root", "projects", space = "s1").takeIf { ownLink }
        val relations = mapOf("projects" to listOfNotNull(Ref("mine", "projects"), shared))
        world.server.add(MINE, Scripted("boris", "people", mapOf("name" to "boris"), relations))
        world.server.copies = listOf(Triple("s1", "boris", "boris-copy"))
        world.server.copyProjects["boris-copy"] = listOf("root")
        val people = world.server.database(world.reads, "people")
        world.reads.query(people, people.openingQuery())
        world.server.bodies.clear()
        return world
    }

    private fun World.removals(): List<String> = sent().map { it.first }.filter { " DELETE " in it }

    @Test fun `removing a shared project on the original removes the copy's link, and an own one with it`() = runTest {
        val copy = "s1 DELETE /api/items/boris-copy/relations/projects/root"
        val own = "$MINE DELETE /api/items/boris/relations/projects/root"
        listOf(false to listOf(copy), true to listOf(copy, own)).forEach { (ownLink, expected) ->
            val world = copiedPerson(ownLink)

            val removed = world.writes.unlinkEdge("boris", "projects", "root")
            val read = world.reads.item("boris", listOf("projects"))

            assertIs<RepositoryResult.Content<Unit>>(removed, "$ownLink")
            assertEquals(expected, world.removals(), "$ownLink")
            val item = assertIs<RepositoryResult.Content<CollectionItem>>(read).value
            val targets = assertIs<FieldValue.Targets>(item.values["projects"]).targets.map { it.id }
            // The fake server keeps the own link it answers, which the real one removes.
            assertEquals(if (ownLink) listOf("mine", "root") else listOf("mine"), targets, "$ownLink")
        }
    }

    @Test fun `a removal the space refuses keeps the own link too`() = runTest {
        val world = copiedPerson(ownLink = true)
        world.server.failingRequests += "s1 DELETE"

        val removed = world.writes.unlinkEdge("boris", "projects", "root")

        assertIs<RepositoryResult.Failure>(removed)
        assertEquals(listOf("s1 DELETE /api/items/boris-copy/relations/projects/root"), world.removals())
    }

    @Test fun `removing one of the person's own projects goes to the personal tenant`() = runTest {
        val world = copiedPerson(ownLink = false)

        world.writes.unlinkEdge("boris", "projects", "mine")

        assertEquals(listOf("$MINE DELETE /api/items/boris/relations/projects/mine"), world.removals())
    }

    @Test fun `the answer of a write on an original names the projects of its copies, each once`() = runTest {
        listOf(false, true).forEach { ownLink ->
            val world = copiedPerson(ownLink)
            val people = world.server.database(world.reads, "people")

            val written = world.writes.update(people, "boris", "1", mapOf("name" to FieldValue.Text("new")))

            val item = assertIs<RepositoryResult.Content<CollectionItem>>(written).value
            val targets = assertIs<FieldValue.Targets>(item.values["projects"]).targets
            val shown = listOf(
                Triple("mine", Tenant.Personal as Tenant, false),
                Triple("root", Tenant.Space("s1"), true),
            )
            assertEquals(shown, targets.map { Triple(it.id, it.tenant, it.shared) }, "$ownLink")
            assertEquals("root", targets.last().title, "$ownLink")
        }
    }

    @Test fun `a read of the copies asked before a removal does not bring the removed link back`() = runTest {
        val world = copiedPerson(ownLink = false)
        val people = world.server.database(world.reads, "people")
        val asked = CompletableDeferred<Unit>()
        val answer = CompletableDeferred<Unit>()
        world.server.beforeAnswer = {
            if (it == "$MINE GET /api/shared-projects/copies") {
                asked.complete(Unit)
                answer.await()
            }
        }
        val listed = async { world.reads.query(people, people.openingQuery()) }
        asked.await()

        world.writes.unlinkEdge("boris", "projects", "root")
        answer.complete(Unit)
        listed.await()
        val read = world.reads.item("boris", listOf("projects"))

        val item = assertIs<RepositoryResult.Content<CollectionItem>>(read).value
        val targets = assertIs<FieldValue.Targets>(item.values["projects"]).targets
        assertEquals(listOf("mine"), targets.map { it.id })
    }
}
