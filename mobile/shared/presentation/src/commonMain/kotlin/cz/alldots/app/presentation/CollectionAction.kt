package cz.alldots.app.presentation

sealed interface CollectionAction {
    /** A change to a section of the list, moving an item between sections or editing the choice a section stands for. */
    sealed interface SectionChange : CollectionAction

    data object Retry : CollectionAction

    /** Runs the current query again over the rows on screen, for when the screen appears again. */
    data object Refresh : CollectionAction

    /** The text of the search field, sent when the person submits it; an empty text clears the search. */
    data class Search(val text: String) : CollectionAction
    data class SelectQuickFilter(val key: String) : CollectionAction

    /** Orders by [axis]; choosing the order that is already active reverses it. */
    data class SelectSort(val axis: SortAxis) : CollectionAction
    data class SelectLayout(val layout: CollectionLayout) : CollectionAction
    data object LoadMore : CollectionAction
    data class OpenItem(val id: String) : CollectionAction
    data object DismissWriteFailure : CollectionAction

    /**
     * Moves the item from the section keyed [from] to the section keyed [to], both sections of the property the list
     * is sectioned by ([CollectionState.sectionsMovable]): the item loses the value [from] and gains the value [to],
     * keeping its other values. Moving it to the [SectionKind.UNSORTED] section (key `""`) clears the property.
     */
    data class MoveToSection(val itemId: String, val from: String, val to: String) : SectionChange

    /**
     * Changes the choice the section keyed [key] stands for, for every item of the database: a new [label], a new
     * [color] (`#RRGGBB`), a new [icon] (an SF Symbol name or an emoji) or any of them; a `null` leaves that part as it
     * is.
     */
    data class EditSection(
        val key: String,
        val label: String? = null,
        val color: String? = null,
        val icon: String? = null,
    ) : SectionChange

    /** The filter sheet. */
    sealed interface Filter : CollectionAction {
        /** Opens the sheet: loads the choices of every filterable property under the current filter. */
        data object Open : Filter
        data object Close : Filter
        data class Toggle(val propertyKey: String, val value: String) : Filter

        /** Chooses one relative date for a date property, or clears it when it is the chosen one. */
        data class ToggleDate(val propertyKey: String, val preset: String) : Filter
        data class Clear(val propertyKey: String) : Filter
        data object ClearAll : Filter
    }

    /** Adding to the collection. */
    sealed interface Write : CollectionAction {
        /** Creates an item with this title (in the relation the collection is scoped to) and opens it. */
        data class Create(val title: String) : Write

        /** Uploads a file, given as Base64 text of its bytes, attached to what the collection is scoped to. */
        data class Upload(val filename: String, val mimeType: String, val base64: String) : Write
    }
}
