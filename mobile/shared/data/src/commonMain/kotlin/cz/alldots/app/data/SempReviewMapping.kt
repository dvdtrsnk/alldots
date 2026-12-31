package cz.alldots.app.data

import cz.alldots.app.domain.SempChangeKind
import cz.alldots.app.domain.SempRevertConflict
import cz.alldots.app.domain.SempRevertResult
import cz.alldots.app.domain.SempReview
import cz.alldots.app.domain.SempReviewMark
import cz.alldots.app.domain.SempReviewProperty
import cz.alldots.app.domain.SempReviewSegment
import cz.alldots.app.domain.Tenant

/** `null` for a change this app does not know, or a mark, as neither can be shown truthfully. */
internal fun SempReviewDto.toDomain(): SempReview? {
    val changeKind = changeKind(change)
    val marked = segments.mapNotNull { segment -> MARKS[segment.mark]?.let { SempReviewSegment(it, segment.markdown) } }
    if (changeKind == null || marked.size != segments.size) return null
    return SempReview(
        itemId = itemId,
        databaseId = databaseId,
        databaseKey = databaseKey,
        tenant = spaceId?.let(Tenant::Space) ?: Tenant.Personal,
        title = title,
        change = changeKind,
        revertible = revertible,
        revertedAt = revertedAt,
        properties = properties.map { SempReviewProperty(it.key, it.label, it.before, it.after) },
        segments = marked,
    )
}

private val MARKS = mapOf(
    "same" to SempReviewMark.SAME,
    "added" to SempReviewMark.ADDED,
    "changed" to SempReviewMark.CHANGED,
    "removed" to SempReviewMark.REMOVED,
)

internal fun SempRevertDto.toDomain() = SempRevertResult(
    revertedAt = revertedAt,
    reverted = reverted,
    conflicts = conflicts.map { SempRevertConflict(it.itemId, it.reason == "changedSince") },
)

internal fun changeKind(change: String): SempChangeKind? = when (change) {
    "created" -> SempChangeKind.CREATED
    "updated" -> SempChangeKind.UPDATED
    "deleted" -> SempChangeKind.DELETED
    "restored" -> SempChangeKind.RESTORED
    "revised" -> SempChangeKind.REVISED
    else -> null
}
