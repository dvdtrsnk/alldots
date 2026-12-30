package cz.alldots.app.presentation

import cz.alldots.app.domain.SempChange
import cz.alldots.app.domain.SempChangeKind
import cz.alldots.app.domain.SempMessage
import cz.alldots.app.domain.spaceId

internal fun SempMessage.toUndo(data: SempThreadData): SempUndo? {
    val conflicts = data.reverted[id]
    val phase = when {
        conflicts != null || changes.any { it.revertedAt != null } -> SempUndoPhase.UNDONE
        id in data.reverting -> SempUndoPhase.UNDOING
        changes.any { it.revertible } -> SempUndoPhase.AVAILABLE
        else -> return null
    }
    return SempUndo(phase, conflicts ?: 0)
}

internal fun SempChange.toCard(reverted: Boolean) = SempChangeCard(
    itemId = itemId,
    databaseId = databaseId,
    databaseKey = databaseKey,
    kind = targetKindOf(databaseKey),
    change = kind.toChangeType(),
    label = label,
    active = active,
    spaceId = tenant?.spaceId,
    // Taken back there is nothing left to mark, and a deleted item has no page to mark it in.
    reviewable = reviewable && !reverted && kind != SempChangeKind.DELETED,
    reverted = reverted,
)

internal fun SempChangeKind.toChangeType(): SempChangeType = when (this) {
    SempChangeKind.CREATED -> SempChangeType.CREATED
    SempChangeKind.UPDATED -> SempChangeType.UPDATED
    SempChangeKind.DELETED -> SempChangeType.DELETED
    SempChangeKind.RESTORED -> SempChangeType.RESTORED
    SempChangeKind.REVISED -> SempChangeType.REVISED
}
