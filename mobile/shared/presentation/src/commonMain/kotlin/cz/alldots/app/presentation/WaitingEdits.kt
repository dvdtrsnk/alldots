package cz.alldots.app.presentation

/**
 * The edits of an item that wait for the write before them, in the order they were made. A value followed by a later
 * one of the same property, or a name by a later name, is not written.
 */
internal class WaitingEdits {
    private val edits = ArrayDeque<ItemAction.Edit>()

    val isEmpty: Boolean get() = edits.isEmpty()

    fun add(edit: ItemAction.Edit) {
        edits += edit
    }

    /** The next edit to write. One that [changes] nothing, as a blank name, replaces none before it. */
    fun next(changes: (ItemAction.Edit) -> Boolean): ItemAction.Edit? {
        while (true) {
            val edit = edits.removeFirstOrNull() ?: return null
            val value = edit.replaced
            if (value == null || edits.none { it.replaced == value && changes(it) }) return edit
        }
    }

    fun clear() = edits.clear()

    /** The value the edit sets whatever it was before; `null` for an edit that builds on the ones before it. */
    private val ItemAction.Edit.replaced: Any?
        get() = when (this) {
            is ItemAction.Edit.Rename -> ItemAction.Edit.Rename::class
            is ItemAction.Edit.SetText -> propertyKey
            is ItemAction.Edit.SetNumber -> propertyKey
            is ItemAction.Edit.SetFlag -> propertyKey
            is ItemAction.Edit.SetMembers -> propertyKey
            is ItemAction.Edit.SetChoices -> propertyKey
            is ItemAction.Edit.ToggleChoice, is ItemAction.Edit.Choice, is ItemAction.Edit.Unlink,
            is ItemAction.Edit.Relink, is ItemAction.Edit.AddTarget, is ItemAction.Edit.RemoveTarget,
            -> null
        }
}
