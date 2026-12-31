package cz.alldots.app.presentation

sealed interface ItemAction {
    /** Brings what [ItemState.bring] asks about into the shared project and links the copy. */
    data object ConfirmBring : ItemAction

    /** Writes the person's own link instead, which only they see. */
    data object LinkOnlyForMe : ItemAction

    data object DismissBring : ItemAction

    /** Takes the health record of [ItemState.question] out of its project for everybody. */
    data object ConfirmTakeOut : ItemAction

    data object DismissTakeOut : ItemAction

    data object Retry : ItemAction

    /** Reads the item again over what is on screen, for when the screen appears again. */
    data object Refresh : ItemAction
    data object DismissWriteFailure : ItemAction

    /** Sends the move offered in [ItemState.move]. */
    data object ConfirmMove : ItemAction

    data object DismissMove : ItemAction

    /** What only a project has: its subprojects. */
    sealed interface Project : ItemAction {
        /**
         * Counts what is tied to the projects below this one as well (`true`, the default) or only what is tied to it
         * ("Only this project"); the related collections are read again.
         */
        data class SetIncludeSubprojects(val include: Boolean) : Project

        /** Sets the status the project was just given on every subproject that is still active, one write each. */
        data object CloseSubprojects : Project

        /** Leaves the active subprojects as they are. */
        data object DismissCloseOffer : Project
    }

    /**
     * Writes to the item's properties and values, one after the other: an edit made while another is being written, or
     * before the item is read, waits for its turn. A value set again while it waits is written once, as it was set
     * last.
     */
    sealed interface Edit : ItemAction {
        /**
         * Writes the title, sent when the person submits it. [shown] is the title they began to type over, passed when
         * the item has another one by now.
         */
        data class Rename(val title: String, val shown: String? = null) : Edit

        /**
         * Writes what the person typed into a text, long text, link, date, time or number property, read by the
         * property's kind; an empty text clears it, and one that is no such value changes nothing. [shown] is the text
         * they began to type over, passed when the property shows another one by now.
         */
        data class SetText(val propertyKey: String, val text: String, val shown: String? = null) : Edit

        /** Writes a number property; `null` clears it. [shown] is what [SetText] says. */
        data class SetNumber(val propertyKey: String, val number: Double?, val shown: String? = null) : Edit
        data class SetFlag(val propertyKey: String, val on: Boolean) : Edit

        /**
         * Writes a member property: exactly these members, from the member picker; none clears it. [shown] are the ones
         * the picker opened with.
         */
        data class SetMembers(
            val propertyKey: String,
            val userIds: List<String>,
            val shown: List<String>? = null,
        ) : Edit

        /**
         * Writes a select (one key or none) or multi-select (any number of keys). [shown] are the ones the person chose
         * over, passed when the property holds others by now.
         */
        data class SetChoices(val propertyKey: String, val keys: List<String>, val shown: List<String>? = null) : Edit

        /** Chooses [key] in a select or multi-select, or takes it away when the item holds it once the edit is due. */
        data class ToggleChoice(val propertyKey: String, val key: String) : Edit

        /** Writes a choice of the select or multi-select [propertyKey] itself, for every item of the database. */
        sealed interface Choice : Edit {
            val propertyKey: String
        }

        /**
         * Adds a new choice named [label] to a select or multi-select and sets it on the item, a multi-select keeping
         * the choices it holds; a blank name changes nothing.
         */
        data class AddChoice(override val propertyKey: String, val label: String) : Choice

        /** Renames the choice [key] to [label]; a blank name changes nothing. */
        data class RenameChoice(override val propertyKey: String, val key: String, val label: String) : Choice

        /** Gives the choice [key] the [color] (`#RRGGBB`). */
        data class RecolorChoice(override val propertyKey: String, val key: String, val color: String) : Choice

        /** Removes the choice [key], and with it the key from every item that holds it. */
        data class RemoveChoice(override val propertyKey: String, val key: String) : Choice

        /** Ends the link that makes a value follow its source; the value stays as the item's own. */
        data class Unlink(val propertyKey: String) : Edit

        /** Makes the value follow its source again. */
        data class Relink(val propertyKey: String) : Edit

        /** Points a relation at the item [targetId], beside the others or in place of the one it holds. */
        data class AddTarget(val propertyKey: String, val targetId: String) : Edit
        data class RemoveTarget(val propertyKey: String, val targetId: String) : Edit
    }

    /** Points a relation at another item. */
    sealed interface Picker : ItemAction {
        data class Open(val propertyKey: String) : Picker
        data class Search(val text: String) : Picker

        /** Closes the picker and points its relation at the item, as [Edit.AddTarget] does. */
        data class Choose(val targetId: String) : Picker
        data object Close : Picker
    }

    sealed interface Page : ItemAction {
        /** Writes [markdown] to the item's page, made from the Markdown [base] shown at [version]. */
        data class Save(val markdown: String, val version: String, val base: String) : Page
        data object Reload : Page
    }

    sealed interface Preview : ItemAction {
        data class Load(val propertyKey: String) : Preview
        data object Close : Preview
    }

    sealed interface Deletion : ItemAction {
        data object Request : Deletion
        data object Cancel : Deletion
        data object Confirm : Deletion
    }

    sealed interface Navigate : ItemAction {
        data class OpenRelated(val databaseId: String, val projectId: String? = null) : Navigate
        data class OpenTarget(val id: String, val databaseKey: String?) : Navigate

        /** Opens an item only the person sees, in their own tenant. */
        data class OpenPersonalLink(val itemId: String, val databaseKey: String?) : Navigate

        /** Opens a page of [ItemState.returnedPages] as a subpage of the notes opens. */
        data class OpenReturnedPage(val id: String) : Navigate
    }
}
