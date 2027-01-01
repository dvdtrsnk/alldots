package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.ProjectMoveOutcome
import cz.alldots.app.domain.PropertyOption
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.ShownTarget
import cz.alldots.app.domain.UpdatePropertyOption
import cz.alldots.app.domain.map

/** Stores the creates, edits and deletes of the items of a collection in the undo center once the server has them. */
internal class CollectionUndo(
    private val reads: CollectionReads,
    private val writes: CollectionWrites,
    private val items: ItemRepository,
    private val center: UndoCenter,
) {

    /** [before] holds the values the [changes] replaced, `null` for a property that had none. */
    suspend fun edited(
        database: CollectionDatabase,
        itemId: String,
        before: Map<String, FieldValue?>,
        changes: Map<String, FieldValue?>,
    ) {
        center.record(
            UndoKind.EDIT_ITEM,
            undo = update(database, itemId, before, over = changes),
            redo = update(database, itemId, changes, over = before),
        )
    }

    /** One step that changed several items: [undone] and [redone] hold a write for each; none is no step. */
    suspend fun record(kind: UndoKind, undone: List<UndoWrite>, redone: List<UndoWrite>) {
        if (undone.isNotEmpty()) center.record(kind, undo = undone.inOrder(), redo = redone.inOrder())
    }

    suspend fun deleted(itemIds: List<String>) = record(
        UndoKind.DELETE_ITEM,
        undone = itemIds.map { id -> { items.restore(id) } },
        redone = itemIds.map { id -> { writes.delete(id) } },
    )

    /** A project put under [after], or at the top for `null`, from under [before]. */
    suspend fun moved(projectId: String, before: String?, after: String?) {
        center.record(
            UndoKind.MOVE_ITEM,
            undo = move(projectId, before, from = after),
            redo = move(projectId, after, from = before),
        )
    }

    /** A choice of a property written as [after] over [before]; the schema is read again after either. */
    suspend fun choiceEdited(property: CollectionProperty, key: String, label: String?, color: String?, icon: String?) {
        val before = property.options.firstOrNull { it.key == key } ?: return
        val after = before.copy(
            label = label ?: before.label,
            color = color ?: before.color,
            icon = icon ?: before.icon,
        )
        center.record(UndoKind.EDIT_ITEM, undo = option(property, before), redo = option(property, after))
    }

    suspend fun deleted(itemId: String) {
        center.record(UndoKind.DELETE_ITEM, undo = { items.restore(itemId) }, redo = { writes.delete(itemId) })
    }

    suspend fun created(itemId: String) {
        center.record(UndoKind.ADD_ITEM, undo = { writes.delete(itemId) }, redo = { items.restore(itemId) })
    }

    private fun move(projectId: String, parentId: String?, from: String?): UndoWrite = {
        when (val moved = writes.moveProject(projectId, parentId, over = ShownTarget(from))) {
            is RepositoryResult.Failure -> moved
            is RepositoryResult.Content -> when (moved.value) {
                ProjectMoveOutcome.Moved -> RepositoryResult.Content(Unit)
                // Undo asks no question, so a step that would change who sees the project is not taken.
                is ProjectMoveOutcome.Refused,
                is ProjectMoveOutcome.NeedsItemMove,
                is ProjectMoveOutcome.RefusedBySharing,
                -> RepositoryResult.Failure(FailureKind.REJECTED)
            }
        }
    }

    private fun option(property: CollectionProperty, value: PropertyOption): UndoWrite = {
        UpdatePropertyOption(reads, writes)(property, value.key, value.label, value.color, value.icon).map { }
    }

    /**
     * Writes [values] where the step left [over]. It reads the item as it is now, so the write names its version and
     * a change made since to another property is kept; in a space one made since to the same property is kept too,
     * and the write refused.
     */
    fun update(
        database: CollectionDatabase,
        itemId: String,
        values: Map<String, FieldValue?>,
        over: Map<String, FieldValue?>,
    ): UndoWrite = {
        when (val read = reads.item(itemId, emptyList())) {
            is RepositoryResult.Failure -> read
            is RepositoryResult.Content -> writes.update(database, itemId, read.value.version, values, over).map { }
        }
    }
}
