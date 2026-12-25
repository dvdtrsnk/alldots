package cz.alldots.app.presentation

sealed interface CollectionEffect {
    /** Open the item; [databaseKey] is `null` for a database a person created. */
    data class OpenItem(val itemId: String, val databaseKey: String?, val spaceId: String? = null) : CollectionEffect

    /** The new item last asked for was not stored; the state says why in its write failure. */
    data object CreateRefused : CollectionEffect

    /**
     * The collection's app module was switched off while the screen showed it: the screen is to leave the stack on its
     * own. It is the last effect: the ViewModel closes after it, and nothing of the collection is shown afterwards.
     */
    data object Close : CollectionEffect
}
