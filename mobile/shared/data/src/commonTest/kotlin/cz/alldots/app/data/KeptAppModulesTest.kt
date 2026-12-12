package cz.alldots.app.data

import cz.alldots.app.core.AppModuleKey
import io.ktor.http.HttpMethod
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val BOOKS_OFF = mapOf(AppModuleKey.BOOKS to false, AppModuleKey.MOVIES to true, AppModuleKey.RECIPES to false)
private val EVERY_MODULE_ON = AppModuleKey.entries.associateWith { true }

@OptIn(ExperimentalCoroutinesApi::class, ExperimentalAtomicApi::class)
class KeptAppModulesTest {
    private val directory = newTestDirectory()

    private fun TestScope.store() = OfflineStore(directory, StandardTestDispatcher(testScheduler))

    private fun file(account: String) = "$directory/offline/$account/app-modules.json"

    private suspend fun OfflineStore.load(account: String, enabled: Map<AppModuleKey, Boolean>, switches: Long = 0) {
        loadedAppModules.store(LoadedList(account, enabled, switches))
        appModules.keepLoaded(account)
    }

    @Test fun `a list kept is found again by a store created anew`() = runTest {
        store().load("a1", BOOKS_OFF)

        assertEquals(BOOKS_OFF, store().appModules.list("a1"))
        assertNull(store().appModules.list("a2"))
    }

    @Test fun `only the list loaded for the account is kept`() = runTest {
        val store = store()
        store.appModules.keepLoaded("a1")
        store.loadedAppModules.store(LoadedList("a2", BOOKS_OFF, 0))
        store.appModules.keepLoaded("a1")

        assertNull(store().appModules.list("a1"))
        assertNull(readCacheFile(file("a1")))
    }

    @Test fun `keeping the list of one account removes the files of every other`() = runTest {
        store().load("a1", BOOKS_OFF)
        store().load("a2", EVERY_MODULE_ON)

        assertNull(store().appModules.list("a1"))
        assertEquals(EVERY_MODULE_ON, store().appModules.list("a2"))
    }

    @Test fun `a list that a switch overtook is kept as every app module being on`() = runTest {
        val store = store()
        store.clearAnswers()

        store.load("a1", BOOKS_OFF, switches = 0)
        assertEquals(EVERY_MODULE_ON, store().appModules.list("a1"))

        store.load("a1", BOOKS_OFF, switches = store.answersClearedNow())
        assertEquals(BOOKS_OFF, store().appModules.list("a1"))
    }

    @Test fun `clearing the answers makes every list kept say that every app module may be on`() = runTest {
        val store = store()
        store.load("a1", BOOKS_OFF)
        writeCacheFile(
            file("a2"),
            checkNotNull(readCacheFile(file("a1"))).replace("\"account\":\"a1\"", "\"account\":\"a2\""),
        )

        store.clearAnswers()

        assertEquals(EVERY_MODULE_ON, store().appModules.list("a1"))
        assertEquals(EVERY_MODULE_ON, store().appModules.list("a2"))
    }

    @Test fun `clearing the answers keeps no list for an account that kept none`() = runTest {
        val store = store()
        store.answers.keep("a1", "k1", KeptAnswer(200, "{}", null))

        store.clearAnswers()

        assertNull(readCacheFile(file("a1")))
        assertNull(store().appModules.list("a1"))
    }

    @Test fun `a damaged file or one of another version or account reads as nothing and is deleted`() =
        runTest {
            val store = store()
            val damaged = "{\"version\":1,\"account\":\"a1\",\"modules\":"
            val otherVersion = """{"version":2,"account":"a1","modules":{"books":true}}"""
            val otherAccount = """{"version":1,"account":"a2","modules":{"books":true}}"""

            listOf(damaged, otherVersion, otherAccount).forEach { text ->
                writeCacheFile(file("a1"), text)
                assertNull(store.appModules.list("a1"), text)
                assertNull(readCacheFile(file("a1")), text)
            }
        }

    @Test fun `a module the app does not know is left out of the list`() = runTest {
        writeCacheFile(file("a1"), """{"version":1,"account":"a1","modules":{"books":true,"sleep":true}}""")

        assertEquals(mapOf(AppModuleKey.BOOKS to true), store().appModules.list("a1"))
    }

    @Test fun `a store that ended the account keeps no list for it`() = runTest {
        val store = store()
        store.answers.keep("a1", "k1", KeptAnswer(200, "{}", null))
        store.clear()

        store.load("a1", BOOKS_OFF)

        assertTrue(listCacheDirectory("$directory/offline").isEmpty())
    }

    @Test fun `clearing everything removes the lists`() = runTest {
        val store = store()
        store.load("a1", BOOKS_OFF)

        store.clear()

        assertNull(readCacheFile(file("a1")))
    }

    private fun ownedFile(account: String) = "$directory/offline/$account/app-module-databases.json"

    private val catalog = ApiRequest(HttpMethod.Get, "/api/databases", listOf("limit" to "200"))

    private fun page(vararg databases: String) =
        KeptAnswer(200, """{"databases":[${databases.joinToString(",")}]}""", null)

    private val books = """{"id":"books-db","key":"books","ownerModuleId":"books"}"""
    private val movies = """{"id":"movies-db","key":"movies","ownerModuleId":"movies"}"""
    private val tasks = """{"id":"tasks-db","key":"tasks"}"""

    @Test fun `the databases the app modules own outlive the catalog that named them`() = runTest {
        val store = store()
        store.answers.keep("a1", catalog.key(), page(tasks, books))

        // The server's catalog for an app module that is off no longer names the database.
        store.answers.keep("a1", catalog.key(), page(tasks))
        store.clearAnswers()

        assertEquals(OwnedDatabases(setOf("books-db"), setOf("books")), store().appModules.ownedDatabases("a1"))
    }

    @Test fun `every catalog page adds the databases it names to those known`() = runTest {
        val store = store()
        store.answers.keep("a1", catalog.key(), page(books))
        store.answers.keep("a1", catalog.key(), page(movies))

        assertEquals(
            OwnedDatabases(setOf("books-db", "movies-db"), setOf("books", "movies")),
            store().appModules.ownedDatabases("a1"),
        )
    }

    @Test fun `a catalog read that went out before the answers were cleared still tells the owned databases`() =
        runTest {
            val store = store()
            val sentBefore = store.answersClearedNow()
            store.clearAnswers()

            store.answers.keep("a1", catalog.key(), page(books), clears = sentBefore)

            assertNull(store.answers.answer("a1", catalog.key()))
            assertEquals(OwnedDatabases(setOf("books-db"), setOf("books")), store().appModules.ownedDatabases("a1"))
        }

    @Test fun `the owned databases belong to one account and go with it`() = runTest {
        store().answers.keep("a1", catalog.key(), page(books))
        assertEquals(OwnedDatabases(), store().appModules.ownedDatabases("a2"))

        store().answers.keep("a2", catalog.key(), page(movies))
        assertNull(readCacheFile(ownedFile("a1")))
        assertEquals(OwnedDatabases(setOf("movies-db"), setOf("movies")), store().appModules.ownedDatabases("a2"))

        val store = store()
        store.clear()
        assertNull(readCacheFile(ownedFile("a2")))
    }

    @Test fun `a damaged owned databases file or one of another version or account reads as nothing`() = runTest {
        val store = store()
        val damaged = "{\"version\":1,\"account\":\"a1\",\"ids\":"
        val otherVersion = """{"version":2,"account":"a1","ids":["books-db"],"keys":["books"]}"""
        val otherAccount = """{"version":1,"account":"a2","ids":["books-db"],"keys":["books"]}"""

        listOf(damaged, otherVersion, otherAccount).forEach { text ->
            writeCacheFile(ownedFile("a1"), text)
            assertEquals(OwnedDatabases(), store.appModules.ownedDatabases("a1"), text)
            assertNull(readCacheFile(ownedFile("a1")), text)
        }
    }

    @Test fun `a catalog that names no app module's database writes no file`() = runTest {
        store().answers.keep("a1", catalog.key(), page(tasks))

        assertNull(readCacheFile(ownedFile("a1")))
    }
}
