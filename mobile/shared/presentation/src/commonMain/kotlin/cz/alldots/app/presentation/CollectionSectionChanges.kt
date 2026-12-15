package cz.alldots.app.presentation

/**
 * Where a section change goes: a move of an item to [moves], an edit of the choice a section stands for to [edits], a
 * project's place in the tree of the all-projects list to [tree].
 */
internal class CollectionSectionChanges(
    private val tree: CollectionTreeFlow,
    private val moves: CollectionSectionMoves,
    private val edits: CollectionSectionEdits,
) {
    fun handle(action: CollectionAction.SectionChange) {
        when (action) {
            is CollectionAction.MoveToSection -> moves.move(action)
            is CollectionAction.EditSection -> edits.edit(action)
            is CollectionAction.Tree -> tree.handle(action)
        }
    }

    fun cancel() {
        moves.cancel()
        edits.cancel()
    }
}
