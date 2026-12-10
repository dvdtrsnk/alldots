package cz.alldots.app.core

/** An app module the person switches on or off in Settings; [wireKey] is its canonical key on the server. */
enum class AppModuleKey(val wireKey: String) {
    BOOKS("books"),
    MOVIES("movies"),
    RECIPES("recipes"),
}
