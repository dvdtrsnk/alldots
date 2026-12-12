package cz.alldots.app.data

import cz.alldots.app.core.AppModuleKey
import io.ktor.http.HttpMethod
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertSame

private const val ACCOUNT_KEY = "a1"
private val OWNED = OwnedDatabases(ids = setOf("books-db", "movies-db"), keys = setOf("books", "movies"))

private const val TASK = """{"id":"t1","databaseId":"tasks-db","properties":{}}"""
private const val BOOK = """{"id":"b1","databaseId":"books-db","properties":{}}"""

private fun get(path: String) = ApiRequest(HttpMethod.Get, path)

private fun answer(body: String) = KeptAnswer(200, body, "\"v1\"")

private fun tree(body: String) = Json.parseToJsonElement(body)

private class Case(val request: ApiRequest, val kept: String, val shown: String)

/** What a kept answer is named by, and what the device shows of it while an app module's databases are closed. */
private val CASES = mapOf(
    "the catalog" to Case(
        get("/api/databases"),
        """{"databases":[{"id":"tasks-db","key":"tasks"},{"id":"books-db","key":"books","ownerModuleId":"books"},
            {"id":"people-db","ownerModuleId":"people"}],"nextCursor":null}""",
        """{"databases":[{"id":"tasks-db","key":"tasks"},{"id":"people-db","ownerModuleId":"people"}],
            "nextCursor":null}""",
    ),
    "the overview" to Case(
        get("/api/overview"),
        """{"inboxPending":2,"collections":[{"databaseId":"tasks-db","ownerModuleId":"tasks"},
            {"databaseId":"movies-db","ownerModuleId":"movies"}]}""",
        """{"inboxPending":2,"collections":[{"databaseId":"tasks-db","ownerModuleId":"tasks"}]}""",
    ),
    "the schema, its databases and the relation properties that point into them" to Case(
        get("/api/schema"),
        """{"tenant":{"today":"2026-12-12"},"databases":[
            {"databaseId":"tasks-db","properties":[{"id":"p1","key":"name","type":"title"},
                {"id":"p2","key":"reading","type":"relation","config":{"targetDatabaseId":"books-db"}},
                {"id":"p3","key":"project","type":"relation",
                    "config":{"targetDatabaseId":"projects-db"}}]},
            {"databaseId":"books-db","key":"books","properties":[]}]}""",
        """{"tenant":{"today":"2026-12-12"},"databases":[
            {"databaseId":"tasks-db","properties":[{"id":"p1","key":"name","type":"title"},
                {"id":"p3","key":"project","type":"relation",
                    "config":{"targetDatabaseId":"projects-db"}}]}]}""",
    ),
    "the relation targets of an item" to Case(
        get("/api/items/t1"),
        """{"id":"t1","databaseId":"tasks-db","properties":{"name":"Call"},"relations":{
            "reading":[{"id":"b1","title":"Dune","databaseKey":"books"}],
            "project":[{"id":"p1","title":"Home","databaseKey":"projects"},
                {"id":"m1","title":"Alien","databaseKey":"movies"}]}}""",
        """{"id":"t1","databaseId":"tasks-db","properties":{"name":"Call"},"relations":{
            "reading":[],"project":[{"id":"p1","title":"Home","databaseKey":"projects"}]}}""",
    ),
    "the items of a query" to Case(
        ApiRequest(HttpMethod.Post, "/api/databases/tasks-db/query", body = "{}"),
        """{"items":[{"id":"t1","databaseId":"tasks-db","properties":{},"relations":{
            "reading":[{"id":"b1","title":"Dune","databaseKey":"books"}]}}],"nextCursor":null}""",
        """{"items":[{"id":"t1","databaseId":"tasks-db","properties":{},"relations":{"reading":[]}}],
            "nextCursor":null}""",
    ),
    "the related collections of an item" to Case(
        get("/api/items/t1/related"),
        """[{"databaseKey":"books","databaseId":"books-db","count":1},
            {"databaseKey":"projects","databaseId":"projects-db","count":2}]""",
        """[{"databaseKey":"projects","databaseId":"projects-db","count":2}]""",
    ),
)

@OptIn(ExperimentalCoroutinesApi::class, ExperimentalAtomicApi::class)
class UnloadedAppModulesTest {
    private val directory = newTestDirectory()

    private fun TestScope.store() = OfflineStore(directory, StandardTestDispatcher(testScheduler))

    private fun TestScope.gate(owned: OwnedDatabases = OWNED, store: OfflineStore = store()) =
        ClosedDatabases(store, ACCOUNT_KEY, owned)

    @Test fun `what an answer names of a closed database is left out as the server leaves it out`() = runTest {
        val store = store()
        store.answers.keep(ACCOUNT_KEY, get("/api/items/t1").key(), answer(TASK))

        CASES.forEach { (name, case) ->
            val shown = assertNotNull(gate(store = store).filter(case.request, answer(case.kept)), name)

            assertEquals(tree(case.shown), tree(shown.body), name)
            assertNull(shown.etag, name)
        }
    }

    @Test fun `the catalog and the overview give the app modules away by their owner when no database is known`() =
        runTest {
            val catalog = """{"databases":[{"id":"d1","ownerModuleId":"recipes"},{"id":"d2"}]}"""
            val shown = assertNotNull(gate(OwnedDatabases()).filter(get("/api/databases"), answer(catalog)))

            assertEquals(tree("""{"databases":[{"id":"d2"}]}"""), tree(shown.body))
        }

    @Test fun `an answer that names no closed database is returned as it is`() = runTest {
        val query = ApiRequest(HttpMethod.Post, "/api/databases/tasks-db/query", body = "{}")
        val kept = answer("""{"items":[{"id":"t1","databaseId":"tasks-db","title":"books"}],"books":"movies"}""")
        val damaged = answer("not json \"books\"")

        assertSame(kept, gate().filter(query, kept))
        assertSame(damaged, gate().filter(get("/api/schema"), damaged))
    }

    @Test fun `the answers of a closed database are held back whatever the request is`() = runTest {
        val store = store()
        store.answers.keep(ACCOUNT_KEY, get("/api/items/b1").key(), answer(BOOK))
        store.answers.keep(ACCOUNT_KEY, get("/api/items/t1").key(), answer(TASK))
        val held = listOf(
            ApiRequest(HttpMethod.Post, "/api/databases/books-db/query", body = "{}"),
            ApiRequest(HttpMethod.Post, "/api/databases/movies-db/facets", body = "{}"),
            get("/api/items/b1"),
            get("/api/items/b1/related"),
            get("/api/items/b1/page"),
        )
        val open = listOf(
            ApiRequest(HttpMethod.Post, "/api/databases/tasks-db/query", body = "{}"),
            get("/api/items/t1"),
            get("/api/items/t1/related"),
            get("/api/items/t1/page"),
        )
        val gate = gate(store = store)

        held.forEach { assertNull(gate.filter(it, answer("{}")), it.path) }
        open.forEach { assertNotNull(gate.filter(it, answer("{}")), it.path) }
    }

    @Test fun `the related list and the page of an item that no kept answer places are held back`() = runTest {
        val gate = gate()
        val unplaced = listOf(get("/api/items/zz/related"), get("/api/items/zz/page"))

        unplaced.forEach { assertNull(gate.filter(it, answer("[]")), it.path) }
        // With no database known to be owned by an app module there is nothing the item could be in.
        unplaced.forEach { assertNotNull(gate(OwnedDatabases()).filter(it, answer("[]")), it.path) }
    }

    @Test fun `a copy of an item is dropped when its database is closed and loses what names one otherwise`() =
        runTest {
            val book = Json.parseToJsonElement(BOOK) as JsonObject
            val task = Json.parseToJsonElement(
                """{"id":"t1","databaseId":"tasks-db","relations":{"reading":[{"id":"b1","databaseKey":"books"}]}}""",
            ) as JsonObject

            assertNull(gate().filter(book))
            assertEquals<JsonElement?>(
                tree("""{"id":"t1","databaseId":"tasks-db","relations":{"reading":[]}}"""),
                gate().filter(task),
            )
        }

    @Test fun `a gate taken while no list is loaded goes on holding back after the list is loaded`() = runTest {
        val store = store()
        store.appModules.learnOwned(
            ACCOUNT_KEY,
            """{"databases":[{"id":"books-db","key":"books","ownerModuleId":"books"}]}""",
        )
        val unloaded = UnloadedAppModules(store)
        val query = ApiRequest(HttpMethod.Post, "/api/databases/books-db/query", body = "{}")

        val before = assertNotNull(unloaded.gate(ACCOUNT_KEY))
        store.loadedAppModules.store(LoadedList(ACCOUNT_KEY, AppModuleKey.entries.associateWith { true }, 0))

        assertNull(before.filter(query, answer("{}")))
        assertNull(unloaded.gate(ACCOUNT_KEY))
        assertNotNull(unloaded.gate("a2"))
    }
}
