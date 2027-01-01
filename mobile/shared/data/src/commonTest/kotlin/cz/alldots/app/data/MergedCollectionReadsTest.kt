package cz.alldots.app.data

import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionPage
import cz.alldots.app.domain.CollectionQuery
import cz.alldots.app.domain.CollectionScope
import cz.alldots.app.domain.FacetResult
import cz.alldots.app.domain.FacetSelection
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.ProjectMailRef
import cz.alldots.app.domain.QueryAllItems
import cz.alldots.app.domain.RelatedCollection
import cz.alldots.app.domain.RelationTarget
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SortSpec
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlin.time.TestTimeSource

private val BY_NAME = listOf(SortSpec("name", null, false))

private fun <T> RepositoryResult<T>.value(): T = assertIs<RepositoryResult.Content<T>>(this).value

private fun CollectionItem.choices(key: String): List<String> = (values[key] as? FieldValue.Choices)?.keys.orEmpty()

private fun CollectionItem.targetIds(key: String): List<String> =
    (values[key] as? FieldValue.Targets)?.targets?.map { it.id }.orEmpty()

private suspend fun MergedCollectionReads.page(
    server: ScriptedTenants,
    key: String,
    query: CollectionQuery = CollectionQuery(sort = BY_NAME),
): CollectionPage = query(server.database(this, key), query).value()

private fun related(id: String, database: String, vararg targets: Ref) = Scripted(
    id,
    database,
    mapOf("name" to id),
    mapOf((if (database == "files") "projects" else "project") to targets.toList()),
)

private fun CollectionItem.targets(): List<RelationTarget> =
    values.values.filterIsInstance<FieldValue.Targets>().flatMap { it.targets }

private fun CollectionItem.marks(): List<Triple<String, Tenant, Boolean>> =
    targets().map { Triple(it.id, it.tenant, it.shared) }

/** Every page of one item, the second and the later ones included. */
private suspend fun MergedCollectionReads.paged(
    server: ScriptedTenants,
    key: String,
    scope: CollectionScope,
): List<CollectionItem> {
    val items = mutableListOf<CollectionItem>()
    var cursor: String? = null
    do {
        val page = page(server, key, CollectionQuery(scope, sort = BY_NAME, limit = 1, cursor = cursor))
        items += page.items
        cursor = page.nextCursor
    } while (cursor != null)
    return items
}

private fun project(id: String, parent: String? = null, vararg values: Pair<String, Any?>) = Scripted(
    id,
    "projects",
    mapOf("name" to id) + values,
    parent?.let { mapOf("parent" to listOf(Ref(it, "projects"))) }.orEmpty(),
)

private fun item(id: String, database: String, vararg values: Pair<String, Any?>) =
    Scripted(id, database, mapOf("name" to id) + values)

class MergedCollectionReadsTest {
    private suspend fun MergedCollectionReads.all(
        server: ScriptedTenants,
        key: String,
        query: CollectionQuery = CollectionQuery(sort = BY_NAME),
    ): List<CollectionItem> = QueryAllItems(this)(server.database(this, key), query).value()

    @Test fun `a project in a space lists like a personal one and only its tenant differs`() = runTest {
        fun world(shared: Boolean): ScriptedTenants = ScriptedTenants().apply {
            val moved = project("b", "a", "pinned" to true, "tags" to listOf("work"), "status" to "inProgress")
            add(MINE, project("a"))
            if (shared) {
                projects = listOf(Shared("s1", "b", parent = "a", areas = listOf("work")))
                add("s1", project("b", null, "pinned" to true, "status" to "inProgress"))
            } else {
                add(MINE, moved)
            }
            add(MINE, project("c"))
        }
        suspend fun listed(world: ScriptedTenants) = world.reads().all(world, "projects")
        val own = listed(world(shared = false))
        val merged = listed(world(shared = true))

        assertEquals(listOf("a", "b", "c"), merged.map { it.id })
        assertEquals(
            own.map { listOf(it.title(), it.choices("tags"), it.targetIds("parent"), it.values["pinned"]) },
            merged.map { listOf(it.title(), it.choices("tags"), it.targetIds("parent"), it.values["pinned"]) },
        )
        assertEquals(listOf(Tenant.Personal, Tenant.Space("s1"), Tenant.Personal), merged.map { it.tenant })
        assertEquals(listOf(false, true, false), merged.map { it.shared })
    }

    @Test fun `the rows of a shared project's own events and files name its tenant`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "p"))
            add("s1", item("event", "events"), item("file", "files"))
        }
        val own = Tenant.Space("s1")
        listOf("events", "files").forEach { key ->
            val reads = server.reads(own)
            assertEquals(listOf(own), reads.page(server, key).items.map { it.tenant }, key)
        }
    }

    private data class SortCase(
        val name: String,
        val key: String?,
        val descending: Boolean,
        val personal: List<Scripted>,
        val theirs: List<Scripted>,
        val expected: List<String>,
        val systemKey: String? = null,
    )

    @Suppress("LongMethod") // One row of the table per kind of sort.
    @Test fun `tenants are merged in the order of each kind of sort in both directions`() = runTest {
        fun dated(id: String, date: String?) = item(id, "events", "date" to date)
        fun numbered(id: String, value: Int?) = project(id, null, "budget" to value)
        fun status(id: String, value: String?) = project(id, null, "status" to value)
        fun stamped(id: String, created: String, updated: String) =
            item(id, "events").copy(createdAt = created, updatedAt = updated)
        val cases = listOf(
            SortCase(
                "names",
                "name",
                false,
                listOf(item("Cyril", "events"), item("Eva", "events")),
                listOf(item("Dana", "events")),
                listOf("Cyril", "Dana", "Eva"),
            ),
            SortCase(
                "names descending",
                "name",
                true,
                listOf(item("Eva", "events"), item("Cyril", "events")),
                listOf(item("Dana", "events")),
                listOf("Eva", "Dana", "Cyril"),
            ),
            SortCase(
                "dates, missing last",
                "date",
                false,
                listOf(dated("a", "2026-01-01"), dated("c", null)),
                listOf(dated("b", "2026-02-01")),
                listOf("a", "b", "c"),
            ),
            SortCase(
                "dates descending, missing still last",
                "date",
                true,
                listOf(dated("b", "2026-02-01"), dated("c", null)),
                listOf(dated("a", "2026-03-01")),
                listOf("a", "b", "c"),
            ),
            SortCase(
                "equal dates by name",
                "date",
                false,
                listOf(dated("b", "2026-01-01")),
                listOf(dated("a", "2026-01-01")),
                listOf("a", "b"),
            ),
            SortCase(
                "numbers",
                "budget",
                false,
                listOf(numbered("a", 1), numbered("c", null)),
                listOf(numbered("b", 5)),
                listOf("a", "b", "c"),
            ),
            SortCase(
                "options by their order",
                "status",
                true,
                listOf(status("a", "done"), status("c", null)),
                listOf(status("b", "inProgress")),
                listOf("a", "b", "c"),
            ),
            SortCase(
                "creation times",
                null,
                false,
                listOf(stamped("c", "2026-01-01", "2026-05-01"), stamped("a", "2026-03-01", "2026-05-01")),
                listOf(stamped("b", "2026-02-01", "2026-05-01")),
                listOf("c", "b", "a"),
                "createdAt",
            ),
            SortCase(
                "change times, newest first",
                null,
                true,
                listOf(stamped("c", "2026-01-01", "2026-04-03"), stamped("a", "2026-03-01", "2026-04-01")),
                listOf(stamped("b", "2026-02-01", "2026-04-02")),
                listOf("c", "b", "a"),
                "updatedAt",
            ),
            SortCase(
                "an option only a space has is a value",
                "priority",
                false,
                listOf(project("a")),
                listOf(project("b", null, "priority" to "urgent")),
                listOf("b", "a"),
            ),
        )
        cases.forEach { case ->
            val database = case.personal.first().database
            val server = ScriptedTenants().apply {
                projects = listOf(Shared("s1", "root"))
                add(MINE, *case.personal.toTypedArray())
                add("s1", *case.theirs.toTypedArray())
            }
            val query = CollectionQuery(sort = listOf(SortSpec(case.key, case.systemKey, case.descending)))

            val listed = server.reads().all(server, database, query)

            assertEquals(case.expected, listed.map { it.title() }, case.name)
        }
    }

    @Test fun `pages over three tenants give every item once, in order, and end early where a tenant has more`() =
        runTest {
            val server = ScriptedTenants().apply {
                projects = listOf(Shared("s1", "p1"), Shared("s2", "p2"))
                add(MINE, *(listOf("a", "d", "g", "h", "i")).map { item(it, "events") }.toTypedArray())
                add("s1", item("b", "events"), item("e", "events"))
                add("s2", item("c", "events"), item("f", "events"), item("j", "events"), item("k", "events"))
            }
            val reads = server.reads()
            val events = server.database(reads, "events")
            suspend fun read(cursor: String?) =
                reads.query(events, CollectionQuery(sort = BY_NAME, cursor = cursor, limit = 3)).value()

            val pages = mutableListOf(read(null))
            while (pages.last().nextCursor != null) pages += read(pages.last().nextCursor)

            assertEquals(('a'..'k').map { it.toString() }, pages.flatMap { it.items }.map { it.title() })
            assertTrue(pages.all { it.items.size <= 3 })
            server.bodies.clear()
            read(pages.first().nextCursor)
            val again = server.bodies.toList()
            server.bodies.clear()
            read(pages.first().nextCursor)
            assertEquals(again, server.bodies, "a page asked again asks for what was asked before")
        }

    @Test fun `an area filter judges the areas the person gave and sends no tag choice to a space`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(
                Shared("s1", "b", areas = listOf("work")),
                Shared("s2", "c", areas = listOf("home")),
            )
            add(MINE, project("a", null, "tags" to listOf("work")))
            add("s1", project("b"))
            add("s2", project("c"))
        }
        val query = CollectionQuery(sort = BY_NAME, selections = listOf(FacetSelection.OneOf("tags", listOf("work"))))

        val listed = server.reads().all(server, "projects", query)

        assertEquals(listOf("a", "b"), listed.map { it.title() })
        val theirQueries = server.bodies.filter { it.first.startsWith("s") && it.first.endsWith("/query") }
        assertTrue(theirQueries.isNotEmpty())
        assertTrue(theirQueries.none { "work" in it.second }, "a space knows nothing of the areas $theirQueries")
    }

    @Test fun `a relation choice is sent to each tenant as its own id and counted over all`() = runTest {
        fun values(id: String, label: String, count: Int) =
            """{"facets":[{"property":"project","values":[{"value":"$id","label":"$label","count":$count}]}]}"""
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            facets[MINE] = values("mine", "Acme", 2)
            facets["s1"] = values("theirs", "Acme", 3)
        }
        val reads = server.reads()
        val events = server.database(reads, "events")

        val counted = reads.facets(events, CollectionQuery(), listOf("project")).value()

        assertEquals(listOf("mine" to 5), counted.single().values.map { it.value to it.count })
        server.bodies.clear()
        reads.query(
            events,
            CollectionQuery(sort = BY_NAME, selections = listOf(FacetSelection.OneOf("project", listOf("mine")))),
        ).value()
        val asked = server.bodies.filter { it.first.endsWith("/query") }.associate {
            it.first.substringBefore(' ') to it.second
        }
        assertTrue("\"mine\"" in asked.getValue(MINE))
        assertTrue("\"theirs\"" in asked.getValue("s1") && "\"mine\"" !in asked.getValue("s1"))
    }

    @Test fun `the counts of projects ignore a facet's own selection and count the others with it`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "b", areas = listOf("home")))
            facets[MINE] = """{"facets":[{"property":"tags","values":[{"value":"work","label":"Work","count":1}]},""" +
                """{"property":"status","values":[{"value":"done","label":"Done","count":1}]}]}"""
            add("s1", project("b", null, "status" to "done"))
        }
        val reads = server.reads()
        val projects = server.database(reads, "projects")
        suspend fun counts(vararg selections: FacetSelection): Map<String, Map<String?, Int>> =
            reads.facets(projects, CollectionQuery(selections = selections.toList()), listOf("tags", "status"))
                .value<List<FacetResult>>()
                .associate { facet -> facet.propertyKey to facet.values.associate { it.value to it.count } }

        val without = counts()
        val filtered = counts(FacetSelection.OneOf("tags", listOf("work")))

        assertEquals(mapOf<String?, Int>("work" to 1, "home" to 1), without.getValue("tags"))
        assertEquals(mapOf<String?, Int>("done" to 2), without.getValue("status"))
        assertEquals(without.getValue("tags"), filtered.getValue("tags"), "a facet ignores its own selection")
        val done = mapOf<String?, Int>("done" to 1)
        assertEquals(done, filtered.getValue("status"), "a shared project without the area is not counted")
    }

    @Test fun `an option only a space has is shown with its label`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "b"))
            add("s1", project("b", null, "priority" to "urgent"))
        }
        val reads = server.reads()

        reads.all(server, "projects")
        val schema = reads.schema().value()

        val priority = assertNotNull(schema.database("projects")?.property("priority"))
        assertEquals(listOf("high", "urgent"), priority.options.map { it.key })
    }

    @Test fun `fifty shared projects take at most two batches for projects and one for a page of events`() = runTest {
        val server = ScriptedTenants().apply {
            projects = List(50) { Shared("s$it", "p$it") }
            projects.forEach { add(it.space, project(it.id), related("e${it.id}", "events", Ref(it.id, "projects"))) }
            add(MINE, related("mine", "events", Ref("p1", "projects", space = "s1")))
        }
        val reads = server.reads()
        val projects = server.database(reads, "projects")
        val events = server.database(reads, "events")
        // The ids of the spaces' databases are read once, as they are kept by the device.
        reads.query(projects, CollectionQuery(sort = BY_NAME, limit = 100)).value()
        server.batches.clear()

        reads.query(projects, CollectionQuery(sort = BY_NAME, limit = 100)).value()
        assertEquals(1, server.batches.size)
        server.batches.clear()

        val page = reads.query(events, CollectionQuery(sort = BY_NAME, limit = 100)).value()
        assertEquals(1, server.batches.size)
        assertEquals(emptyList(), server.requests.filter { "/api/items/" in it })
        assertTrue(page.items.all { item -> item.targets().single().shared })
    }

    private fun markedWorld(key: String) = ScriptedTenants().apply {
        projects = listOf(Shared("s1", "root", parent = "mine"))
        add(MINE, project("mine"))
        add("s1", project("root"), project("sub", "root"))
        add(
            "s1",
            related("theirs", key, Ref("root", "projects")),
            related("below", key, Ref("sub", "projects")),
            related("both", key, Ref("root", "projects"), Ref("sub", "projects")),
        )
        add(
            MINE,
            related("own", key, Ref("mine", "projects")),
            related("linked", key, Ref("root", "projects", space = "s1")),
        )
    }

    @Test fun `the project a cell names has its mark and tenant in every list and page of it`() = runTest {
        val space = Tenant.Space("s1")
        val root = Triple("root", space as Tenant, true)
        val sub = Triple("sub", space as Tenant, false)
        val shared = mapOf("theirs" to listOf(root), "below" to listOf(sub), "both" to listOf(root, sub))
        val all = shared + mapOf("own" to listOf(Triple("mine", Tenant.Personal, false)), "linked" to listOf(root))
        listOf("events", "tasks", "files").forEach { key ->
            listOf(Tenant.Personal to all, space to shared).forEach { (own, expected) ->
                val server = markedWorld(key)
                // The person's tasks are one list with a shared project's only where they are related to a project.
                val scope = if (key == "tasks" && own == Tenant.Personal) {
                    CollectionScope.Related("project", "mine", includeSubprojects = true)
                } else {
                    CollectionScope.Everything
                }
                val listed = server.reads(own).all(server, key, CollectionQuery(scope, sort = BY_NAME))
                val paged = server.reads(own).paged(server, key, scope)

                assertEquals(expected, listed.associate { it.id to it.marks() }, "$key of $own")
                assertEquals(expected, paged.associate { it.id to it.marks() }, "$key of $own, paged")
                val linked = listed.firstOrNull { it.id == "linked" }
                if (linked != null) assertEquals("root", linked.targets().single().title, key)
                assertEquals(emptyList(), server.requests.filter { "/api/items/" in it }, "$key of $own")
            }
        }
    }

    @Test fun `the parent of a shared project is the person's and the parent of its subproject is shared`() = runTest {
        val space = Tenant.Space("s1")
        listOf(Tenant.Personal, space).forEach { own ->
            val server = ScriptedTenants().apply {
                projects = listOf(Shared("s1", "root", parent = "above"))
                add(MINE, project("above"))
                add("s1", project("root"), project("sub", "root"))
            }

            val listed = server.reads(own).all(server, "projects").associate { it.id to it.marks() }

            assertEquals(listOf(Triple("above", Tenant.Personal as Tenant, false)), listed["root"], "$own")
            assertEquals(listOf(Triple("root", space as Tenant, true)), listed["sub"], "$own")
        }
    }

    @Test fun `a shared project that does not answer leaves the marks of the other rows`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "b", name = "Garden"), Shared("s2", "c", name = "Roof"))
            add(MINE, related("mine", "events", Ref("b", "projects", space = "s1")))
            add("s1", related("garden", "events", Ref("b", "projects")))
            add("s2", related("roof", "events", Ref("c", "projects")))
        }
        val reads = server.reads()
        reads.page(server, "events")
        server.failing += "s2"

        val page = reads.page(server, "events")

        assertEquals(listOf("Roof"), page.unavailableProjects)
        val marked = listOf(Triple("b", Tenant.Space("s1") as Tenant, true))
        assertEquals(mapOf("garden" to marked, "mine" to marked), page.items.associate { it.id to it.marks() })
    }

    @Test fun `without a shared project the cells are what they were`() = runTest {
        val server = ScriptedTenants().apply {
            add(MINE, related("event", "events", Ref("project", "projects")))
        }

        val listed = server.reads().page(server, "events").items

        assertEquals(listOf(listOf(Triple("project", Tenant.Personal as Tenant, false))), listed.map { it.marks() })
    }

    @Test fun `the parents of fifty shared projects are read from the page or in one batch`() = runTest {
        listOf(true, false).forEach { onThePage ->
            val server = ScriptedTenants().apply {
                projects = List(50) { Shared("s$it", "p$it", parent = "above$it") }
                projects.forEach { add(it.space, project(it.id)) }
                if (onThePage) repeat(50) { add(MINE, project("above$it")) }
            }
            val reads = server.reads()
            val database = server.database(reads, "projects")
            // A page of one item of each tenant does not bring the parents.
            val query = CollectionQuery(sort = BY_NAME, limit = if (onThePage) 100 else 1)
            if (!onThePage) repeat(50) { server.add(MINE, project("above$it")) }
            reads.query(database, query).value()
            server.batches.clear()
            server.requests.clear()

            val page = reads.query(database, query).value()

            assertEquals(listOf(51), server.batches, "$onThePage")
            assertEquals(emptyList(), server.requests.filter { "/api/items/" in it }, "$onThePage")
            val extra = server.requests.count { it == "$MINE POST /api/databases/$MINE-projects/query" } - 1
            assertEquals(if (onThePage) 0 else 1, extra, server.requests.toString())
            if (onThePage) {
                val root = page.items.single { it.id == "p7" }
                assertEquals(listOf("above7"), root.targetIds("parent"))
            }
        }
    }

    @Test fun `parents inside spaces are read once for all the roots below them`() = runTest {
        val server = ScriptedTenants().apply {
            projects = List(50) { Shared("s$it", "p$it", parent = "inner$it") }
            projects.forEach { add(it.space, project(it.id)) }
        }
        val reads = server.reads()
        val database = server.database(reads, "projects")
        val query = CollectionQuery(sort = BY_NAME, limit = 100)
        reads.query(database, query).value()
        server.batches.clear()
        server.requests.clear()

        reads.query(database, query).value()

        // No space is known to hold them, so the person's projects are read once more, and nothing one by one.
        assertEquals(listOf(51), server.batches)
        assertEquals(emptyList(), server.requests.filter { "/api/items/" in it })
        assertEquals(2, server.requests.count { it == "$MINE POST /api/databases/$MINE-projects/query" })
    }

    @Test fun `a tenant that fails is named and the rest is shown, a failed personal read fails`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "b", name = "Garden"), Shared("s2", "c", name = "Roof"))
            add(MINE, project("a"))
            add("s1", project("b"))
            add("s2", project("c"))
        }
        val reads = server.reads()
        val database: CollectionDatabase = server.database(reads, "projects")
        val query = CollectionQuery(sort = BY_NAME)
        reads.query(database, query).value()

        server.failing += "s2"
        val page = reads.query(database, query).value()

        assertEquals(listOf("a", "b"), page.items.map { it.title() })
        assertEquals(listOf("Roof"), page.unavailableProjects)
        server.failing += MINE
        assertIs<RepositoryResult.Failure>(reads.query(database, query))
    }

    @Test fun `the related counts of a personal project hold what a shared project below it has`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "child", parent = "a"))
            add(MINE, project("a"))
            related[MINE] = mapOf("events" to 2)
            related["s1"] = mapOf("events" to 3)
        }
        val reads = server.reads()
        server.database(reads, "projects")

        val rows: List<RelatedCollection> = reads.related("a", includeSubprojects = true).value()

        assertEquals(listOf("personal-events" to 5), rows.map { it.databaseId to it.count })
    }

    @Test fun `mail of a shared project below is a row of its own, and a copied item has none`() = runTest {
        fun world(copied: Boolean) = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "child", name = "Garden", parent = "a"))
            add(MINE, project("a"))
            related[MINE] = linkedMapOf("threads" to 2, "events" to 1)
            related["s1"] = mapOf("threads" to 3)
            if (copied) copies = listOf(Triple("s1", "a", "child"))
        }
        suspend fun rows(world: ScriptedTenants): List<RelatedCollection> {
            val reads = world.reads()
            world.database(reads, "projects")
            return reads.related("a", includeSubprojects = true).value()
        }

        val split = rows(world(copied = false)).map { it.count to it.projectMail }
        val merged = rows(world(copied = true)).map { it.count to it.projectMail }

        assertEquals(listOf(2 to null, 3 to ProjectMailRef("s1", "child", "Garden"), 1 to null), split)
        assertEquals(listOf(5 to null, 1 to null), merged)
    }

    @Test fun `people, companies and files list the same before and after a project with some of them is shared`() =
        runTest {
            val everyone = listOf("Ada", "Bob")
            fun world(shared: Boolean) = ScriptedTenants().apply {
                listOf("people", "companies", "files").forEach { key ->
                    add(MINE, *everyone.map { item("$key-$it", key) }.toTypedArray())
                    if (shared) {
                        add("s1", item("copy-$key-Ada", key), item("$key-Zed", key))
                    }
                }
                if (shared) {
                    projects = listOf(Shared("s1", "root"))
                    copies = listOf("people", "companies", "files")
                        .map { Triple("s1", "$it-Ada", "copy-$it-Ada") }
                }
            }
            listOf("people", "companies", "files").forEach { key ->
                val before = world(shared = false).let { it.reads().all(it, key) }.map { it.id }
                val after = world(shared = true).let { it.reads().all(it, key) }.map { it.id }

                assertEquals(before, after - "$key-Zed", key)
                assertTrue("$key-Zed" in after, "a person added by another member is in $key")
            }
        }

    @Test fun `the page of a person with a copy lists what its copies are tied to`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            copies = listOf(Triple("s1", "ada", "ada-copy"))
            add(MINE, item("mine", "tasks"))
            add("s1", item("theirs", "tasks"))
        }
        val reads = server.reads()
        val tasks = server.database(reads, "tasks")
        val query = CollectionQuery(sort = BY_NAME, scope = CollectionScope.Related("people", "ada"))

        val listed = reads.query(tasks, query).value()

        assertEquals(listOf("mine", "theirs"), listed.items.map { it.title() })
        val theirs = server.bodies.single { it.first.startsWith("s1") && it.first.endsWith("/query") }.second
        assertTrue("ada-copy" in theirs)
    }

    @Test fun `a personal item's link to a task of a shared project has its title and opens there`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            add(
                MINE,
                Scripted(
                    "diary",
                    "tasks",
                    mapOf("name" to "diary"),
                    mapOf("blockedBy" to listOf(Ref("their-task", "tasks", space = "s1"))),
                ),
            )
            add("s1", item("their-task", "tasks"))
        }

        val read = server.reads().item("diary", listOf("blockedBy")).value()

        val target = assertIs<FieldValue.Targets>(read.values["blockedBy"]).targets.single()
        assertEquals("their-task" to Tenant.Space("s1"), target.title to target.tenant)
    }

    @Test fun `an item of a list of several tenants is read in its own, as undo reads it`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            add("s1", project("root"), project("child", "root"))
        }
        val reads = server.reads()
        val projects = server.database(reads, "projects")
        reads.page(server, "projects")

        val read = reads.item("child", emptyList()).value()

        assertEquals(Tenant.Space("s1") to projects.id, read.tenant to read.databaseId)
        assertEquals("1", read.version)
    }

    @Test fun `a relation choice only one tenant has still counts the facet of the others`() = runTest {
        fun values(id: String, label: String) =
            """{"facets":[{"property":"project","values":[{"value":"$id","label":"$label","count":1}]}]}"""
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            facets[MINE] = values("only", "Mine only")
            facets["s1"] = values("theirs", "Theirs only")
        }
        val reads = server.reads()
        val events = server.database(reads, "events")
        reads.facets(events, CollectionQuery(), listOf("project")).value()

        val filtered = reads.facets(
            events,
            CollectionQuery(selections = listOf(FacetSelection.OneOf("project", listOf("only")))),
            listOf("project"),
        ).value()

        assertEquals(listOf("only", "theirs"), filtered.single().values.map { it.value })
    }

    @Test fun `a narrower count of a relation forgets no tenant's id of a choice`() = runTest {
        fun values(id: String) =
            """{"facets":[{"property":"project","values":[{"value":"$id","label":"Acme","count":1}]}]}"""
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            facets[MINE] = values("mine")
            facets["s1"] = values("theirs")
        }
        val reads = server.reads()
        val events = server.database(reads, "events")
        reads.facets(events, CollectionQuery(), listOf("project")).value()
        server.facets["s1"] = """{"facets":[]}"""
        reads.facets(events, CollectionQuery(), listOf("project")).value()
        server.bodies.clear()

        reads.query(
            events,
            CollectionQuery(selections = listOf(FacetSelection.OneOf("project", listOf("mine")))),
        ).value()

        assertTrue("\"theirs\"" in server.bodies.single { it.first.startsWith("s1 ") }.second)
    }

    @Test fun `a date preset is sent to every tenant as it is`() = runTest {
        val server = ScriptedTenants().apply { projects = listOf(Shared("s1", "root")) }
        val reads = server.reads()

        reads.page(server, "events", CollectionQuery(selections = listOf(FacetSelection.DatePreset("date", "next7"))))

        val asked = server.bodies.filter { it.first.endsWith("/query") }
        assertEquals(2, asked.size)
        assertTrue(asked.all { "next7" in it.second })
    }

    @Test fun `pages read once are read again with the server out of reach`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val layer = OfflineLayer(OfflineStore(newTestDirectory(), dispatcher), backgroundScope, TestTimeSource())
        val server = ScriptedTenants(layer).apply {
            projects = listOf(Shared("s1", "root", name = "Garden"))
            add(MINE, item("a", "events"), item("c", "events"))
            add("s1", item("b", "events"), item("d", "events"))
        }
        val reads = server.reads()
        val events = server.database(reads, "events")
        suspend fun pages(): Pair<List<List<String>>, List<String>> {
            val found = mutableListOf<List<String>>()
            val unavailable = mutableListOf<String>()
            var cursor: String? = null
            do {
                val page = reads.query(events, CollectionQuery(sort = BY_NAME, limit = 3, cursor = cursor)).value()
                found += page.items.map { it.title() }
                unavailable += page.unavailableProjects
                cursor = page.nextCursor
            } while (cursor != null)
            return found to unavailable
        }
        val first = pages()

        server.unreachable = true

        assertEquals(first, pages())
        assertEquals(listOf("a", "b", "c", "d") to emptyList<String>(), first.first.flatten() to first.second)
    }

    @Test fun `a space's database ids come from its kept schema when the server is out of reach`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val layer = OfflineLayer(OfflineStore(newTestDirectory(), dispatcher), backgroundScope, TestTimeSource())
        val server = ScriptedTenants(layer)
        val space = server.apiOf(Tenant.Space("s1"))
        HttpCollectionReads(space).schema().value()
        server.unreachable = true

        assertEquals(server.databaseId("s1", "tasks"), ItemsApi(space).databaseId("tasks").value())
    }
}

/** What a list and a page show of the projects an original has through its copies, and of tasks and transcripts. */
class MergedCopyProjectsReadsTest {

    /** `boris` has copies in the shared projects `flat` and `roof`, `alone` one linked to none, per [key]. */
    private fun copiedWorld(key: String, copiesOfAlone: Int = 1) = ScriptedTenants().apply {
        projects = listOf(Shared("s1", "flat", name = "Flat"), Shared("s2", "roof", name = "Roof"))
        val own = mapOf("projects" to listOf(Ref("mine", "projects")))
        add(MINE, item("alone", key), Scripted("boris", key, mapOf("name" to "boris"), own))
        fun linked(id: String, name: String, project: String) =
            Scripted(id, key, mapOf("name" to name), mapOf("projects" to listOf(Ref(project, "projects"))))
        add("s1", linked("boris-1", "boris", "flat"), linked("zed", "zed", "flat"))
        add("s2", linked("boris-2", "boris", "roof"))
        val alone = (1..copiesOfAlone).map { Triple("s1", "alone", "alone-$it") }
        copies = listOf(Triple("s1", "boris", "boris-1"), Triple("s2", "boris", "boris-2")) + alone
        copyProjects["boris-1"] = listOf("flat")
        copyProjects["boris-2"] = listOf("roof")
    }

    private val copied = listOf("people", "companies", "files", "healthRecords")

    private fun everything(server: CollectionDatabase) = server.openingQuery().copy(sort = BY_NAME)

    @Test fun `an original shows the projects of its copies among its own, marked and of their spaces`() = runTest {
        copied.forEach { key ->
            val server = copiedWorld(key)
            val reads = server.reads()
            val database = server.database(reads, key)

            val items = reads.query(database, everything(database)).value().items.associateBy { it.id }

            val shown = listOf(
                Triple("mine", Tenant.Personal as Tenant, false),
                Triple("flat", Tenant.Space("s1"), true),
                Triple("roof", Tenant.Space("s2"), true),
            )
            assertEquals(shown, items.getValue("boris").marks(), key)
            assertEquals(emptyList(), items.getValue("alone").marks(), key)
        }
    }

    @Test fun `a kept answer on copies without projects names none and fails nothing`() = runTest {
        val server = copiedWorld("people").apply { copyProjects.clear() }
        val reads = server.reads()
        val people = server.database(reads, "people")

        val items = reads.query(people, everything(people)).value().items.associateBy { it.id }

        assertEquals(listOf("mine"), items.getValue("boris").marks().map { it.first })
    }

    @Test fun `the requests of a list are as many for one copy as for thirty`() = runTest {
        suspend fun requests(copies: Int): Int {
            val server = copiedWorld("people", copies)
            val reads = server.reads()
            val people = server.database(reads, "people")
            server.requests.clear()
            reads.query(people, everything(people)).value()
            return server.requests.size
        }

        assertEquals(requests(1), requests(30))
    }

    @Test fun `narrowed by a shared project the person stands once, and the facet counts one`() = runTest {
        copied.forEach { key ->
            val server = copiedWorld(key)
            val reads = server.reads()
            val database = server.database(reads, key)
            val all = everything(database)
            val facet = reads.facets(database, all, listOf("projects")).value().single()
            // The original, by its copy, and the member added to the project.
            assertEquals(2, facet.values.single { it.value == "flat" }.count, key)
            val chosen = all.copy(selections = listOf(FacetSelection.OneOf("projects", listOf("flat"))))
            server.bodies.clear()
            server.items[MINE] = mutableListOf()
            server.items["s2"] = mutableListOf()

            val listed = reads.query(database, chosen).value()
            val counted = reads.facets(database, chosen, listOf("projects")).value().single()

            assertEquals(listOf("boris", "zed"), listed.items.map { it.title() }, key)
            assertEquals(2, counted.values.single { it.value == "flat" }.count, key)
            assertEquals(emptyList(), server.bodies.filter { it.first.startsWith(MINE) && "flat" in it.second }, key)
        }
    }

    @Test fun `narrowed by a personal project the other's items are not there`() = runTest {
        val server = copiedWorld("people")
        val reads = server.reads()
        val people = server.database(reads, "people")
        server.facets[MINE] =
            """{"facets":[{"property":"projects","values":[{"value":"mine","label":"Mine","count":1}]}]}"""
        reads.facets(people, everything(people), listOf("projects")).value()
        server.items[MINE] = mutableListOf(item("boris", "people"))
        server.bodies.clear()

        val chosen = everything(people).copy(selections = listOf(FacetSelection.OneOf("projects", listOf("mine"))))
        val listed = reads.query(people, chosen).value()

        assertEquals(listOf("boris"), listed.items.map { it.title() })
        assertEquals(emptyList(), server.bodies.filter { it.first.startsWith("s") && it.first.endsWith("/query") })
    }

    @Test fun `the page of an original names the project of its copy`() = runTest {
        val server = copiedWorld("people")
        val reads = server.reads()
        val people = server.database(reads, "people")
        reads.query(people, everything(people)).value()

        val read = reads.item("boris", listOf("projects")).value()

        assertEquals(listOf("mine", "flat", "roof"), read.targetIds("projects"))
    }

    @Test fun `the tasks and transcripts of every shared project stand once with their tenant, page by page`() =
        runTest {
            listOf("tasks", "transcripts").forEach { key ->
                val server = ScriptedTenants().apply {
                    projects = listOf(Shared("s1", "flat", name = "Flat"), Shared("s2", "roof", name = "Roof"))
                    add(MINE, item("a", key), item("d", key))
                    add("s1", item("b", key, "assignees" to listOf("somebody")))
                    add("s2", item("c", key))
                    facets[MINE] = """{"facets":[{"property":"name","values":[{"value":"x","count":2}]}]}"""
                    facets["s1"] = """{"facets":[{"property":"name","values":[{"value":"x","count":1}]}]}"""
                    facets["s2"] = """{"facets":[{"property":"name","values":[{"value":"x","count":1}]}]}"""
                }
                val reads = server.reads()
                val database = server.database(reads, key)

                val listed = reads.paged(server, key, CollectionScope.Everything)
                val counted = reads.facets(database, CollectionQuery(), listOf("name")).value().single()

                assertEquals(listOf("a", "b", "c", "d"), listed.map { it.id }, key)
                val tenants = listOf(Tenant.Personal, Tenant.Space("s1"), Tenant.Space("s2"), Tenant.Personal)
                assertEquals(tenants, listed.map { it.tenant }, key)
                assertEquals(4, counted.values.single().count, key)
                server.failing += "s2"
                val page = reads.page(server, key)
                assertEquals(listOf("Roof"), page.unavailableProjects, key)
                assertEquals(listOf("a", "b", "d"), page.items.map { it.id }, key)
            }
        }

    @Test fun `without a shared project tasks and transcripts are read as before`() = runTest {
        listOf("tasks", "transcripts").forEach { key ->
            val server = ScriptedTenants().apply { add(MINE, item("a", key)) }
            val reads = server.reads()
            server.database(reads, key)
            server.requests.clear()

            reads.page(server, key)

            val asked = listOf("$MINE GET /api/spaces", "$MINE POST /api/databases/$MINE-$key/query")
            assertEquals(asked, server.requests, key)
        }
    }
}

class MergedSubprojectPageTest {
    /** A shared project `a` with a subproject `sub` shared on its own, placed under [place]; none for `null`. */
    private fun sharedWithin(place: String?) = ScriptedTenants().apply {
        projects = listOfNotNull(Shared("s1", "a"), place?.let { Shared("s2", "sub", name = "Garden", parent = it) })
        add("s1", project("a"), project("inner", "a"))
        add("s2", project("sub"))
        listOf("s1" to "own", "s2" to "below").forEach { (tenant, name) ->
            add(tenant, item("$name-task", "tasks"), item("$name-event", "events"), item("$name-file", "files"))
        }
        related["s1"] = linkedMapOf("tasks" to 1, "events" to 1, "files" to 1, "threads" to 1)
        related["s2"] = linkedMapOf("tasks" to 2, "events" to 2, "files" to 2, "threads" to 2)
        facets["s1"] = """{"facets":[{"property":"date","values":[{"value":"day","label":"Day","count":1}]}]}"""
        facets["s2"] = """{"facets":[{"property":"date","values":[{"value":"day","label":"Day","count":2}]}]}"""
    }

    private data class Page(
        val counts: List<Pair<String?, Int>>,
        val mail: List<ProjectMailRef>,
        val lists: List<List<String>>,
        val facets: List<List<Int>>,
    )

    /** What the page of the project `a`, read in its space, counts and lists. */
    private suspend fun ScriptedTenants.pageOfA(includeSubprojects: Boolean): Page {
        val reads = reads(Tenant.Space("s1"))
        val rows = reads.related("a", includeSubprojects).value()
        val databases = listOf("tasks" to "project", "events" to "project", "files" to "projects")
        val scoped = databases.map { (key, relation) ->
            database(reads, key) to CollectionScope.Related(relation, "a", includeSubprojects)
        }
        return Page(
            rows.map { it.databaseKey to it.count },
            rows.mapNotNull { it.projectMail },
            scoped.map { (database, scope) ->
                reads.query(database, CollectionQuery(scope, sort = BY_NAME)).value().items.map { it.id }.sorted()
            },
            scoped.map { (database, scope) ->
                reads.facets(database, CollectionQuery(scope), listOf("date")).value()
                    .single().values.map { it.count }
            },
        )
    }

    @Test fun `the page of a shared project holds what a subproject shared on its own has`() = runTest {
        // Placed right under the project, and under a subproject of it that stayed in its space.
        listOf("a", "inner").forEach { place ->
            val page = sharedWithin(place).pageOfA(includeSubprojects = true)

            assertEquals(
                listOf("tasks" to 3, "events" to 3, "files" to 3, "threads" to 1, "threads" to 2),
                page.counts,
                place,
            )
            assertEquals(listOf(ProjectMailRef("s2", "sub", "Garden")), page.mail, place)
            assertEquals(
                listOf("task", "event", "file").map { listOf("below-$it", "own-$it") },
                page.lists,
                place,
            )
            assertEquals(List(3) { listOf(3) }, page.facets, place)
        }
    }

    @Test fun `only this project leaves a subproject shared on its own out`() = runTest {
        val server = sharedWithin("a")

        val page = server.pageOfA(includeSubprojects = false)

        assertEquals(listOf("tasks" to 1, "events" to 1, "files" to 1, "threads" to 1), page.counts)
        assertEquals(listOf("task", "event", "file").map { listOf("own-$it") }, page.lists)
        assertEquals(List(3) { listOf(1) }, page.facets)
        assertEquals(emptyList(), server.requests.filter { it.startsWith("s2 ") })
    }

    @Test fun `without a shared project placed under another the page asks its own space alone`() = runTest {
        // None at all, one with no place, and one the person has no place row of.
        val alone = sharedWithin(null)
        val placeless = sharedWithin(null).apply { projects = projects + Shared("s2", "sub") }
        val unplaced = sharedWithin("a").apply { unplaced += "sub" }
        listOf(alone, placeless, unplaced).forEach { server ->
            val page = server.pageOfA(includeSubprojects = true)

            assertEquals(listOf("tasks" to 1, "events" to 1, "files" to 1, "threads" to 1), page.counts)
            val others = server.requests.filter { it.startsWith("s2 ") || it.startsWith("$MINE POST") }
            assertEquals(emptyList(), others)
            assertEquals(0, server.requests.count { it == "s1 POST /api/databases/s1-projects/query" })
        }
    }

    @Test fun `a shared project placed under a personal project reads nothing of the personal tenant`() = runTest {
        val server = sharedWithin("elsewhere")

        val page = server.pageOfA(includeSubprojects = true)

        assertEquals(listOf("tasks" to 1, "events" to 1, "files" to 1, "threads" to 1), page.counts)
        assertEquals(emptyList(), server.requests.filter { it.startsWith("s2 ") || it.startsWith("$MINE POST") })
    }

    @Test fun `a failed read of the page's own space fails the list and the facets`() = runTest {
        val server = sharedWithin("a")
        val reads = server.reads(Tenant.Space("s1"))
        val tasks = server.database(reads, "tasks")
        val query = CollectionQuery(CollectionScope.Related("project", "a", true), sort = BY_NAME)
        server.failingRequests += "s1 POST /api/databases/s1-tasks/"

        assertIs<RepositoryResult.Failure>(reads.query(tasks, query))
        assertIs<RepositoryResult.Failure>(reads.facets(tasks, query, listOf("date")))
    }

    @Test fun `a failed subproject shared on its own is left out and named`() = runTest {
        val server = sharedWithin("a")
        val reads = server.reads(Tenant.Space("s1"))
        val tasks = server.database(reads, "tasks")
        val query = CollectionQuery(CollectionScope.Related("project", "a", true), sort = BY_NAME)
        server.failingRequests += "s2 POST /api/databases/s2-tasks/"

        val page = reads.query(tasks, query).value()
        val facets = reads.facets(tasks, query, listOf("date")).value()

        assertEquals(listOf("own-task"), page.items.map { it.id })
        assertEquals(listOf("Garden"), page.unavailableProjects)
        assertEquals(listOf(1), facets.single().values.map { it.count })
    }

    @Test fun `the own space's counts are still required where a choice is only a subproject's`() = runTest {
        fun values(id: String) =
            """{"facets":[{"property":"project","values":[{"value":"$id","label":"$id","count":1}]}]}"""
        val server = sharedWithin("a").apply {
            facets["s1"] = values("theirs")
            facets["s2"] = values("only")
        }
        val reads = server.reads(Tenant.Space("s1"))
        val events = server.database(reads, "events")
        val scope = CollectionScope.Related("project", "a", true)
        reads.facets(events, CollectionQuery(scope), listOf("project")).value()
        server.failingRequests += "s1 POST /api/databases/s1-events/facets"

        val chosen = listOf(FacetSelection.OneOf("project", listOf("only")))
        val counted = reads.facets(events, CollectionQuery(scope, selections = chosen), listOf("project"))

        assertIs<RepositoryResult.Failure>(counted)
    }
}

/** How a list and a page name the shared projects an item of the person's own is linked to by a link of its own. */
class MergedOwnLinkReadsTest {
    private val space = Tenant.Space("s1") as Tenant
    private val kinds = listOf("people", "companies", "files", "healthRecords")

    private fun CollectionItem.projects(): List<RelationTarget> =
        (values["projects"] as? FieldValue.Targets)?.targets.orEmpty()

    private fun CollectionItem.shownProjects(): List<Pair<String, Pair<Tenant, Boolean>>> =
        projects().map { it.title to (it.tenant to it.shared) }

    private fun linked(id: String, kind: String, vararg targets: String) = Scripted(
        id,
        kind,
        mapOf("name" to id),
        mapOf("projects" to targets.map { Ref(it, "projects", space = "s1") }),
    )

    /** `boris` of the person's own, with a link of its own to `flat`, a copy in it, both or neither. */
    private fun world(kind: String, ownLink: Boolean, copy: Boolean) = ScriptedTenants().apply {
        projects = listOf(Shared("s1", "flat"))
        add(MINE, linked("boris", kind, *listOfNotNull("flat".takeIf { ownLink }).toTypedArray()))
        add("s1", project("flat"), project("sub", "flat"))
        if (copy) {
            add("s1", Scripted("boris-copy", kind, mapOf("name" to "boris")))
            copies = listOf(Triple("s1", "boris", "boris-copy"))
            copyProjects["boris-copy"] = listOf("flat")
        }
    }

    private suspend fun ScriptedTenants.listed(
        kind: String,
        scope: CollectionScope = CollectionScope.Everything,
        selections: List<FacetSelection> = emptyList(),
    ): List<CollectionItem> {
        val reads = reads()
        val database = database(reads, kind)
        val query = database.openingQuery().copy(scope = scope, sort = BY_NAME, selections = selections)
        return reads.query(database, query).value().items
    }

    @Test fun `the list and the page name the shared project of an original once, however it is linked`() = runTest {
        data class Case(val kind: String, val ownLink: Boolean, val copy: Boolean)
        val cases = kinds.flatMap { kind ->
            listOf(true, false).flatMap { link -> listOf(true, false).map { Case(kind, link, it) } }
        }
        val failed = cases.flatMap { case ->
            val expected = if (case.ownLink || case.copy) listOf("flat" to (space to true)) else emptyList()
            val server = world(case.kind, case.ownLink, case.copy)
            val list = server.listed(case.kind).single { it.id == "boris" }.shownProjects()
            val page = world(case.kind, case.ownLink, case.copy).reads().item("boris", listOf("projects")).value()
            listOf("list" to list, "page" to page.shownProjects())
                .filter { it.second != expected }
                .map { "$case ${it.first}: ${it.second}" }
        }

        assertEquals(emptyList(), failed)
    }

    @Test fun `narrowed and related lists name the project of an original linked both ways once`() = runTest {
        val expected = listOf("flat" to (space to true))
        kinds.forEach { kind ->
            val narrowed = world(kind, ownLink = true, copy = true)
                .listed(kind, selections = listOf(FacetSelection.OneOf("projects", listOf("flat"))))
            val related = world(kind, ownLink = true, copy = true)
                .listed(kind, CollectionScope.Related("files", "mine", includeSubprojects = false))

            listOf(narrowed, related).forEach { items ->
                assertEquals(listOf(expected), items.map { it.shownProjects() }, "$kind $items")
            }
        }
    }

    @Test fun `a subproject is named by the answer on copies, else by its space, once for all items`() = runTest {
        listOf(true, false).forEach { copied ->
            val server = world("people", ownLink = false, copy = false).apply {
                items[MINE] = (1..10).map { linked("p$it", "people", "sub") }.toMutableList()
                items["s1"] = mutableListOf(project("flat"), Scripted("sub", "projects", mapOf("name" to "Sub")))
                if (copied) {
                    copies = listOf(Triple("s1", "other", "other-copy"))
                    copyProjects["other-copy"] = listOf("sub")
                }
            }

            val listed = server.listed("people").filter { it.tenant == Tenant.Personal }

            val name = if (copied) "sub" else "Sub"
            assertEquals(List(10) { listOf(name to (space to false)) }, listed.map { it.shownProjects() }, "$copied")
            val color = if (copied) "#123456" else null
            assertEquals(setOf(color), listed.flatMap { it.projects() }.map { it.color }.toSet())
            val reads = server.requests.count { it == "s1 GET /api/items/sub" }
            assertEquals(if (copied) 0 else 1, reads)
        }
    }

    @Test fun `an item of a database without a key has its subproject named from its space`() = runTest {
        val server = world("people", ownLink = false, copy = false).apply {
            items["s1"] = mutableListOf(project("flat"), Scripted("sub", "projects", mapOf("name" to "Sub")))
            val targets = mapOf("project" to listOf(Ref("sub", "projects", space = "s1")))
            add(MINE, Scripted("idea", "custom", mapOf("name" to "idea"), targets))
        }
        val reads = server.reads()
        val schema = reads.schema().value()
        val custom = schema.databases.single { it.key == null }

        val listed = reads.query(custom, CollectionQuery(sort = BY_NAME)).value().items.single()
        val page = reads.item("idea", listOf("project")).value()

        listOf(listed, page).forEach { item ->
            val target = assertIs<FieldValue.Targets>(item.values["project"]).targets.single()
            assertEquals("Sub", target.title)
        }
    }

    @Test fun `the page of an event takes the color of its shared project from the answer on copies`() = runTest {
        val server = world("people", ownLink = false, copy = true).apply {
            val targets = mapOf("project" to listOf(Ref("flat", "projects", space = "s1")))
            add(MINE, Scripted("party", "events", mapOf("name" to "party"), targets))
        }

        val page = server.reads().item("party", listOf("project")).value()

        val target = assertIs<FieldValue.Targets>(page.values["project"]).targets.single()
        assertEquals("flat" to "#123456", target.title to target.color)
    }

    @Test fun `a list with links to shared roots sends as many requests as one without them`() = runTest {
        (kinds + "events").forEach { kind ->
            val key = if (kind == "events") "project" else "projects"
            suspend fun requests(targets: List<Ref>): List<String> {
                val server = world("people", ownLink = false, copy = false)
                server.items[MINE] = mutableListOf(Scripted("a", kind, mapOf("name" to "a"), mapOf(key to targets)))
                val reads = server.reads()
                val database = server.database(reads, kind)
                server.requests.clear()
                val query = database.openingQuery().copy(sort = BY_NAME)
                reads.query(database, query).value()
                return server.requests.sorted()
            }

            assertEquals(requests(emptyList()), requests(listOf(Ref("flat", "projects", space = "s1"))), kind)
        }
    }

    @Test fun `a target the space has no more or does not answer for is left out, the item stays`() = runTest {
        val server = world("people", ownLink = false, copy = false).apply {
            items[MINE] = mutableListOf(linked("boris", "people", "gone", "broken", "flat"))
            add("s1", project("broken"))
            failingRequests += "s1 GET /api/items/broken"
        }

        val listed = server.listed("people").single()
        val page = server.reads().item("boris", listOf("projects")).value()

        assertEquals("boris", listed.title())
        assertEquals(listOf("flat"), listed.projects().map { it.id })
        assertEquals(listOf("flat"), page.projects().map { it.id })
    }
}
