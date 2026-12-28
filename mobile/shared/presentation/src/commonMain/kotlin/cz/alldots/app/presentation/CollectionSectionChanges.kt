package cz.alldots.app.presentation

/**
 * Where a section change goes: a move of an item to [moves], an edit of the choice a section stands for to [edits], a
 * project's place in the tree of the all-projects list to [tree], what a table shows and edits to [table], which
 * makes the [offers] to close the projects below one.
 */
internal class CollectionSectionChanges(
    private val tree: CollectionTreeFlow,
    private val moves: CollectionSectionMoves,
    private val edits: CollectionSectionEdits,
    private val table: CollectionTableFlow,
    private val offers: CollectionCloseOffers,
) {
    fun handle(action: CollectionAction.SectionChange) {
        when (action) {
            is CollectionAction.MoveToSection -> moves.move(action)
            is CollectionAction.EditSection -> edits.edit(action)
            is CollectionAction.Tree -> tree.handle(action)
            is CollectionAction.Table -> table.handle(action)
        }
    }

    fun cancel() {
        moves.cancel()
        edits.cancel()
        offers.cancel()
    }
}
