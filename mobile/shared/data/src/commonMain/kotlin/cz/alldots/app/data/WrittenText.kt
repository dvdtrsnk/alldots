package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.ChangeKind

/**
 * The lines of [text] that [base] does not hold, in order, equal lines counted: what a person wrote themselves, without
 * what others wrote before. The whole text without a base.
 */
internal fun writtenBeyond(base: String?, text: String): String {
    if (base == null) return text
    val known = base.lines().groupingBy { it }.eachCount().toMutableMap()
    return text.lines().filter { line ->
        val count = known[line] ?: 0
        if (count > 0) known[line] = count - 1
        count == 0
    }.joinToString("\n")
}

/** The route a text of a page that was refused is recorded under. */
internal const val PAGE_TEXT_ROUTE = "PUT /api/items/:id/page.md"

/** The failure of a text of the page of [itemId] in [space] that cannot be sent; `null` when [text] says nothing. */
internal fun lostText(itemId: String, space: String?, text: String, at: String): QueuedWriteFailure? =
    text.takeIf { it.isNotBlank() }?.let {
        QueuedWriteFailure(
            route = PAGE_TEXT_ROUTE,
            kind = FailureKind.NOT_FOUND,
            at = at,
            change = ChangeKind.CHANGED,
            text = it,
            named = "text:${space ?: "personal"}:$itemId",
        )
    }

/** The lines of this text of a page that the person wrote, as they are listed once it cannot be sent. */
internal fun QueuedWrite.lostLines(at: String): QueuedWriteFailure? = pathItemId(path)?.let { itemId ->
    lostText(itemId, shownIn, writtenBeyond(refusedText?.recordedBase, body.orEmpty()), at)
}
