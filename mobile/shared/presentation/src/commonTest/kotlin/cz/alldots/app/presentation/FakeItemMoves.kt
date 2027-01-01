package cz.alldots.app.presentation

import cz.alldots.app.domain.ItemMoveOutcome
import cz.alldots.app.domain.ItemMovePreview
import cz.alldots.app.domain.ItemMoveRepository
import cz.alldots.app.domain.ItemMoveResult
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant

/** Moves between tenants that all change the audience and succeed; [calls] is what was asked. */
class FakeItemMoves : ItemMoveRepository {
    val calls = mutableListOf<String>()

    /** Run before a preview is answered, to hold it back. */
    var beforePreview: suspend (String?) -> Unit = {}

    override suspend fun preview(
        itemId: String,
        from: Tenant,
        projectId: String?,
    ): RepositoryResult<ItemMoveOutcome<ItemMovePreview>> {
        heldBack()?.let { return it }
        calls += "preview $itemId $projectId"
        beforePreview(projectId)
        return RepositoryResult.Content(ItemMoveOutcome.Done(ItemMovePreview(true, null)))
    }

    override suspend fun move(
        itemId: String,
        from: Tenant,
        projectId: String?,
        to: Tenant,
    ): RepositoryResult<ItemMoveOutcome<ItemMoveResult>> {
        heldBack()?.let { return it }
        calls += "move $itemId $projectId $to"
        return RepositoryResult.Content(ItemMoveOutcome.Done(ItemMoveResult.Moved))
    }
}
