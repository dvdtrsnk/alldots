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
}
