package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.PlaceChange
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SHARED_EVENT_COLOR
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.SharedProjectPlace
import cz.alldots.app.domain.SharedProjectsRepository
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpaceProject
import cz.alldots.app.domain.Tenant
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockEngineConfig
import io.ktor.client.engine.mock.toByteArray
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.io.IOException
import kotlinx.serialization.json.jsonArray
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val SCHEMA = """{"tenant":{"today":"2026-12-25"},"databases":[{"databaseId":"db-projects","key":"projects",
    "name":"Projects","properties":[{"id":"t","key":"tags","name":"Areas","type":"multi_select",
    "options":[{"key":"plain","label":"Plain"},{"key":"home","label":"Home","color":"#34C759"},
    {"key":"work","label":"Work","color":"#FF9500"}]}]}]}"""

private fun project(id: String, name: String, parent: String? = null, status: String? = null) =
    """{"id":"$id","databaseId":"db-projects","properties":{"name":"$name"${status?.let { ",\"status\":\"$it\"" }.orEmpty()}},
    "relations":{"parent":[${parent?.let { """{"id":"$it"}""" }.orEmpty()}]}}"""

/** How the reads of [SPACE_A] end: with [status], or with no answer, at the database id or at the second page. */
private data class Broken(val status: HttpStatusCode?, val secondPage: Boolean) {
    fun hits(path: String) =
        if (secondPage) path.endsWith("/query") && ++queries % 2 == 0 else path.endsWith("/api/databases")

    private var queries = 0
}

private fun page(vararg projects: String, next: String? = null) =
    """{"items":[${projects.joinToString(",")}],"nextCursor":${next?.let { "\"$it\"" }}}"""

/** One shared project as the person has it: its space and role, and the areas and parent of the places. */
private fun shared(
    spaceId: String,
    id: String,
    parent: String? = null,
    areas: List<String>? = null,
    role: SpaceRole = SpaceRole.EDITOR,
    places: Map<String, List<String>> = emptyMap(),
): SharedProject = SharedProject(
    Space(spaceId, role, "UTC", SpaceProject("p-$spaceId", id)),
    id,
    id,
    places.mapValues { SharedProjectPlace(it.key, spaceId, it.value, null) } +
        (id to SharedProjectPlace(id, spaceId, areas, parent)),
)

@OptIn(ExperimentalCoroutinesApi::class)
class MergedCatalogRepositoryTest {
    private var shared: List<SharedProject> = emptyList()
    private var personal = page()
    private val inSpace = mutableMapOf<String, String>()
    private var failing = setOf<String>()
    private var schemaStatus = HttpStatusCode.OK
    private val tenants = ItemTenants()
    private var listed = listOf(SPACE_A)
    private var sharedUnlisted = false
    private var beforeSchema: suspend () -> Unit = {}
    private var beforeSecondPage: suspend () -> Unit = {}
    private var personalPages = 0
    private val states = TenantStates { if (it is Tenant.Space) recorder.api.inSpace(it.id) else recorder.api }
    private var broken: Broken? = null
    private var beforeSpaceQuery: suspend () -> Unit = {}

    private val recorder = Recorder { request ->
        val path = request.url.encodedPath
        val space = Regex("^/api/spaces/([^/]+)/api/").find(path)?.groupValues?.get(1)
        if (path.endsWith("/api/schema")) beforeSchema()
        if (space == null && path.endsWith("/query") && ++personalPages == 2) beforeSecondPage()
        // What a query of a space answers is what it held when the query arrived, however late it goes out.
        val asked = space?.takeIf { path.endsWith("/query") }?.let { inSpace[it] }
        if (space != null && path.endsWith("/query")) beforeSpaceQuery()
        val failure = broken?.takeIf { space == SPACE_A && it.hits(path) }
        when {
            failure != null -> failure.status?.let { json("{}", it) } ?: throw IOException("unreachable")
            path == "/api/spaces" -> json(
                """{"spaces":[${listed.joinToString(",") {
                    """{"id":"$it","role":"editor","timezone":"UTC","name":"S","locale":"en",""" +
                        """"project":{"id":"p-$it","name":"S"}}"""
                }}]}""",
            )
            space in failing || (space == null && "personal" in failing) ->
                json("{}", HttpStatusCode.InternalServerError)
            path.endsWith("/api/schema") -> json(SCHEMA, schemaStatus)
            path.endsWith("/api/databases") -> json("""{"databases":[{"id":"db-projects","key":"projects"}]}""")
            path.endsWith("/query") -> json(
                when {
                    space == null -> personal
                    broken?.secondPage == true && space == SPACE_A -> page(project("s", "S"), next = "2")
                    else -> requireNotNull(asked)
                },
            )
            else -> json("{}", HttpStatusCode.NotFound)
        }
    }

    private fun catalog(tenants: ItemTenants = this.tenants): CatalogRepository {
        val projects = object : SharedProjectsRepository {
            override suspend fun sharedProjects(): RepositoryResult<List<SharedProject>> =
                if (sharedUnlisted) RepositoryResult.Failure(FailureKind.UNAVAILABLE)
                else RepositoryResult.Content(shared)

            override suspend fun setPlace(projectId: String, change: PlaceChange) = error("not used")
        }
        val reads = TenantReads { tenant ->
            if (tenant is Tenant.Space) recorder.api.inSpace(tenant.id) else recorder.api
        }
        return MergedCatalogRepository(
            HttpCatalogRepository(ItemsApi(recorder.api)),
            projects,
            reads,
            tenants,
            HttpCollectionReads(recorder.api),
            states,
        )
    }

    private suspend fun projects(): List<ProjectRef> =
        assertIs<RepositoryResult.Content<List<ProjectRef>>>(catalog().projects()).value

    private suspend fun tree(): ProjectTree =
        assertIs<RepositoryResult.Content<ProjectTree>>(catalog().projectTree()).value

    @Test fun `without a shared project the catalog is the personal one`() = runTest {
        personal = page(project("p", "Alfa"))

        assertEquals(listOf(ProjectRef("p", "Alfa")), projects())
        assertEquals(
            listOf("/api/databases", "/api/databases/db-projects/query"),
            recorder.requests.map { it.url.encodedPath }
        )
    }

    @Test fun `a shared project of the owner stands below its personal parent and only its root is marked`() = runTest {
        shared = listOf(shared(SPACE_A, "Shared", parent = "p"))
        personal = page(project("p", "Parent"))
        inSpace[SPACE_A] = page(project("Shared", "Child"), project("s", "Grandchild", "Shared"))

        val found = projects()

        assertEquals(
            listOf(
                ProjectRef("p", "Parent"),
                ProjectRef(
                    "Shared", "Child", parentId = "p", ancestors = listOf("Parent"), spaceId = SPACE_A,
                    isShared = true, eventColor = SHARED_EVENT_COLOR
                ),
                ProjectRef(
                    "s", "Grandchild", parentId = "Shared", ancestors = listOf("Parent", "Child"),
                    spaceId = SPACE_A, eventColor = SHARED_EVENT_COLOR
                ),
            ),
            found,
        )
    }

    @Test fun `the shared project of an invited person is at the top and stands where its name puts it`() = runTest {
        shared = listOf(shared(SPACE_A, "s"))
        personal = page(project("a", "alfa"), project("c", "Cyril"))
        inSpace[SPACE_A] = page(project("s", "Beta"))

        assertEquals(listOf("a", "s", "c"), projects().map { it.id })
        assertNull(tree().parentOf("s"))
    }

    @Test fun `a parent in the trash makes a top-level project and a shared parent works`() = runTest {
        shared = listOf(shared(SPACE_A, "lost", parent = "gone"), shared(SPACE_B, "nested", parent = "lost"))
        inSpace[SPACE_A] = page(project("lost", "A"))
        inSpace[SPACE_B] = page(project("nested", "B"))

        val tree = tree()

        assertNull(tree.parentOf("lost"))
        assertEquals("lost", tree.parentOf("nested"))
    }

    @Test fun `an id of two tenants counts once as the shared one has it and is learned as shared`() = runTest {
        shared = listOf(shared(SPACE_A, "s", role = SpaceRole.VIEWER))
        personal = page(project("s", "Kept"), project("p", "Own"))
        inSpace[SPACE_A] = page(project("s", "Shared"), project("below", "Sub", "s"))

        val found = projects().associateBy { it.id }

        assertEquals(3, found.size)
        assertEquals(SPACE_A, found.getValue("s").spaceId)
        assertEquals("Shared", found.getValue("s").title)
        assertTrue(found.getValue("s").readOnly && found.getValue("below").readOnly)
        assertEquals(false, found.getValue("p").readOnly)
        assertEquals(Tenant.Space(SPACE_A), tenants.of("s"))
        assertEquals(Tenant.Personal, tenants.of("p", Tenant.Space(SPACE_B)))
    }

    @Test fun `the area color is that of the first area with a color`() = runTest {
        shared = listOf(
            shared(
                SPACE_A, "s", areas = listOf("plain", "work", "home"),
                places = mapOf("none" to emptyList())
            )
        )
        inSpace[SPACE_A] = page(project("s", "S"), project("below", "B", "s"), project("none", "N", "s"))

        val tree = tree()

        assertEquals("#FF9500", tree.node("s")?.areaColor)
        assertEquals("#FF9500", tree.node("below")?.areaColor)
        assertNull(tree.node("none")?.areaColor)

        schemaStatus = HttpStatusCode.InternalServerError
        assertNull(tree().node("s")?.areaColor)
    }

    @Test fun `a shared tenant never read gives its root and a failed personal read fails`() = runTest {
        shared = listOf(shared(SPACE_A, "a"), shared(SPACE_B, "b"))
        personal = page(project("p", "Own"))
        inSpace[SPACE_B] = page(project("b", "Beta"))
        failing = setOf(SPACE_A)

        assertEquals(listOf("a", "b", "p"), projects().map { it.id })
        // The tree says which tenant it lacks: that one is not a tenant without projects.
        val tree = tree()
        assertEquals(setOf<Tenant>(Tenant.Space(SPACE_A)), tree.unread)
        assertEquals(setOf<Tenant>(Tenant.Space(SPACE_A)), tree.unanswered)

        failing = setOf("personal")
        assertIs<RepositoryResult.Failure>(catalog().projects())
    }

    /** The person has read the shared project of [SPACE_A], a root `s` with a subproject, below their own `p`. */
    private suspend fun readBefore(role: SpaceRole = SpaceRole.EDITOR) {
        recorder.api.spaces.refresh()
        shared = listOf(shared(SPACE_A, "s", parent = "p", role = role))
        personal = page(project("p", "Own"))
        inSpace[SPACE_A] = page(project("s", "Shared"), project("below", "Sub", "s"))
        tree()
    }

    @Test fun `what was read of a shared project stays when a later read fails`() = runTest {
        val failures = listOf(
            null,
            HttpStatusCode.ServiceUnavailable,
            HttpStatusCode.Forbidden,
            HttpStatusCode.NotFound,
        ).flatMap { status -> listOf(Broken(status, secondPage = false), Broken(status, secondPage = true)) }
        failures.forEach { failure ->
            broken = null
            readBefore()

            broken = failure
            val tree = tree()

            assertEquals(Tenant.Space(SPACE_A), tree.node("s")?.tenant, "$failure")
            assertEquals(Tenant.Space(SPACE_A), tree.node("below")?.tenant, "$failure")
            assertEquals("Sub", tree.node("below")?.title, "$failure")
            assertEquals("p", tree.parentOf("s"), "$failure")
            assertEquals(emptySet(), tree.unread, "$failure")
            assertEquals(setOf<Tenant>(Tenant.Space(SPACE_A)), tree.unanswered, "$failure")
        }
    }

    @Test fun `what is remembered takes the role of now`() = runTest {
        readBefore()
        shared = listOf(shared(SPACE_A, "s", role = SpaceRole.VIEWER))
        failing = setOf(SPACE_A)

        val tree = tree()

        assertEquals(true, tree.node("s")?.readOnly)
        assertEquals(true, tree.node("below")?.readOnly)
        assertNull(tree.parentOf("s"))
        assertEquals(true, tenants.readsOnly(Tenant.Space(SPACE_A)))
    }

    @Test fun `a shared project never read is its root alone with name role and place`() = runTest {
        shared = listOf(shared(SPACE_A, "s", parent = "p", role = SpaceRole.VIEWER).copy(name = "Cottage"))
        personal = page(project("p", "Own"))
        failing = setOf(SPACE_A)

        val tree = tree()

        val root = requireNotNull(tree.node("s"))
        assertEquals(listOf("s", "Cottage", "p"), listOf(root.id, root.title, tree.parentOf("s")))
        assertEquals(true, root.shared && root.readOnly)
        assertEquals(Tenant.Space(SPACE_A), root.tenant)
        assertEquals(listOf("p", "s"), tree.ids)
        assertEquals(setOf<Tenant>(Tenant.Space(SPACE_A)), tree.unread)
        assertEquals(setOf<Tenant>(Tenant.Space(SPACE_A)), tree.unanswered)
        assertEquals(Tenant.Space(SPACE_A), tenants.of("s"))
    }

    @Test fun `the root in the personal answer as well is the space's`() = runTest {
        listOf(false, true).forEach { read ->
            val tenants = ItemTenants()
            failing = emptySet()
            if (read) readBefore() else shared = listOf(shared(SPACE_A, "s"))
            personal = page(project("s", "Old"), project("p", "Own"))
            failing = setOf(SPACE_A)

            val tree = assertIs<RepositoryResult.Content<ProjectTree>>(catalog(tenants).projectTree()).value

            assertEquals(Tenant.Space(SPACE_A), tree.node("s")?.tenant, "read before: $read")
            assertEquals(Tenant.Space(SPACE_A), tenants.of("s"), "read before: $read")
        }
    }

    @Test fun `a remembered subproject that was read elsewhere counts where it was read`() = runTest {
        readBefore()
        personal = page(project("p", "Own"), project("below", "Moved"))
        failing = setOf(SPACE_A)

        val tree = tree()

        assertEquals(Tenant.Personal, tree.node("below")?.tenant)
        assertEquals("Moved", tree.node("below")?.title)
        assertEquals(Tenant.Personal, tenants.of("below"))
    }

    @Test fun `the registry learns nothing from remembered subprojects`() = runTest {
        readBefore()
        failing = setOf(SPACE_A)
        val tenants = ItemTenants()

        catalog(tenants).projectTree()

        assertEquals(Tenant.Space(SPACE_A), tenants.known("s"))
        assertNull(tenants.known("below"))
    }

    @Test fun `a read without the subproject drops it for a later failure too`() = runTest {
        readBefore()
        inSpace[SPACE_A] = page(project("s", "Shared"))
        assertNull(tree().node("below"))
        failing = setOf(SPACE_A)

        assertNull(tree().node("below"))
    }

    @Test fun `a space lost, joined again or another session shows nothing that was remembered`() = runTest {
        val changes = listOf<Pair<String, suspend () -> Unit>>(
            "lost" to {
                listed = emptyList()
                recorder.api.spaces.refresh(unlisted = SPACE_A)
                shared = emptyList()
            },
            "lost and joined again" to {
                listed = emptyList()
                recorder.api.spaces.refresh(unlisted = SPACE_A)
                listed = listOf(SPACE_A)
                recorder.api.spaces.refresh()
            },
            "another session" to { recorder.storage.save(StoredSession("https://s.example", "other")) },
        )
        changes.forEach { (name, change) ->
            failing = emptySet()
            listed = listOf(SPACE_A)
            readBefore()

            change()
            failing = setOf(SPACE_A)

            assertNull(tree().node("below"), name)
        }
    }

    @Test fun `a slower, older read does not replace what a newer one remembered`() = runTest {
        shared = listOf(shared(SPACE_A, "s"))
        inSpace[SPACE_A] = page(project("s", "Shared"), project("old", "Old", "s"))
        val arrived = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        beforeSpaceQuery = {
            if (arrived.complete(Unit)) release.await()
        }
        val older = async { tree() }
        arrived.await()
        inSpace[SPACE_A] = page(project("s", "Shared"), project("new", "New", "s"))
        tree()
        release.complete(Unit)
        older.await()
        failing = setOf(SPACE_A)

        val tree = tree()

        assertEquals("New", tree.node("new")?.title)
        assertNull(tree.node("old"))
    }

    @Test fun `an answer that comes after the session changed is not remembered for the next one`() = runTest {
        shared = listOf(shared(SPACE_A, "s"))
        inSpace[SPACE_A] = page(project("s", "Shared"), project("below", "Sub", "s"))
        beforeSpaceQuery = { recorder.storage.save(StoredSession("https://s.example", "other")) }
        tree()
        beforeSpaceQuery = {}
        failing = setOf(SPACE_A)

        val tree = tree()

        assertNull(tree.node("below"))
        assertEquals(setOf<Tenant>(Tenant.Space(SPACE_A)), tree.unread)
    }

    @Test fun `a failed list of shared projects fails the answer`() = runTest {
        shared = listOf(shared(SPACE_A, "s"))
        personal = page(project("p", "Own"))
        inSpace[SPACE_A] = page(project("s", "Shared"))
        sharedUnlisted = true

        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), catalog().projects())
    }

    @Test fun `a space lost while the schema is read is neither listed nor learned`() = runTest {
        recorder.api.spaces.refresh()
        shared = listOf(shared(SPACE_A, "s", areas = listOf("home")))
        personal = page(project("p", "Own"))
        inSpace[SPACE_A] = page(project("s", "Shared"))
        beforeSchema = {
            listed = emptyList()
            recorder.api.spaces.refresh(unlisted = SPACE_A)
        }

        assertEquals(listOf("p"), projects().map { it.id })
        assertEquals(Tenant.Personal, tenants.of("s"))
    }

    @Test fun `a space lost while the second page of another tenant is out is neither listed nor learned`() = runTest {
        recorder.api.spaces.refresh()
        shared = listOf(shared(SPACE_A, "s"))
        personal = page(project("p", "Own"), next = "2")
        inSpace[SPACE_A] = page(project("s", "Shared"))
        beforeSecondPage = {
            personal = page(project("q", "Other"))
            listed = emptyList()
            recorder.api.spaces.refresh(unlisted = SPACE_A)
        }

        assertEquals(listOf("q", "p"), projects().map { it.id }.sortedDescending())
        assertEquals(Tenant.Personal, tenants.of("s"))
    }

    @Test fun `every page of every tenant is read`() = runTest {
        var served = 0
        shared = listOf(shared(SPACE_A, "a"))
        val paged = Recorder { request ->
            val path = request.url.encodedPath
            when {
                // No batch here: each query goes out alone.
                path == "/api/batch-read" -> json("{}", HttpStatusCode.NotFound)
                path.endsWith("/api/databases") -> json("""{"databases":[{"id":"db-projects","key":"projects"}]}""")
                path.startsWith("/api/spaces") -> json(page(project("a", "A")))
                else -> json(
                    if (served++ == 0) page(project("first", "1"), next = "2") else page(project("second", "2")),
                )
            }
        }
        val reads = TenantReads { if (it is Tenant.Space) paged.api.inSpace(it.id) else paged.api }
        val catalog = MergedCatalogRepository(
            HttpCatalogRepository(ItemsApi(paged.api)),
            object : SharedProjectsRepository {
                override suspend fun sharedProjects() = RepositoryResult.Content(shared)
                override suspend fun setPlace(projectId: String, change: PlaceChange) = error("not used")
            },
            reads,
            tenants,
            HttpCollectionReads(paged.api),
            TenantStates { paged.api },
        )

        val found = assertIs<RepositoryResult.Content<List<ProjectRef>>>(catalog.projects()).value

        assertEquals(listOf("first", "second", "a"), found.map { it.id })
    }

    @Test fun `the first pages of fifty shared projects are asked for in one batch`() = runTest {
        val spaces = List(50) { "space-$it" }
        shared = spaces.map { shared(it, "id-$it") }
        spaces.forEach { inSpace[it] = page(project("id-$it", it)) }
        var databasesRead = 0
        val batches = mutableListOf<Int>()
        val alone = mutableListOf<String>()
        // On the test's dispatcher the engine answers on one thread, so the counts need no lock.
        val config = MockEngineConfig().apply {
            dispatcher = StandardTestDispatcher(testScheduler)
            addHandler { request ->
                val path = request.url.encodedPath
                when {
                    path.endsWith("/api/databases") -> {
                        databasesRead++
                        json("""{"databases":[{"id":"db-projects","key":"projects"}]}""")
                    }
                    path == "/api/batch-read" -> {
                        val body = request.body.toByteArray().decodeToString()
                        val asked = requireNotNull(parseJsonObject(body)) { "Not a JSON object: $body" }
                        val entries = asked.getValue("entries").jsonArray
                        batches += entries.size
                        val answers = entries.joinToString(",") { """{"status":200,"etag":null,"body":${page()}}""" }
                        json("""{"entries":[$answers]}""")
                    }
                    else -> {
                        alone += path
                        json(page())
                    }
                }
            }
        }
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        val api = AuthenticatedApi(ApiClient(MockEngine(config)), storage) {}
        val catalog = MergedCatalogRepository(
            HttpCatalogRepository(ItemsApi(api)),
            object : SharedProjectsRepository {
                override suspend fun sharedProjects() = RepositoryResult.Content(shared)
                override suspend fun setPlace(projectId: String, change: PlaceChange) = error("not used")
            },
            TenantReads { if (it is Tenant.Space) api.inSpace(it.id) else api },
            tenants,
            HttpCollectionReads(api),
            TenantStates { if (it is Tenant.Space) api.inSpace(it.id) else api },
        )

        assertIs<RepositoryResult.Content<List<ProjectRef>>>(catalog.projects())

        assertEquals(51, databasesRead)
        assertEquals(listOf(51), batches)
        assertEquals(emptyList(), alone)
    }
}
