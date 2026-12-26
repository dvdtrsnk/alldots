package cz.alldots.app.presentation

sealed interface ItemEffect {
    /** Open another item; [databaseKey] is `null` for a database a person created. */
    data class OpenItem(val itemId: String, val databaseKey: String?, val spaceId: String? = null) : ItemEffect

    /**
     * Open a collection of the items a related collection of this item holds. [filterJson] is the filter that
     * selects them, to be passed back to the collection as is. A collection the item has nothing in has no filter but
     * a [relationKey]: the property of its database that holds the item.
     */
    data class OpenCollection(
        val databaseId: String,
        val databaseKey: String?,
        val filterJson: String?,
        val relationKey: String?,
    ) : ItemEffect

    /** Open the conversations in the mail of the shared project [projectId] of the space [spaceId]. */
    data class OpenProjectMail(val projectId: String, val spaceId: String) : ItemEffect

    /** Open the page [pageId], titled [title], as a subpage of the item's notes. */
    data class OpenPage(val pageId: String, val title: String) : ItemEffect

    /**
     * The item is gone, deleted or hidden because its app module was switched off; its screen is to be closed on its
     * own.
     */
    data object Close : ItemEffect
}
