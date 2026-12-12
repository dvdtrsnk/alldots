package cz.alldots.app.core

/** An app module the person switches on or off in Settings; [wireKey] is its canonical key on the server. */
enum class AppModuleKey(val wireKey: String) {
    BOOKS("books"),
    MOVIES("movies"),
    RECIPES("recipes"),
    TRANSCRIPTS("transcripts"),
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
