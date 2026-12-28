package cz.alldots.app.presentation

/** One-time requests of the Inbox to the app. */
sealed interface InboxEffect {
    /**
     * Show the item a decision created, in the space [spaceId] or in the personal tenant when that is `null`;
     * [databaseKey] is its database's key when the server named it.
     */
    data class OpenItem(val databaseKey: String?, val itemId: String, val spaceId: String?) : InboxEffect
}
