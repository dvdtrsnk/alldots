package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.FieldValue
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow

const val BOOKS_DATABASE = "db-books"

/** The database of the Books app module, opened as the app opens it: by its canonical key. */
val booksDb = projectsDb.copy(id = BOOKS_DATABASE, key = "books", name = "Books", searchPlaceholder = "Search books")

/** The schema of an account that has the Books app module on. */
val booksSchema = CollectionSchema("2026-10-16", listOf(booksDb, projectsDb, peopleDb, filesDb))

fun bookItem(id: String, title: String) = CollectionItem(
    id,
    BOOKS_DATABASE,
    mapOf("name" to FieldValue.Text(title), "status" to FieldValue.Choices(listOf("inProgress"))),
    emptyMap(),
    "2026-10-01",
    "v-$id",
)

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
