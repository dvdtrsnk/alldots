package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val SERVER = "https://s.example"
private const val DATABASES =
    """{"databases":[{"id":"db-projects","key":"projects"},{"id":"db-people","key":"people"}]}"""

/**
 * Projects as the catalog reads them with their parent expanded: Alfa has the child Beta, which has Closed project
 * (done) and Delta; Closed project has Epsilon. Orphan project names a parent that is not in the answer (trashed), a
 * project with a hidden parent is top level, and Calendar is a system project.
 */
private const val NESTED_PROJECTS = """{"items":[
    {"id":"pa","databaseId":"db-projects","properties":{"name":"Alfa","color":"#007AFF"},"relations":{"parent":[]}},
    {"id":"pb","databaseId":"db-projects","properties":{"name":"Beta"},
     "relations":{"parent":[{"id":"pa","title":"Alfa"}]}},
    {"id":"pc","databaseId":"db-projects","properties":{"name":"Closed project","status":"done"},
     "relations":{"parent":[{"id":"pb","title":"Beta"}]}},
    {"id":"pd","databaseId":"db-projects","properties":{"name":"Delta"},
     "relations":{"parent":[{"id":"pb","title":"Beta"}]}},
    {"id":"pe","databaseId":"db-projects","properties":{"name":"Epsilon"},
     "relations":{"parent":[{"id":"pc","title":"Closed project"}]}},
    {"id":"ph","databaseId":"db-projects","properties":{"name":"Hidden parent"},
     "relations":{"parent":[{"id":"hidden-1","hidden":true}]}},
    {"id":"po","databaseId":"db-projects","properties":{"name":"Orphan project"},
     "relations":{"parent":[{"id":"gone","title":"Trashed"}]}},
    {"id":"ps","databaseId":"db-projects","properties":{"name":"Calendar","systemActive":true},"relations":{}}]}"""

class HttpCatalogRepositoryTest {
    private val requests = mutableListOf<HttpRequestData>()
    private val bodies = mutableListOf<String>()

    private fun work(handler: suspend MockRequestHandleScope.(HttpRequestData) -> HttpResponseData): WorkData {
        val engine = MockEngine { request ->
            requests += request
            bodies += request.body.toByteArray().decodeToString()
            handler(request)
        }
        val storage = InMemorySessionStorage().apply { save(StoredSession(SERVER, "tok")) }
        return WorkData(AuthenticatedApi(ApiClient(engine), storage, onSessionRejected = {}))
    }

    private fun MockRequestHandleScope.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))

    private suspend fun MockRequestHandleScope.nested(request: HttpRequestData): HttpResponseData =
        when (request.url.encodedPath) {
            "/api/databases" -> json(DATABASES)
            "/api/databases/db-projects/query" -> json(NESTED_PROJECTS)
            else -> json("""{}""")
        }

    @Test
    fun aProjectInTheCatalogCarriesItsParentAndTheNamesAboveIt() = runTest {
        val data = work { nested(it) }

        val projects = assertIs<RepositoryResult.Content<List<ProjectRef>>>(data.catalog.projects()).value

        assertEquals(
            listOf(
                ProjectRef("pa", "Alfa", "#007AFF", null, emptyList()),
                ProjectRef("pb", "Beta", null, "pa", listOf("Alfa")),
                ProjectRef("pe", "Epsilon", null, "pc", listOf("Alfa", "Beta", "Closed project")),
                ProjectRef("pd", "Delta", null, "pb", listOf("Alfa", "Beta")),
                ProjectRef("ph", "Hidden parent", null, null, emptyList()),
                ProjectRef("po", "Orphan project", null, null, emptyList()),
            ),
            projects,
        )
    }

    @Test
    fun aClosedParentStaysInThePathOfItsChildButIsNotInThePicker() = runTest {
        val data = work { nested(it) }

        val projects = assertIs<RepositoryResult.Content<List<ProjectRef>>>(data.catalog.projects()).value

        assertTrue(projects.none { it.id == "pc" })
        assertEquals(listOf("Alfa", "Beta", "Closed project"), projects.single { it.id == "pe" }.ancestors)
    }

    @Test
    fun aProjectWhoseParentIsTrashedOrHiddenIsTopLevel() = runTest {
        val data = work { nested(it) }

        val projects = assertIs<RepositoryResult.Content<List<ProjectRef>>>(data.catalog.projects()).value
        val tree = assertIs<RepositoryResult.Content<ProjectTree>>(data.catalog.projectTree()).value

        assertNull(projects.single { it.id == "po" }.parentId)
        assertNull(tree.parentOf("po"))
        assertNull(tree.parentOf("ph"))
        assertTrue("ph" in tree.roots)
        assertTrue("po" in tree.roots)
    }

    @Test
    fun theProjectTreeHoldsEveryProjectIncludingClosedAndSystemOnes() = runTest {
        val data = work { nested(it) }

        val tree = assertIs<RepositoryResult.Content<ProjectTree>>(data.catalog.projectTree()).value

        assertEquals(setOf("pa", "pb", "pc", "pd", "pe", "ph", "po", "ps"), tree.ids.toSet())
        assertEquals(listOf("pb"), tree.childrenOf("pa"))
        assertEquals(setOf("pc", "pd"), tree.childrenOf("pb").toSet())
        assertEquals(listOf("pa", "pb", "pc"), tree.ancestorsOf("pe"))
        assertTrue(assertNotNull(tree.node("pc")).closed)
        assertTrue(assertNotNull(tree.node("ps")).system)
        assertFalse(assertNotNull(tree.node("pa")).system)
    }

    @Test
    fun theProjectsComeInTreeOrderWithEachParentBeforeItsChildrenWhateverTheirNamesSortTo() = runTest {
        val data = work { request ->
            when (request.url.encodedPath) {
                "/api/databases" -> json(DATABASES)
                else -> json(
                    """{"items":[
                    {"id":"c","databaseId":"db-projects","properties":{"name":"alpha"},
                     "relations":{"parent":[{"id":"z","title":"Zeta"}]}},
                    {"id":"z","databaseId":"db-projects","properties":{"name":"Zeta"},"relations":{"parent":[]}},
                    {"id":"b","databaseId":"db-projects","properties":{"name":"Beta"},"relations":{"parent":[]}}]}"""
                )
            }
        }

        val projects = assertIs<RepositoryResult.Content<List<ProjectRef>>>(data.catalog.projects()).value

        assertEquals(listOf("b", "z", "c"), projects.map { it.id })
        assertEquals(listOf("Zeta"), projects.last().ancestors)
    }

    @Test
    fun aSystemProjectIsNotInThePickerButIsInTheTree() = runTest {
        val data = work { nested(it) }

        val projects = assertIs<RepositoryResult.Content<List<ProjectRef>>>(data.catalog.projects()).value

        assertTrue(projects.none { it.id == "ps" })
    }

    @Test
    fun aSystemProjectThatIsNotActiveIsNeitherInThePickerNorNestableInTheTree() = runTest {
        val data = work { request ->
            when (request.url.encodedPath) {
                "/api/databases" -> json(DATABASES)
                else -> json(
                    """{"items":[
                    {"id":"pa","databaseId":"db-projects","properties":{"name":"Alfa"},"relations":{"parent":[]}},
                    {"id":"pi","databaseId":"db-projects","properties":{"name":"Idle","systemActive":false},
                     "relations":{"parent":[]}}]}"""
                )
            }
        }

        val projects = assertIs<RepositoryResult.Content<List<ProjectRef>>>(data.catalog.projects()).value
        val tree = assertIs<RepositoryResult.Content<ProjectTree>>(data.catalog.projectTree()).value

        assertEquals(listOf("pa"), projects.map { it.id })
        assertTrue(assertNotNull(tree.node("pi")).system)
    }

    @Test
    fun theProjectsAreReadWithTheirParentRelationExpanded() = runTest {
        val data = work { nested(it) }

        data.catalog.projects()
        data.catalog.projectTree()

        val queries = requests.indices.filter { requests[it].url.encodedPath == "/api/databases/db-projects/query" }
        assertEquals(2, queries.size)
        for (index in queries) {
            val relations = Json.parseToJsonElement(bodies[index]).jsonObject
                .getValue("include").jsonObject.getValue("relations").jsonObject
            assertTrue(relations.getValue("parent").jsonArray.isEmpty())
        }
    }

    @Test
    fun aFailedReadOfTheProjectTreeIsThatFailure() = runTest {
        val data = work { json("""{}""", HttpStatusCode.Unauthorized) }

        assertEquals(FailureKind.UNAUTHORIZED, assertIs<RepositoryResult.Failure>(data.catalog.projectTree()).kind)
    }
}
