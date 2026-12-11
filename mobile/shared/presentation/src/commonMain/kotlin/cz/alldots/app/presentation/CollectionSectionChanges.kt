package cz.alldots.app.presentation

/** Where a section change goes: a move of an item to [moves], an edit of the choice a section stands for to [edits]. */
internal class CollectionSectionChanges(
    private val moves: CollectionSectionMoves,
    private val edits: CollectionSectionEdits,
) {
    fun handle(action: CollectionAction.SectionChange) {
        when (action) {
            is CollectionAction.MoveToSection -> moves.move(action)
            is CollectionAction.EditSection -> edits.edit(action)
        }
    }

    fun cancel() {
        moves.cancel()
        edits.cancel()
    }
}
