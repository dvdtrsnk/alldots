package cz.alldots.app.core

/**
 * An app module the person switches on or off in Settings; [wireKey] is its canonical key on the server. An app module
 * that [ownsDatabases] closes them to every reader while it is off; one that owns none only hides the entry points of
 * the app.
 */
enum class AppModuleKey(val wireKey: String, val ownsDatabases: Boolean = true) {
    BOOKS("books"),
    MOVIES("movies"),
    RECIPES("recipes"),
    TRANSCRIPTS("transcripts"),
    FINANCE("finance", ownsDatabases = false),
    HABITS("habits", ownsDatabases = false),
    APP_BLOCKING("appBlocking", ownsDatabases = false),
    ;

    companion object {
        /**
         * The app module that owns the database whose canonical key is [databaseKey], or `null` for a database no app
         * module owns. The database of an app module carries the module's own key.
         */
        fun owningDatabase(databaseKey: String?): AppModuleKey? = ofModule(databaseKey)

        /**
         * The app module whose id is [moduleId], the `ownerModuleId` the server gives the database of a module and the
         * overview row that lists it, or `null` for a module that is not an app module.
         */
        fun ofModule(moduleId: String?): AppModuleKey? = entries.firstOrNull { it.wireKey == moduleId }
    }
}
