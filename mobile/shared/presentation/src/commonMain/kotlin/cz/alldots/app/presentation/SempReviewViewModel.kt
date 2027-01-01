package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.LoadSempReview
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.RevertSempChanges
import cz.alldots.app.domain.SempChangeMarks
import cz.alldots.app.domain.SempMarkedChanges
import cz.alldots.app.domain.SempRevertNotice
import cz.alldots.app.domain.SempReverts
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChangedBy
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class SempReviewPhase { HIDDEN, LOADING, READY, ERROR }

/** A property the reply changed, in the server's words; `null` where it had or has no value. */
data class SempReviewField(val key: String, val label: String, val before: String?, val after: String?)

/**
 * The bar over a page that shows what a reply changed in it; [SempReviewPhase.HIDDEN] while no page does. [fields] are
 * the changed properties. [canRevert] takes back every change of the reply; [conflicts] counts the items a revert did
 * not take back whole.
 */
data class SempReviewState(
    val phase: SempReviewPhase = SempReviewPhase.HIDDEN,
    /** The marked item, so a host shows the bar only over its page. */
    val itemId: String? = null,
    val failure: FailureKind? = null,
    val title: String? = null,
    val databaseKey: String? = null,
    val fields: List<SempReviewField> = emptyList(),
    val canRevert: Boolean = false,
    val reverting: Boolean = false,
    val reverted: Boolean = false,
    val conflicts: Int = 0,
    val revertFailed: Boolean = false,
)

sealed interface SempReviewAction {
    data object Retry : SempReviewAction

    data object Revert : SempReviewAction

    /** Takes the marks off the page. */
    data object Done : SempReviewAction

    /** The page of [itemId] is no longer shown, which ends the marks if they are its. */
    data class Left(val itemId: String) : SempReviewAction
}

class SempReviewViewModel internal constructor(
    private val marks: SempChangeMarks,
    private val loadReview: LoadSempReview,
    private val revertChanges: RevertSempChanges,
    reverts: SempReverts,
) : ScreenViewModel<SempReviewState, SempReviewAction, Nothing>(SempReviewState()) {

    /** Counts what asks for the marked review to be read again: a retry, and an undo that overtook the read. */
    private val rereads = MutableStateFlow(0)

    /** The undo that left the marked item partly as it is, kept while its reply and item stay marked. */
    private var takenBack: TakenBack? = null

    override val lifelong: (SempReviewState) -> SempReviewState
        get() = { state ->
            takenBack?.let { state.copy(reverted = true, canRevert = false, conflicts = it.conflicts) } ?: state
        }

    init {
        viewModelScope.launch {
            // One pipeline for the first read and every reread: a newer one, or other marks, cancels the one in flight.
            val marked = marks.current.distinctUntilChangedBy { it?.messageId to it?.itemId }
            combine(marked, rereads) { shown, _ -> shown }.collectLatest { load(it) }
        }
        viewModelScope.launch {
            reverts.notices.collect { notice -> marks.current.value?.let { took(notice, it) } }
        }
    }

    override fun onAction(action: SempReviewAction) {
        if (isClosed) return
        when (action) {
            SempReviewAction.Retry -> rereads.update { it + 1 }
            SempReviewAction.Revert -> revert()
            SempReviewAction.Done -> marks.end()
            is SempReviewAction.Left -> marks.left(action.itemId)
        }
    }

    private suspend fun load(marked: SempMarkedChanges?) {
        takenBack = takenBack?.takeIf { it.messageId == marked?.messageId && it.itemId == marked.itemId }
        if (marked == null) {
            update { SempReviewState() }
            return
        }
        update { SempReviewState(SempReviewPhase.LOADING, marked.itemId) }
        val result = guarded { loadReview(marked.messageId, marked.itemId) }
        currentCoroutineContext().ensureActive()
        when (result) {
            is RepositoryResult.Content -> {
                val review = result.value
                update {
                    SempReviewState(
                        phase = SempReviewPhase.READY,
                        itemId = marked.itemId,
                        title = review.title,
                        databaseKey = review.databaseKey,
                        fields = review.properties.map { SempReviewField(it.key, it.label, it.before, it.after) },
                        canRevert = review.canRevert,
                        reverted = review.revertedAt != null,
                    )
                }
                marks.loaded(marked.copy(review = null), review)
            }
            is RepositoryResult.Failure ->
                update { SempReviewState(SempReviewPhase.ERROR, marked.itemId, result.kind) }
            null -> update { SempReviewState(SempReviewPhase.ERROR, marked.itemId) }
        }
    }

    private fun revert() {
        val current = state.value
        val marked = marks.current.value ?: return
        if (!current.canRevert || current.reverting) return
        update { it.copy(reverting = true, revertFailed = false) }
        viewModelScope.launch {
            val result = guarded { revertChanges(marked.messageId) }
            currentCoroutineContext().ensureActive()
            // The marks may have moved on; the answer then says nothing about the page now shown.
            val shown = marks.current.value
            if (shown?.messageId != marked.messageId || shown.itemId != marked.itemId) return@launch
            val reverted = (result as? RepositoryResult.Content)?.value
            if (reverted == null) {
                update { it.copy(reverting = false, revertFailed = true) }
                return@launch
            }
            took(reverted.notice(marked.messageId), shown)
        }
    }

    /** The reply was taken back, here or in the chat. Marks of changes that are gone would mislead. */
    private fun took(notice: SempRevertNotice, marked: SempMarkedChanges) {
        if (notice.messageId != marked.messageId) return
        when {
            notice.wroteNothing -> update { it.copy(reverting = false, revertFailed = true) }
            marked.itemId !in notice.conflicted -> marks.end()
            else -> {
                takenBack = TakenBack(marked.messageId, marked.itemId, notice.conflicted.size)
                // A read started before the undo may answer what the page was, so it is dropped for a new one.
                if (state.value.phase == SempReviewPhase.LOADING) rereads.update { it + 1 }
                update { it.copy(reverting = false) }
            }
        }
    }
}

/** An undo of the reply [messageId] that did not take [itemId] back whole, [conflicts] items in all. */
private class TakenBack(val messageId: String, val itemId: String, val conflicts: Int)
