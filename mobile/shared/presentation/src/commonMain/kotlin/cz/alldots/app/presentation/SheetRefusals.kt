package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.LockRefusal
import cz.alldots.app.domain.SpaceAccess

/**
 * The writes to the event of a Podrobnosti sheet that the server refused for its calendar, each shown once: the ones
 * since the sheet opened, also of a write that waited in the queue and was refused after the sheet took its change for
 * written. [event] names the event a refusal is counted by.
 */
internal class SheetRefusals(private val access: SpaceAccess?, private val event: () -> String) {

    /** The refusals that need no message: from before the sheet, or shown. */
    private var seenBindings = access?.bindingRefusals?.value.orEmpty()
    private var seenLocks = access?.lockRefusals?.value.orEmpty()

    /** How many writes of the event were refused so far. */
    fun count(): Int = access?.let {
        (it.bindingRefusals.value[event()] ?: 0) + (it.lockRefusals.value[event()] ?: 0)
    } ?: 0

    /** Whether a write was refused, since the last asking, because the event is synced with another member's calendar. */
    fun takeBinding(): Boolean {
        val refusals = access?.bindingRefusals?.value.orEmpty()
        val fresh = refusals[event()] != seenBindings[event()]
        if (fresh) seenBindings = refusals
        return fresh
    }

    /** [takeBinding] for a write refused because the event's calendar decides. */
    fun takeLock(): Boolean {
        val refusals = access?.lockRefusals?.value.orEmpty()
        val fresh = refusals[event()] != seenLocks[event()]
        if (fresh) seenLocks = refusals
        return fresh
    }
}

internal fun SheetRefusals.showBinding(host: FlowHost<ItemDetailsState, ItemDetailsEffect>) {
    if (takeBinding()) host.update { it.copy(bindingRefused = true) }
}

internal fun SheetRefusals.showLock(host: FlowHost<ItemDetailsState, ItemDetailsEffect>): Boolean {
    val refused = takeLock()
    if (refused) host.update { it.copy(refusal = LockRefusal.EVENT_LOCKED) }
    return refused
}

internal fun SheetRefusals.showFailure(
    host: FlowHost<ItemDetailsState, ItemDetailsEffect>,
    kind: FailureKind,
    before: Int,
) {
    if (count() == before) return host.update { it.copy(notice = Failed(kind)) }
    showBinding(host)
    showLock(host)
}
