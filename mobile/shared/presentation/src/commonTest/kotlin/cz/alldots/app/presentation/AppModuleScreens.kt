package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.FieldValue
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow

/** The database of [module]: its canonical key is the module's own, and its id is `db-` and that key. */
fun moduleDb(module: AppModuleKey) = projectsDb.copy(
    id = "db-${module.wireKey}",
    key = module.wireKey,
    name = module.wireKey.replaceFirstChar { it.uppercase() },
    searchPlaceholder = "Search ${module.wireKey}",
)

/** The database of the Books app module. */
val booksDb = moduleDb(AppModuleKey.BOOKS)

/** The schema of an account that has the Books app module on. */
val booksSchema = CollectionSchema("2026-10-16", listOf(booksDb, projectsDb, peopleDb, filesDb))

/** The app modules that own databases: the ones whose database an account has while the module is on. */
val modulesWithDatabases = AppModuleKey.entries.filter { it.ownsDatabases }

/** The schema of an account that has every app module on. */
val appModulesSchema = CollectionSchema(
    "2026-10-16",
    modulesWithDatabases.map(::moduleDb) + listOf(projectsDb, peopleDb, filesDb),
)

/** The schema of an account that has no app module on: the databases of the modules are not in it. */
val closedModulesSchema = CollectionSchema("2026-10-16", listOf(projectsDb, peopleDb, filesDb))

fun moduleItem(module: AppModuleKey, id: String, title: String) = CollectionItem(
    id,
    "db-${module.wireKey}",
    mapOf("name" to FieldValue.Text(title), "status" to FieldValue.Choices(listOf("inProgress"))),
    emptyMap(),
    "2026-10-01",
    "v-$id",
)

fun bookItem(id: String, title: String) = moduleItem(AppModuleKey.BOOKS, id, title)

/** The app modules the window reports as switched off, which a test changes the way a switch changes them. */
class SwitchedOff {
    private val off = MutableStateFlow<Set<AppModuleKey>>(emptySet())
    val flow: Flow<Set<AppModuleKey>> get() = off

    fun switchOff(vararg keys: AppModuleKey) {
        off.value = off.value + keys
    }

    fun switchOn(vararg keys: AppModuleKey) {
        off.value = off.value - keys.toSet()
    }
}
