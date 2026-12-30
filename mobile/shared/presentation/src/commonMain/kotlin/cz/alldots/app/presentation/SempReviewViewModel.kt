package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.LoadSempReview
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.RevertSempChanges
import cz.alldots.app.domain.SempChangeMarks
import cz.alldots.app.domain.SempMarkedChanges
import cz.alldots.app.domain.SempReverts
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChangedBy
import kotlinx.coroutines.launch

enum class SempReviewPhase { HIDDEN, LOADING, READY, ERROR }

/** A property the reply changed, in the server's words; `null` where it had or has no value. */
data class SempReviewField(val key: String, val label: String, val before: String?, val after: String?)

/**
 * The bar over a page that shows what a reply changed in it; [SempReviewPhase.HIDDEN] while no page does. [fields] are
 * the changed properties. [canRevert] takes back every change of the reply; [conflicts] counts the items a revert left
 * as they are.
 */
data class SempReviewState(
    val phase: SempReviewPhase = SempReviewPhase.HIDDEN,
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

    init {
        viewModelScope.launch {
            marks.current.distinctUntilChangedBy { it?.messageId to it?.itemId }.collectLatest { load(it) }
        }
        viewModelScope.launch {
            reverts.notices.collect { if (it.messageId == marks.current.value?.messageId) took(it.conflicts) }
        }
    }

    override fun onAction(action: SempReviewAction) {
        if (isClosed) return
        when (action) {
            SempReviewAction.Retry -> viewModelScope.launch { load(marks.current.value) }
            SempReviewAction.Revert -> revert()
            SempReviewAction.Done -> marks.end()
            is SempReviewAction.Left -> marks.left(action.itemId)
        }
    }

    private suspend fun load(marked: SempMarkedChanges?) {
        if (marked == null) {
            update { SempReviewState() }
            return
        }
        update { SempReviewState(SempReviewPhase.LOADING) }
        val result = guarded { loadReview(marked.messageId, marked.itemId) }
        currentCoroutineContext().ensureActive()
        when (result) {
            is RepositoryResult.Content -> {
                val review = result.value
                update {
                    SempReviewState(
                        phase = SempReviewPhase.READY,
                        title = review.title,
                        databaseKey = review.databaseKey,
                        fields = review.properties.map { SempReviewField(it.key, it.label, it.before, it.after) },
                        canRevert = review.revertible && review.revertedAt == null,
                        reverted = review.revertedAt != null,
                    )
                }
                marks.loaded(marked.copy(review = null), review)
            }
            is RepositoryResult.Failure -> update { SempReviewState(SempReviewPhase.ERROR, result.kind) }
            null -> update { SempReviewState(SempReviewPhase.ERROR) }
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
            val reverted = (result as? RepositoryResult.Content)?.value
            if (reverted == null) {
                update { it.copy(reverting = false, revertFailed = true) }
                return@launch
            }
            took(reverted.conflicts.size)
        }
    }

    /** The reply was taken back, here or in the chat. Marks of changes that are gone would mislead. */
    private fun took(conflicts: Int) {
        if (conflicts == 0) {
            marks.end()
        } else {
            update {
                it.copy(reverting = false, reverted = true, canRevert = false, conflicts = conflicts)
            }
        }
    }
}
