package cz.alldots.app.data

import cz.alldots.app.core.AppModuleKey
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

    @Test fun `a file that is damaged, of another version or of another account reads as nothing and is deleted`() =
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
}
