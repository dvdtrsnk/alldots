package cz.alldots.app.presentation

import cz.alldots.app.domain.SempChange
import cz.alldots.app.domain.SempChangeKind
import cz.alldots.app.domain.SempMessage
import cz.alldots.app.domain.canRevert
import cz.alldots.app.domain.canReview
import cz.alldots.app.domain.isReverted
import cz.alldots.app.domain.spaceId

internal fun SempMessage.toUndo(data: SempThreadData): SempUndo? {
    val taken = data.reverted[id]
    val phase = when {
        taken != null || isReverted -> SempUndoPhase.UNDONE
        id in data.reverting -> SempUndoPhase.UNDOING
        canRevert -> SempUndoPhase.AVAILABLE
        else -> return null
    }
    return SempUndo(phase, taken?.conflicted?.size ?: 0)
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
    reviewable = canReview(reverted),
    reverted = reverted,
)

internal fun SempChangeKind.toChangeType(): SempChangeType = when (this) {
    SempChangeKind.CREATED -> SempChangeType.CREATED
    SempChangeKind.UPDATED -> SempChangeType.UPDATED
    SempChangeKind.DELETED -> SempChangeType.DELETED
    SempChangeKind.RESTORED -> SempChangeType.RESTORED
    SempChangeKind.REVISED -> SempChangeType.REVISED
}
