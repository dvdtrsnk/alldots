package cz.alldots.app.presentation

import cz.alldots.app.domain.FieldValue

/**
 * An [edit] that waits, with the values of the item its person saw: those [shown] when they made it, or what an own
 * edit before it wrote since. A property without a value is not in the map; the map is `null` when the item was not
 * read yet.
 */
internal class WaitingEdit(val edit: ItemAction.Edit, val shown: Map<String, FieldValue?>?)

/**
 * The edits of an item that wait for the write before them, in the order they were made, each with the values its
 * person saw. A value followed by a later one of the same property, or a name by a later name, is not written.
 */
internal class WaitingEdits {
    private val edits = ArrayDeque<WaitingEdit>()

    /** What own edits wrote since the item was read, which the values it is shown with do not hold. */
    private val own = mutableMapOf<String, FieldValue?>()

    val isEmpty: Boolean get() = edits.isEmpty()

    /** Whether an edit that gives or takes a target of [propertyKey] waits. */
    fun choosesTarget(propertyKey: String): Boolean = edits.any {
        val edit = it.edit
        (edit is ItemAction.Edit.AddTarget && edit.propertyKey == propertyKey) ||
            (edit is ItemAction.Edit.RemoveTarget && edit.propertyKey == propertyKey)
    }

    /** Keeps [edit], made while the item was shown with the values [shown], over what own edits wrote since. */
    fun add(edit: ItemAction.Edit, shown: Map<String, FieldValue?>?) {
        edits += WaitingEdit(edit, shown?.plus(own))
    }

    /** The person's edit before those that wait wrote [changes]: that is what they saw since, whatever was read. */
    fun written(changes: Map<String, FieldValue?>) {
        val later = edits.map { WaitingEdit(it.edit, it.shown?.plus(changes)) }
        edits.clear()
        edits += later
        own += changes
    }

    /** The item was read, so the values it is shown with hold what own edits wrote. */
    fun read() = own.clear()

    /**
     * The next edit to write. One that [changes] nothing, as a blank name, replaces none before it. An edit that is not
     * written leaves what its person saw to the one that replaces it, which was made over it; [titleKey] is the property
     * a name is written to.
     */
    fun next(titleKey: String?, changes: (ItemAction.Edit) -> Boolean): WaitingEdit? {
        while (true) {
            val edit = edits.removeFirstOrNull() ?: return null
            val value = edit.edit.replaced
            val later = edits.indexOfFirst { value != null && it.edit.replaced == value && changes(it.edit) }
            if (later < 0) return edit
            val key = value as? String ?: titleKey
            edits[later] = edits[later].let { WaitingEdit(it.edit, it.shown?.over(key, edit.shown)) }
        }
    }

    /** [this] with the value [seen] holds of [key]. */
    private fun Map<String, FieldValue?>.over(key: String?, seen: Map<String, FieldValue?>?) =
        if (key == null || seen == null) this else plus(key to seen[key])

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
