package cz.alldots.app.presentation

/**
 * The edits of an item that wait for the write before them, in the order they were made. A later value of the same
 * property, or a later name, takes the place of one that waits.
 */
internal class WaitingEdits {
    private val edits = ArrayDeque<ItemAction.Edit>()

    val isEmpty: Boolean get() = edits.isEmpty()

    fun add(edit: ItemAction.Edit) {
        edit.replaced?.let { value -> edits.removeAll { it.replaced == value } }
        edits += edit
    }

    fun next(): ItemAction.Edit? = edits.removeFirstOrNull()

    fun clear() = edits.clear()

    /** The value the edit sets whatever it was before; `null` for an edit that builds on the ones before it. */
    private val ItemAction.Edit.replaced: Any?
        get() = when (this) {
            is ItemAction.Edit.Rename -> ItemAction.Edit.Rename::class
            is ItemAction.Edit.SetText -> propertyKey
            is ItemAction.Edit.SetNumber -> propertyKey
            is ItemAction.Edit.SetFlag -> propertyKey
            is ItemAction.Edit.SetChoices -> propertyKey
            is ItemAction.Edit.ToggleChoice, is ItemAction.Edit.Choice, is ItemAction.Edit.Unlink,
            is ItemAction.Edit.Relink, is ItemAction.Edit.AddTarget, is ItemAction.Edit.RemoveTarget,
            -> null
        }
}
