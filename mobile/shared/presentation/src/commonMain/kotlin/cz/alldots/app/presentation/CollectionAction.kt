package cz.alldots.app.presentation

sealed interface CollectionAction {
    /**
     * A change to how the list is arranged: moving an item between sections, editing the choice a section stands for,
     * putting a project under another in the all-projects tree, or ordering and editing the rows of a table.
     */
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

    /** Clears the last failed write, the last failed upload and, in the project tree, the last refused move. */
    data object DismissWriteFailure : CollectionAction

    /** Sends the move offered in [CollectionState.move]. */
    data object ConfirmMove : CollectionAction

    data object DismissMove : CollectionAction

    /** Brings the new record [CollectionState.bring] asks about into the shared project. */
    data object ConfirmBring : CollectionAction

    /** Writes the person's own link of the new record to the project instead, which only they see. */
    data object LinkOnlyForMe : CollectionAction

    data object DismissBring : CollectionAction

    /**
     * Moves the item from the section keyed [from] to the section keyed [to], both sections of the property the list
     * is sectioned by ([CollectionState.sectionsMovable]): the item loses the value [from] and gains the value [to],
     * keeping its other values. Moving it to the [SectionKind.UNSORTED] section (key `""`) clears the property. A move
     * with [from] equal to [to] changes nothing.
     *
     * A project that lies under another project ([ProjectTreeRow.hasParent]) first leaves it: its parent is cleared,
     * and only when the server has that, the value is written. For such a project a move with [from] equal to [to] is
     * not a no-op: it only leaves the parent and writes no value, because the project may be shown in that section
     * only through its parent. A project that already holds the value the move would give it only leaves its parent
     * too.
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

    /** The tree of the all-projects page: opening and closing a project, and putting one under another. */
    sealed interface Tree : SectionChange {
        /** Opens a project that is closed, or closes one that is open; a dimmed project stays open. */
        data class ToggleExpanded(val projectId: String) : Tree

        /**
         * Puts the project under [parentId] with one write of its parent. A move the tree already shows to be invalid
         * (under itself, below its own subproject, a system project, a tree too deep) is not sent: it is
         * [ProjectTreeView.refusal]. A refusal of the server's own is the same reason; any other failure is
         * [CollectionState.writeFailure]. The move shows at once and is undone when it fails.
         */
        data class Move(val projectId: String, val parentId: String) : Tree

        /** Puts the project at the top level: clears its parent. */
        data class ClearParent(val projectId: String) : Tree

        /** Opens the "Move under..." choice for the project. */
        data class OpenMovePicker(val projectId: String) : Tree

        /** Narrows the choice to the projects whose path holds [text]; an empty text shows them all. */
        data class SearchMovePicker(val text: String) : Tree
        data object CloseMovePicker : Tree
    }

    /** The collection as a table ([CollectionState.table]). */
    sealed interface Table : SectionChange {
        /** Fills [CollectionState.table] from now on; a screen without a table never asks for it. */
        data object Show : Table

        /**
         * Orders the rows by the column [propertyKey], with no groups but those of the section property, or, with
         * `null`, as the collection orders them itself.
         */
        data class Sort(val propertyKey: String?, val descending: Boolean) : Table

        /** A change of the items [itemIds]. */
        sealed interface Edit : Table {
            val itemIds: List<String>
        }

        /**
         * Writes what the person typed into a text, long text, link, date, time or number property, read by the
         * property's kind: an empty text clears it, and one that is no such value changes nothing. Of the title, a
         * blank text changes nothing. [shown] is the text the person began to type over, by the id of each item that
         * shows another one by now.
         */
        data class SetText(
            override val itemIds: List<String>,
            val propertyKey: String,
            val text: String,
            val shown: Map<String, String> = emptyMap(),
        ) : Edit

        /** Writes a number property; `null` clears it. */
        data class SetNumber(override val itemIds: List<String>, val propertyKey: String, val number: Double?) : Edit
        data class SetFlag(override val itemIds: List<String>, val propertyKey: String, val on: Boolean) : Edit

        /** Writes a select (one key or none) or multi-select (any number of keys). */
        data class SetChoices(override val itemIds: List<String>, val propertyKey: String, val keys: List<String>) :
            Edit

        /**
         * Chooses [added] and takes [removed] away in a select or multi-select, each item keeping the other choices it
         * holds; a select holds one choice.
         */
        data class ChangeChoices(
            override val itemIds: List<String>,
            val propertyKey: String,
            val added: List<String>,
            val removed: List<String>,
        ) : Edit

        /** Moves the items to the trash. */
        data class Delete(override val itemIds: List<String>) : Edit

        /** The answer to [CollectionState.closeOffer]. */
        sealed interface Subprojects : Table {
            /** Sets every active project below the closed one to its status. */
            data object Close : Subprojects

            /** Leaves them as they are. */
            data object Leave : Subprojects
        }
    }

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
