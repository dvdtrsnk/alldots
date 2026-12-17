package cz.alldots.app.presentation

import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map

/** Stores the creates, edits and deletes of the items of a collection in the undo center once the server has them. */
internal class CollectionUndo(
    private val reads: CollectionReads,
    private val writes: CollectionWrites,
    private val items: ItemRepository,
    private val center: UndoCenter,
) {

    /** [before] holds the values the [changes] replaced, `null` for a property that had none. */
    fun edited(
        database: CollectionDatabase,
        itemId: String,
        before: Map<String, FieldValue?>,
        changes: Map<String, FieldValue?>,
    ) {
        center.record(
            UndoKind.EDIT_ITEM,
            undo = update(database, itemId, before),
            redo = update(database, itemId, changes),
        )
    }

    fun deleted(itemId: String) {
        center.record(UndoKind.DELETE_ITEM, undo = { items.restore(itemId) }, redo = { writes.delete(itemId) })
    }

    fun created(itemId: String) {
        center.record(UndoKind.ADD_ITEM, undo = { writes.delete(itemId) }, redo = { items.restore(itemId) })
    }

    /** Reads the item as it is now, so the write names its version and a change made since is kept. */
    private fun update(database: CollectionDatabase, itemId: String, values: Map<String, FieldValue?>): UndoWrite = {
        when (val read = reads.item(itemId, emptyList())) {
            is RepositoryResult.Failure -> read
            is RepositoryResult.Content -> writes.update(database, itemId, read.value.version, values).map { }
        }
    }
}
