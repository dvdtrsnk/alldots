package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionQuery
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionScope
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.FacetSelection
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.LoadOverview
import cz.alldots.app.domain.LoadProjectContext
import cz.alldots.app.domain.PersonalLink
import cz.alldots.app.domain.PersonalLinks
import cz.alldots.app.domain.PlaceChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SortSpec
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.TestTimeSource

private val NAMED = listOf(SortSpec("name", null, false))

private fun <T> RepositoryResult<T>.content(): T = assertIs<RepositoryResult.Content<T>>(this).value

/** The merged lists, writes and reads where a tenant changes, fails or answers more than one page. */
@OptIn(ExperimentalAtomicApi::class)
class SharedMergeEdgeTest {
    private fun row(id: String, database: String = "projects", parent: String? = null) = Scripted(
        id,
        database,
        mapOf("name" to id),
        parent?.let { mapOf("parent" to listOf(Ref(it, "projects"))) }.orEmpty(),
    )

    private fun TestScope.layer() = OfflineLayer(
        OfflineStore(newTestDirectory(), StandardTestDispatcher(testScheduler)),
        backgroundScope,
        TestTimeSource(),
    )

    private fun writes(server: ScriptedTenants, reads: MergedCollectionReads): CollectionWrites =
        MergedCollectionWrites(Tenant.Personal, { server.shared.writesOf(it) }, reads, server.shared)

    @Test fun `a list paged as merged goes on where the shared projects are gone`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            add(MINE, row("a", "events"), row("c", "events"))
            add("s1", row("b", "events"))
        }
        val reads = server.reads()
        val events = server.database(reads, "events")
        val first = reads.query(events, CollectionQuery(sort = NAMED, limit = 1)).content()
        server.projects = emptyList()

        val next = reads.query(events, CollectionQuery(sort = NAMED, limit = 2, cursor = first.nextCursor)).content()

        assertEquals(listOf("a"), first.items.map { it.title() })
        assertEquals(listOf("c"), next.items.map { it.title() })
        assertNull(next.nextCursor)
    }

    @Test fun `a list paged from one tenant goes on there when a project is shared meanwhile`() = runTest {
        val server = ScriptedTenants().apply { add(MINE, row("a", "events"), row("c", "events")) }
        val reads = server.reads()
        val events = server.database(reads, "events")
        val first = reads.query(events, CollectionQuery(sort = NAMED, limit = 1)).content()
        server.projects = listOf(Shared("s1", "root"))
        server.add("s1", row("b", "events"))
        HttpSpacesRepository(server.api).spaces()

        val next = reads.query(events, CollectionQuery(sort = NAMED, limit = 1, cursor = first.nextCursor)).content()

        assertEquals(listOf("c"), next.items.map { it.title() })
    }

    @Test fun `parents on a later page and unknown ones are read once and end`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root", areas = listOf("work")))
            add("s1", row("child", parent = "p200"), row("lost", parent = "nowhere"))
            add("s1", *Array(199) { row("p$it") })
            add("s1", row("p200", parent = "root"), row("root"))
        }
        val reads = server.reads()
        val projects = server.database(reads, "projects")

        val page = reads.query(projects, CollectionQuery(sort = NAMED, limit = 2)).content()

        assertEquals(2, page.items.size)
        assertTrue(server.requests.count { it == "s1 POST /api/databases/s1-projects/query" } <= 6)
    }

    @Test fun `health records with a copy are counted on the device`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            copies = listOf(Triple("s1", "h", "h-copy"))
            add(MINE, row("h", "healthRecords"))
            add("s1", row("h-copy", "healthRecords"))
            facets[MINE] = """{"facets":[{"property":"name","values":[{"value":null,"count":1}]}]}"""
        }
        val reads = server.reads()
        val records = server.database(reads, "healthRecords")

        val counted = reads.facets(records, CollectionQuery(), listOf("name")).content()

        assertEquals(listOf(1), counted.single().values.map { it.count })
        assertTrue(server.requests.none { it == "s1 POST /api/databases/s1-healthRecords/facets" })
    }

    @Test fun `values only the spaces have follow the personal ones in one order of names`() = runTest {
        fun values(vararg labels: String) = """{"facets":[{"property":"project","values":[""" +
            labels.joinToString(",") { """{"value":"$it","label":"$it","count":1}""" } + "]}]}"
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "b"), Shared("s2", "c"))
            facets[MINE] = values("Mine")
            facets["s1"] = values("Zeta")
            facets["s2"] = values("Alpha")
        }
        val reads = server.reads()
        val events = server.database(reads, "events")

        val counted = reads.facets(events, CollectionQuery(), listOf("project")).content()

        assertEquals(listOf("Mine", "Alpha", "Zeta"), counted.single().values.map { it.label })
    }

    @Test fun `a link to a shared root has its title and one to a lost root is left out`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root", name = "Garden"), Shared("s2", "gone"))
            val targets = listOf(Ref("root", "projects", "", "s1"), Ref("gone", "projects", "", "s2"))
            add(MINE, Scripted("t", "tasks", mapOf("name" to "t"), mapOf("project" to targets)))
            add("s1", Scripted("root", "projects", mapOf("name" to "Garden")))
        }

        val task = server.reads().item("t", listOf("project")).content()

        val linked = assertIs<FieldValue.Targets>(task.values.getValue("project")).targets
        assertEquals(listOf("root" to "Garden"), linked.map { it.id to it.title })
        assertEquals(listOf(Tenant.Space("s1") to true), linked.map { it.tenant to it.shared })
    }

    @Test fun `the projects of a person are read where the copies of the person are`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            copies = listOf(Triple("s1", "ada", "ada-copy"))
            add(MINE, row("mine"))
            add("s1", row("root"))
        }
        val reads = server.reads()
        val projects = server.database(reads, "projects")
        val scope = CollectionScope.Related("people", "ada")

        val listed = reads.query(projects, CollectionQuery(sort = NAMED, scope = scope)).content()

        assertEquals(listOf("mine", "root"), listed.items.map { it.title() })
        assertTrue("ada-copy" in server.bodies.single { it.first == "s1 POST /api/databases/s1-projects/query" }.second)
    }

    @Test fun `a shared project with habits that fail is named and its pins stay`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root", name = "Garden"))
            val pinned = mapOf("name" to "root", "pinned" to true)
            add("s1", Scripted("root", "projects", pinned))
            failingRequests += "s1 GET /api/habits"
        }
        val repository = MergedOverviewRepository(HttpOverviewRepository(server.api), server.shared)
        server.add(MINE, row("other"))

        val overview = LoadOverview(repository)().content()

        assertEquals(listOf("Garden"), overview.unavailableProjects)
        assertEquals(listOf("root"), overview.projects.map { it.id })
    }

    @Test fun `a pin whose order cannot be read is not written`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            add(MINE, row("mine"))
        }
        val reads = server.reads()
        val projects = server.database(reads, "projects")
        server.failingRequests += "$MINE POST /api/databases/$MINE-projects/query"
        server.bodies.clear()

        val result = writes(server, reads).update(projects, "mine", "1", mapOf("pinned" to FieldValue.Flag(true)), null)

        assertIs<RepositoryResult.Failure>(result)
        assertTrue(server.bodies.none { it.first.startsWith("$MINE PATCH") })
    }

    @Test fun `a write in a space fails where the shared projects cannot be listed`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            add("s1", row("root"))
        }
        val reads = server.reads()
        val projects = server.database(reads, "projects")
        server.shared.tenants.learn(listOf("root"), Tenant.Space("s1"))
        server.failingRequests += "GET /api/spaces"
        val writes = writes(server, reads)
        val areas = mapOf("tags" to FieldValue.Choices(listOf("work")))

        val results = listOf(
            writes.update(projects, "root", "1", areas, null),
            writes.moveProject("root", null, null),
            writes.delete("root"),
        )

        results.forEach { assertEquals(FailureKind.UNAVAILABLE, assertIs<RepositoryResult.Failure>(it).kind) }
        assertTrue(server.bodies.none { it.first.startsWith("s1 P") || it.first.startsWith("s1 DELETE") })
    }

    @Test fun `a link to a personal item is not written into a space when a schema cannot be read`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            add(MINE, row("ada", "people"))
            add("s1", row("e", "events"))
        }
        val reads = server.reads()
        server.shared.tenants.learn(listOf("e"), Tenant.Space("s1"))
        server.failingRequests += "s1 GET /api/schema"

        val result = writes(server, reads).link("e", "project", "ada")

        assertIs<RepositoryResult.Failure>(result)
        assertTrue(server.requests.none { it.startsWith("s1 P") })
    }

    @Test fun `a place changed offline is shown in the kept places, also of a project without a row`() = runTest {
        val server = ScriptedTenants(layer()).apply {
            projects = listOf(Shared("s1", "root", areas = listOf("work")), Shared("s2", "new"))
            unplaced += "new"
        }
        val shared = server.shared.sharedProjects
        shared.sharedProjects().content()
        server.unreachable = true

        val answered = shared.setPlace("root", PlaceChange.Parent("mine")).content()
        shared.setPlace("new", PlaceChange.Areas(listOf("home"))).content()

        val places = shared.sharedProjects().content().associate { it.id to it.places[it.id] }
        assertEquals("mine", answered.parentProjectId)
        assertEquals("mine" to listOf("work"), places.getValue("root")?.let { it.parentProjectId to it.areas })
        assertEquals(listOf("home"), places.getValue("new")?.areas)
    }

    @Test fun `the personal links of a project are read from the person's tenant`() = runTest {
        val server = ScriptedTenants().apply {
            personalLinks = """{"links":[{"databaseId":"db","databaseKey":"notes","databaseName":"Notes",""" +
                """"count":1,"items":[{"id":"n1","title":"Plan"}]}]}"""
        }
        val repository = HttpPersonalLinksRepository(server.api)

        val links = repository.links("root", includeSubprojects = true).content()

        assertEquals(listOf(PersonalLinks("db", "notes", "Notes", 1, listOf(PersonalLink("n1", "Plan")))), links)
        assertTrue("$MINE GET /api/projects/root/personal-links" in server.requests)
        server.personalLinks = "{}"
        assertIs<RepositoryResult.Failure>(repository.links("root", includeSubprojects = false))
    }

    @Test fun `a warm-up through the merged reads keeps what the merged lists ask for`() = runTest {
        val server = ScriptedTenants(layer()).apply {
            projects = listOf(Shared("s1", "root"))
            add(MINE, row("mine"))
            add("s1", row("root"))
            overview = """{"collections":[{"databaseId":"$MINE-projects","ownerModuleId":"core"}]}"""
        }
        val reads = server.reads()
        val overview = MergedOverviewRepository(HttpOverviewRepository(server.api), server.shared)
        OfflineWarmup(server.api, merged = WarmupMerge(reads, overview)) { "2026-12-25" }.run { true }
        server.unreachable = true

        val projects = server.database(reads, "projects")
        val listed = LoadProjectContext(reads)(projects, projects.openingQuery().sort).content()

        assertEquals(setOf("mine", "root"), listed.items.map { it.title() }.toSet())
        assertEquals(emptyList(), listed.unavailableProjects)
        LoadOverview(overview)().content()
    }

    @Test fun `what is kept of a tenant ends with the session and with the space`() = runTest {
        val server = ScriptedTenants().apply { projects = listOf(Shared("s1", "root")) }
        val spaces = server.api.spaces
        spaces.refresh()
        val space = Tenant.Space("s1")
        fun kept() = server.shared.writesOf(space) to server.shared.writesOf(Tenant.Personal)
        val first = kept()
        assertEquals(first, kept())

        server.signIn("another")
        val signedIn = kept()
        spaces.refresh()
        server.projects = emptyList()
        spaces.refresh()
        val lost = kept()

        assertTrue(first.first !== signedIn.first && first.second !== signedIn.second, "session")
        assertTrue(signedIn.first !== lost.first, "lost")
        assertTrue(signedIn.second === lost.second, "personal stays")
    }

    @Test fun `an item read without its parent keeps its areas and each read asks for the parents anew`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root", areas = listOf("work")))
            add("s1", row("root"), row("child", parent = "root"), row("grandchild", parent = "child"))
            bareItems = true
        }
        val reads = server.reads()
        server.shared.tenants.learn(listOf("grandchild"), Tenant.Space("s1"))

        val read = List(2) { reads.item("grandchild", emptyList()).content() }

        read.forEach { assertEquals(FieldValue.Choices(listOf("work")), it.values["tags"]) }
        assertEquals(2, server.requests.count { it == "s1 POST /api/databases/s1-projects/query" })
    }

    @Test fun `a related list counts a copy whose original it does not hold`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            copies = listOf(Triple("s1", "x", "x-copy"), Triple("s1", "p", "p-copy"))
            add("s1", row("p-copy", "people"))
        }
        val reads = server.reads()
        val people = server.database(reads, "people")
        val query = CollectionQuery(scope = CollectionScope.Related("projects", "x"))

        val counted = reads.facets(people, query, listOf("projects")).content()

        assertEquals(1, counted.single().values.sumOf { it.count })
    }

    @Test fun `the related counts of an item with a copy add, rewrite and recount what its copy has`() = runTest {
        fun filter(person: String) = """{"type":"relation_contains","property":"people","value":"$person"}"""
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            copies = listOf(Triple("s1", "p", "p-copy"))
            add("s1", row("friend", "people"))
            related[MINE] = mapOf("tasks" to 1)
            related["s1"] = mapOf("tasks" to 2, "events" to 4, "people" to 9)
            relatedFilters["s1"] = filter("p-copy")
        }
        val reads = server.reads()
        server.database(reads, "people")

        val rows = reads.related("p", includeSubprojects = false).content().associateBy { it.databaseKey.orEmpty() }

        assertEquals(mapOf("tasks" to 3, "events" to 4, "people" to 1), rows.mapValues { it.value.count })
        assertEquals(filter("p"), rows.getValue("events").filter?.json)
        assertEquals("$MINE-events", rows.getValue("events").databaseId)
    }

    @Test fun `a read keeps the parents it read while another read of the same screens runs`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root", parent = "above", areas = listOf("work")))
            add("s1", row("root"), row("child", parent = "root"), row("grandchild", parent = "child"))
        }
        val reads = server.reads(Tenant.Space("s1"))
        var overlapped = false
        // The other read starts once the first one holds the parents of the space and asks for the root's parent.
        server.beforeAnswer = { request ->
            if (!overlapped && request == "$MINE POST /api/databases/$MINE-projects/query") {
                overlapped = true
                reads.item("root", listOf("parent")).content()
            }
        }

        val item = reads.item("grandchild", listOf("parent")).content()

        assertTrue(overlapped)
        assertEquals(FieldValue.Choices(listOf("work")), item.values["tags"])
    }

    @Test fun `a shared project that does not answer for the related counts is named`() = runTest {
        listOf(false, true).forEach { undecodable ->
            val server = ScriptedTenants().apply {
                projects = listOf(Shared("s1", "root", name = "Garden"))
                copies = listOf(Triple("s1", "p", "p-copy"))
                related[MINE] = mapOf("tasks" to 1)
                if (undecodable) {
                    related["s1"] = mapOf("tasks" to 2)
                    relatedFilters["s1"] = "[]"
                } else {
                    failingRequests += "s1 GET /api/items/p-copy/related"
                }
            }

            val answer = server.reads().relatedAnswer("p", includeSubprojects = false).content()

            assertEquals(listOf("tasks" to 1), answer.collections.map { it.databaseKey to it.count }, "$undecodable")
            assertEquals(listOf("Garden"), answer.unavailableProjects, "$undecodable")
        }
    }

    /** The requests and the answer of every read of the item API, one after another. */
    private suspend fun everyRead(server: ScriptedTenants, reads: CollectionReads): List<Any> {
        server.requests.clear()
        val schema = reads.schema().content()
        val projects = assertNotNull(schema.database("projects"))
        val answers = listOf(
            schema,
            reads.query(projects, CollectionQuery(sort = NAMED)),
            reads.facets(projects, CollectionQuery(), listOf("status")),
            reads.item("a", listOf("parent")),
            reads.related("a", includeSubprojects = true),
            reads.deleteImpact("a"),
        )
        return answers + server.requests.toList()
    }

    @Test fun `without shared projects and in a space made by hand every read is what it was`() = runTest {
        val cases = listOf(
            Tenant.Personal to emptyList(),
            Tenant.Space("hand") to emptyList(),
            Tenant.Space("hand") to listOf(Shared("s1", "root")),
        )
        cases.forEach { (own, shared) ->
            val server = ScriptedTenants().apply {
                projects = shared
                byHand = listOf("hand")
                add((own as? Tenant.Space)?.id ?: MINE, row("a"))
            }
            server.api.spaces.refresh()

            val plain = everyRead(server, HttpCollectionReads(server.apiOf(own)))
            val merged = everyRead(server, server.reads(own))

            // An item says which tenant it was read from, which is what a write of it is routed by.
            val stamped = merged.toString().replace("tenant=$own", "tenant=${Tenant.Personal}")
            assertEquals(plain.toString(), stamped, "$own $shared")
        }
    }

    @Test fun `only a shared project's screen needs the person's schema`() =
        runTest {
            val server = ScriptedTenants().apply {
                projects = listOf(Shared("s1", "root"))
                byHand = listOf("hand")
                failingRequests += "$MINE GET /api/schema"
            }

            assertIs<RepositoryResult.Failure>(server.reads(Tenant.Space("s1")).schema())
            assertIs<RepositoryResult.Content<*>>(server.reads(Tenant.Space("hand")).schema())
        }

    @Test fun `related counts and a project's subtree fail where the personal projects cannot be read`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "child", parent = "a"))
            add(MINE, row("a"))
            related[MINE] = mapOf("events" to 2)
            failingRequests += "$MINE POST /api/databases/$MINE-projects/query"
        }
        val reads = server.reads()
        val events = server.database(reads, "events")
        val below = CollectionQuery(scope = CollectionScope.Related("projects", "a", includeSubprojects = true))

        assertIs<RepositoryResult.Failure>(reads.related("a", includeSubprojects = true))
        assertIs<RepositoryResult.Failure>(reads.query(events, below))
    }

    @Test fun `facets whose items cannot be read keep what the server counted`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            facets[MINE] = """{"facets":[{"property":"status","values":[{"value":"done","count":3}]}]}"""
            failingRequests += "$MINE POST /api/databases/$MINE-projects/query"
        }
        val reads = server.reads()
        val projects = server.database(reads, "projects")

        val counted = reads.facets(projects, CollectionQuery(), listOf("status")).content()

        assertEquals(listOf(3), counted.single().values.map { it.count })
    }

    @Test fun `the place of a project is not written where the rest of the write is refused`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            add("s1", row("root"))
            failingRequests += "s1 PATCH"
        }
        val reads = server.reads()
        val projects = server.database(reads, "projects")
        server.shared.tenants.learn(listOf("root"), Tenant.Space("s1"))
        val changes = mapOf("tags" to FieldValue.Choices(listOf("work")), "name" to FieldValue.Text("New"))

        val result = writes(server, reads).update(projects, "root", "1", changes, null)

        assertIs<RepositoryResult.Failure>(result)
        assertTrue(server.requests.none { "PUT /api/shared-projects" in it })
    }

    @Test fun `copies that could not be read are asked for again`() = runTest {
        val server = ScriptedTenants().apply {
            copies = listOf(Triple("s1", "x", "x-copy"))
            failingRequests += "copies"
        }
        assertTrue(server.shared.copies.copies(anew = true).isEmpty)
        server.failingRequests.clear()

        assertTrue(!server.shared.copies.copies(anew = false).isEmpty)
    }

    @Test fun `counts hold what every read they need answered`() = runTest {
        data class Case(val copies: Boolean, val personalFails: Boolean, val sharedFails: Boolean, val count: Int)
        val cases = listOf(
            Case(copies = true, personalFails = false, sharedFails = false, count = 4),
            Case(copies = true, personalFails = true, sharedFails = false, count = 3),
            Case(copies = true, personalFails = false, sharedFails = true, count = 3),
            Case(copies = true, personalFails = true, sharedFails = true, count = 3),
            Case(copies = false, personalFails = false, sharedFails = false, count = 3),
            Case(copies = false, personalFails = true, sharedFails = false, count = 3),
            Case(copies = false, personalFails = false, sharedFails = true, count = 3),
            Case(copies = false, personalFails = true, sharedFails = true, count = 3),
        )
        for (case in cases) {
            val server = ScriptedTenants().apply {
                projects = listOf(Shared("s1", "root"))
                if (case.copies) copies = listOf(Triple("s1", "x", "x-copy"), Triple("s1", "p", "p-copy"))
                add("s1", row("p-copy", "people"))
                facets[MINE] = """{"facets":[{"property":"projects","values":[{"value":"a","count":3}]}]}"""
                if (case.personalFails) failingRequests += "$MINE POST /api/databases/$MINE-people/query"
                if (case.sharedFails) failingRequests += "s1 POST /api/databases/s1-people/query"
            }
            val reads = server.reads()
            val people = server.database(reads, "people")
            val query = CollectionQuery(scope = CollectionScope.Related("projects", "x"))

            val counted = reads.facets(people, query, listOf("projects")).content()

            assertEquals(case.count, counted.single().values.sumOf { it.count }, case.toString())
        }
    }

    @Test fun `a shared project whose counts fail adds nothing to them`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            facets[MINE] = """{"facets":[{"property":"projects","values":[{"value":"a","count":3}]}]}"""
            facets["s1"] = facets.getValue(MINE)
            failingRequests += "s1 POST /api/databases/s1-events/facets"
        }
        val reads = server.reads()
        val events = server.database(reads, "events")

        val counted = reads.facets(events, CollectionQuery(), listOf("projects")).content()

        assertEquals(listOf(3), counted.single().values.map { it.count })
    }

    @Test fun `a failed personal read of one facet's items leaves all counts as the server answered`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            copies = listOf(Triple("s1", "x", "x-copy"), Triple("s1", "p", "p-copy"))
            add("s1", row("p-copy", "people"))
            facets[MINE] = """{"facets":[{"property":"projects","values":[{"value":"a","count":3}]},""" +
                """{"property":"company","values":[{"value":"c","count":2}]}]}"""
            // Only the read without the facet's own selection lacks the chosen id.
            val originals = "$MINE POST /api/databases/$MINE-people/query"
            failingBody = { request, body -> request == originals && "chosen" !in body }
        }
        val reads = server.reads()
        val people = server.database(reads, "people")
        val query = CollectionQuery(
            scope = CollectionScope.Related("projects", "x"),
            selections = listOf(FacetSelection.OneOf("projects", listOf("chosen"))),
        )

        val counted = reads.facets(people, query, listOf("projects", "company")).content()

        assertEquals(listOf(3, 2), counted.map { facet -> facet.values.sumOf { it.count } })
    }

    @Test fun `the counts hold the shared projects that answer and the list names the others`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "one", name = "One"), Shared("s2", "two", name = "Two"))
            add("s1", row("one"))
            add("s2", row("two"))
            failingRequests += "s1 POST /api/databases/s1-projects/query"
        }
        val reads = server.reads()
        val projects = server.database(reads, "projects")

        val counted = reads.facets(projects, CollectionQuery(), listOf("status")).content()
        val page = reads.query(projects, CollectionQuery()).content()

        assertEquals(1, counted.single().values.sumOf { it.count })
        assertEquals(listOf("One"), page.unavailableProjects)
    }

    @Test fun `what is kept of a tenant is written from many threads without a loss`() = runTest {
        val server = ScriptedTenants()
        val tenants = List(4) { Tenant.Space("s$it") }
        tenants.forEach(server::apiOf)

        withContext(Dispatchers.Default) {
            repeat(8) { worker ->
                launch {
                    repeat(200) { turn ->
                        val state = server.shared.states.of(tenants[turn % tenants.size])
                        state.relationIds.change { it + ("$worker-$turn" to emptyMap()) }
                        server.shared.states.all().forEach { it.options.load().entries.toList() }
                    }
                }
            }
        }

        assertEquals(1600, tenants.sumOf { server.shared.states.of(it).relationIds.load().size })
    }

    @Test fun `a tenant that fails a page is named and asked again on the next one`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root", name = "One"))
            add(MINE, row("a", "events"), row("c", "events"), row("d", "events"))
            add("s1", row("b", "events"))
            failing += "s1"
        }
        val reads = server.reads()
        HttpSpacesRepository(server.api).spaces()
        server.failing -= "s1"
        val events = server.database(reads, "events")
        server.failingRequests += "s1 POST"
        fun query(cursor: String?) = CollectionQuery(sort = NAMED, limit = 1, cursor = cursor)

        val first = reads.query(events, query(null)).content()
        val second = reads.query(events, query(first.nextCursor)).content()
        server.failingRequests.clear()
        val third = reads.query(events, query(second.nextCursor)).content()

        assertEquals(listOf("One"), first.unavailableProjects)
        assertEquals(listOf("One"), second.unavailableProjects)
        assertEquals(listOf("b"), third.items.map { it.title() })
    }

    @Test fun `a list ends where only a tenant that keeps failing is left`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root", name = "One"))
            add(MINE, row("a", "events"))
            failingRequests += "s1 POST"
        }
        val reads = server.reads()
        val events = server.database(reads, "events")
        val first = reads.query(events, CollectionQuery(sort = NAMED, limit = 1)).content()

        val last = reads.query(events, CollectionQuery(sort = NAMED, limit = 1, cursor = first.nextCursor)).content()

        assertEquals(listOf("One"), last.unavailableProjects)
        assertNull(last.nextCursor)
    }

    @Test fun `a shared root below a shared project names it and counts as below its parent`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "a", parent = "p"), Shared("s2", "b", parent = "a"))
            add(MINE, row("p"))
            add("s1", row("a"), row("sub", parent = "a"))
            add("s2", row("b"))
            projects += Shared("s3", "c", parent = "sub")
            add("s3", row("c"))
        }
        val reads = server.reads()
        val projects = server.database(reads, "projects")

        val listed = reads.query(projects, CollectionQuery(sort = NAMED)).content().items
        reads.related("p", includeSubprojects = true).content()

        val parent = (listed.first { it.id == "b" }.values["parent"] as FieldValue.Targets).targets.single()
        assertEquals("a" to Tenant.Space("s1"), parent.title to parent.tenant)
        assertTrue(parent.shared)
        listOf("s1" to "a", "s2" to "b", "s3" to "c").forEach { (space, id) ->
            assertTrue("$space GET /api/items/$id/related" in server.requests, id)
        }
    }

    @Test fun `the project an item of a space relates to is of that space`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            add("s1", row("sub", parent = "root"))
            add("s1", Scripted("e", "events", mapOf("name" to "e"), mapOf("project" to listOf(Ref("sub", "projects")))))
        }
        val reads = server.reads()
        server.shared.tenants.learn(listOf("e"), Tenant.Space("s1"))

        val item = reads.item("e", listOf("project")).content()

        val target = (item.values["project"] as FieldValue.Targets).targets.single()
        assertEquals(Tenant.Space("s1"), target.tenant)
    }

    @Test fun `a person with spaces made by hand only is asked for no list of spaces again`() = runTest {
        val server = ScriptedTenants().apply {
            byHand = listOf("h1")
            add(MINE, row("a", "events"))
        }
        server.api.spaces.refresh()
        val reads = server.reads()
        val events = server.database(reads, "events")
        server.requests.clear()

        reads.query(events, CollectionQuery(sort = NAMED)).content()

        assertEquals(listOf("$MINE POST /api/databases/$MINE-events/query"), server.requests)
    }

    @Test fun `on a space's screen the areas of projects and their options are the person's`() = runTest {
        val server = ScriptedTenants().apply { projects = listOf(Shared("s1", "root")) }
        val space = Tenant.Space("s1")
        val reads = server.reads(space)
        val projects = server.database(reads, "projects")
        val areas = assertNotNull(projects.property("tags"), "projects have no tags")
        val status = assertNotNull(projects.property("status"), "projects have no status")
        val mine = server.database(server.reads(), "projects")
        val personal = assertNotNull(mine.property("tags"), "projects have no tags")
        val writes = MergedCollectionWrites(space, { server.shared.writesOf(it) }, reads, server.shared)

        writes.removeOption(areas, "work")
        writes.removeOption(status, "done")

        assertEquals(personal.id, areas.id)
        val removed = server.requests.filter { "DELETE" in it }.map { it.substringBefore(' ') }
        assertEquals(listOf(MINE, "s1"), removed)
    }
}
