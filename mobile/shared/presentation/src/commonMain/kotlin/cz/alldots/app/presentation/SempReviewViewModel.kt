package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.LoadSempReview
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.RevertSempChanges
import cz.alldots.app.domain.SempChangeKind
import cz.alldots.app.domain.SempReverts
import cz.alldots.app.domain.SempReview
import cz.alldots.app.domain.SempReviewMark
import cz.alldots.app.domain.note.NoteDocument
import cz.alldots.app.domain.spaceId
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

enum class SempReviewPhase { LOADING, READY, ERROR }

enum class SempReviewBlockMark { SAME, ADDED, CHANGED, REMOVED }

/** A block of the page as it is drawn under review: what the reply did to it, and the block itself. */
data class SempReviewBlock(val mark: SempReviewBlockMark, val block: NoteEditorBlock)

/** A property the reply changed, in the server's words; `null` where it had or has no value. */
data class SempReviewField(val key: String, val label: String, val before: String?, val after: String?)

/**
 * What one reply did to one item, drawn as its page: the changed properties and the page's blocks in order, the
 * removed ones where they were. [canRevert] takes back every change of the reply; [conflicts] counts the items a
 * revert left as they are.
 */
data class SempReviewState(
    val phase: SempReviewPhase = SempReviewPhase.LOADING,
    val failure: FailureKind? = null,
    val title: String? = null,
    val databaseKey: String? = null,
    val kind: SempTargetKind = SempTargetKind.OTHER,
    val change: SempChangeType? = null,
    val fields: List<SempReviewField> = emptyList(),
    val blocks: List<SempReviewBlock> = emptyList(),
    val canRevert: Boolean = false,
    val reverting: Boolean = false,
    val reverted: Boolean = false,
    val conflicts: Int = 0,
    val revertFailed: Boolean = false,
)

sealed interface SempReviewAction {
    data object Retry : SempReviewAction

    data object Revert : SempReviewAction

    /** Ends the review and goes to the item itself. */
    data object Done : SempReviewAction
}

sealed interface SempReviewEffect {
    /** Leaves the review; the item is opened when it [itemExists]. */
    data class Close(
        val itemId: String,
        val databaseKey: String?,
        val spaceId: String?,
        val itemExists: Boolean,
    ) : SempReviewEffect
}

/** The changes the reply [messageId] made to the item [itemId]. */
class SempReviewViewModel internal constructor(
    private val messageId: String,
    private val itemId: String,
    private val loadReview: LoadSempReview,
    private val revertChanges: RevertSempChanges,
    reverts: SempReverts,
) : ScreenViewModel<SempReviewState, SempReviewAction, SempReviewEffect>(SempReviewState()) {
    private var loadJob: Job? = null
    private var review: SempReview? = null

    init {
        load()
        viewModelScope.launch {
            reverts.notices.collect { if (it.messageId == messageId) revertedElsewhere(it.conflicts) }
        }
    }

    override fun onAction(action: SempReviewAction) {
        if (isClosed) return
        when (action) {
            SempReviewAction.Retry -> load()
            SempReviewAction.Revert -> revert()
            SempReviewAction.Done -> leave()
        }
    }

    private fun load() {
        loadJob?.cancel()
        update { SempReviewState() }
        loadJob = viewModelScope.launch {
            val result = guarded { loadReview(messageId, itemId) }
            currentCoroutineContext().ensureActive()
            when (result) {
                is RepositoryResult.Content -> {
                    review = result.value
                    update { result.value.toState() }
                }
                is RepositoryResult.Failure -> update { SempReviewState(SempReviewPhase.ERROR, result.kind) }
                null -> update { SempReviewState(SempReviewPhase.ERROR) }
            }
        }
    }

    private fun revert() {
        val current = state.value
        if (!current.canRevert || current.reverting) return
        update { it.copy(reverting = true, revertFailed = false) }
        viewModelScope.launch {
            val result = guarded { revertChanges(messageId) }
            currentCoroutineContext().ensureActive()
            val reverted = (result as? RepositoryResult.Content)?.value
            if (reverted == null) {
                update { it.copy(reverting = false, revertFailed = true) }
                return@launch
            }
            update {
                it.copy(reverting = false, reverted = true, canRevert = false, conflicts = reverted.conflicts.size)
            }
            // The page shows the outcome; marks of changes that are gone would mislead.
            if (reverted.conflicts.isEmpty()) leave()
        }
    }

    /** The chat beside this page took the reply back; a revert asked for here ends by itself. */
    private fun revertedElsewhere(conflicts: Int) {
        if (state.value.reverting || state.value.reverted) return
        update { it.copy(reverted = true, canRevert = false, conflicts = conflicts) }
        if (conflicts == 0) leave()
    }

    private fun leave() {
        val shown = review ?: return
        val gone = if (state.value.reverted && state.value.conflicts == 0) {
            SempChangeKind.CREATED
        } else {
            SempChangeKind.DELETED
        }
        emit(SempReviewEffect.Close(shown.itemId, shown.databaseKey, shown.tenant.spaceId, shown.change != gone))
    }

    private fun SempReview.toState(): SempReviewState {
        var next = 0
        val marked = segments.filter { it.markdown.isNotBlank() }.flatMap { segment ->
            NoteDocument.read(segment.markdown) { "review-${next++}" }.map { segment.mark to it }
        }
        val blocks = marked.map { it.second }.toEditor()
        return SempReviewState(
            phase = SempReviewPhase.READY,
            title = title,
            databaseKey = databaseKey,
            kind = targetKindOf(databaseKey),
            change = change.toChangeType(),
            fields = properties.map { SempReviewField(it.key, it.label, it.before, it.after) },
            blocks = marked.zip(blocks) { (mark, _), block -> SempReviewBlock(mark.toBlockMark(), block) },
            canRevert = revertible && revertedAt == null,
            reverted = revertedAt != null,
        )
    }

    private fun SempReviewMark.toBlockMark() = when (this) {
        SempReviewMark.SAME -> SempReviewBlockMark.SAME
        SempReviewMark.ADDED -> SempReviewBlockMark.ADDED
        SempReviewMark.CHANGED -> SempReviewBlockMark.CHANGED
        SempReviewMark.REMOVED -> SempReviewBlockMark.REMOVED
    }
}
