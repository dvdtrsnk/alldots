package cz.alldots.app.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class AppModuleKeyTest {
    @Test fun `every app module owns the database that carries its own canonical key`() {
        val owners = mapOf(
            "books" to AppModuleKey.BOOKS,
            "movies" to AppModuleKey.MOVIES,
            "recipes" to AppModuleKey.RECIPES,
            "transcripts" to AppModuleKey.TRANSCRIPTS,
        )
        assertEquals(AppModuleKey.entries.toSet(), owners.values.toSet(), "every app module is listed here")
        owners.forEach { (databaseKey, module) -> assertEquals(module, AppModuleKey.owningDatabase(databaseKey)) }
        AppModuleKey.entries.forEach { assertEquals(it, AppModuleKey.owningDatabase(it.wireKey)) }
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
