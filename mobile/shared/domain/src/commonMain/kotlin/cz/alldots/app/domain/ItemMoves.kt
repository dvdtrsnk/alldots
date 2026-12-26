package cz.alldots.app.domain

import cz.alldots.app.core.BlockingEvent
import cz.alldots.app.core.ItemMoveRefusal
import cz.alldots.app.core.ProjectSharingContents

/** What a move would do: whether other people see the item afterwards, and what happens with its content. */
data class ItemMovePreview(val changesAudience: Boolean, val contents: ProjectSharingContents?)

/** How a move ended: the item is [Moved], or its files are being copied first. */
sealed interface ItemMoveResult {
    data object Moved : ItemMoveResult

    data class Preparing(val transferId: String) : ItemMoveResult
}

/** How a request about a move ended: [Done] with its answer, or [Refused]. */
sealed interface ItemMoveOutcome<out T> {
    data class Done<out T>(val value: T) : ItemMoveOutcome<T>

    data class Refused(
        val refusal: ItemMoveRefusal,
        /** The events that keep the item from being moved. */
        val events: List<BlockingEvent> = emptyList(),
    ) : ItemMoveOutcome<Nothing>
}

/**
 * Moving one item of the tenant `from` to the project `projectId`, or with `null` to the personal tenant without a
 * project. A move is never queued: without a connection it fails without having been sent.
 */
interface ItemMoveRepository {
    suspend fun preview(
        itemId: String,
        from: Tenant,
        projectId: String?,
    ): RepositoryResult<ItemMoveOutcome<ItemMovePreview>>

    /** [to] is the tenant of the project the item goes to. */
    suspend fun move(
        itemId: String,
        from: Tenant,
        projectId: String?,
        to: Tenant,
    ): RepositoryResult<ItemMoveOutcome<ItemMoveResult>>
}
