package cz.alldots.app.core

/** An app module the person switches on or off in Settings; [wireKey] is its canonical key on the server. */
enum class AppModuleKey(val wireKey: String) {
    BOOKS("books"),
    MOVIES("movies"),
    RECIPES("recipes"),
    ;

    companion object {
        /**
         * The app module that owns the database whose canonical key is [databaseKey], or `null` for a database no app
         * module owns. The database of an app module carries the module's own key.
         */
        fun owningDatabase(databaseKey: String?): AppModuleKey? = entries.firstOrNull { it.wireKey == databaseKey }
    }
}
