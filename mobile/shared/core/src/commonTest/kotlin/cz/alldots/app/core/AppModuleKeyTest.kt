package cz.alldots.app.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class AppModuleKeyTest {
    @Test fun `every app module that owns databases owns the database that carries its own canonical key`() {
        val owners = mapOf(
            "books" to AppModuleKey.BOOKS,
            "movies" to AppModuleKey.MOVIES,
            "recipes" to AppModuleKey.RECIPES,
            "transcripts" to AppModuleKey.TRANSCRIPTS,
        )
        val withDatabases = AppModuleKey.entries.filter { it.ownsDatabases }
        assertEquals(withDatabases.toSet(), owners.values.toSet(), "every app module with databases is listed here")
        owners.forEach { (databaseKey, module) -> assertEquals(module, AppModuleKey.owningDatabase(databaseKey)) }
        withDatabases.forEach { assertEquals(it, AppModuleKey.owningDatabase(it.wireKey)) }
    }

    @Test fun `Finance and Habits and App blocking are the only app modules that own no database`() {
        val owning = mapOf(
            AppModuleKey.BOOKS to true,
            AppModuleKey.MOVIES to true,
            AppModuleKey.RECIPES to true,
            AppModuleKey.TRANSCRIPTS to true,
            AppModuleKey.FINANCE to false,
            AppModuleKey.HABITS to false,
            AppModuleKey.APP_BLOCKING to false,
        )
        assertEquals(owning, AppModuleKey.entries.associateWith { it.ownsDatabases })
    }

    @Test fun `a database that no app module owns has no owner`() {
        listOf("projects", "people", "files", "events", "Books", "", null).forEach {
            assertNull(AppModuleKey.owningDatabase(it), "database key $it")
        }
    }

    @Test fun `an app module is named by the id of its module and a module that is not one has none`() {
        AppModuleKey.entries.forEach { assertEquals(it, AppModuleKey.ofModule(it.wireKey)) }
        listOf("events", "people", "journal", "Books", "", null).forEach {
            assertNull(AppModuleKey.ofModule(it), "module id $it")
        }
    }
}
