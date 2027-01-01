package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InboxItemRefusal
import cz.alldots.app.domain.ChangeKind
import cz.alldots.app.domain.OfflineStatusSource
import cz.alldots.app.domain.RefusedChange
import cz.alldots.app.domain.RefusedValue
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.noteText
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.launchIn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.flow.transformLatest
import kotlinx.coroutines.launch
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds

/** What a refused change did. */
enum class RefusedChangeKind { CREATED, CHANGED, DELETED, OTHER }

/**
 * One property that a refused change of a space did not write, since another member wrote it: what the [property] is
 * called, what the change set ([mine]) and what the other member has there ([theirs]). A text is empty for no value;
 * both are `null` for values that have no words, of which the list shows the property alone. Those of a note are the text
 * a person reads, not its Markdown.
 */
data class RefusedValueRow(val property: String, val mine: String?, val theirs: String?)

/**
 * A change the server refused: [id] names it for [SyncStatusAction.Retry] and [SyncStatusAction.Discard], [title] is
 * what its item is called when the device knew it, [kind] what it did, [reason] why it was refused. [inboxItem] is set
 * for a change of a captured Inbox item that was refused because its card is in a space, and [values] are what a change
 * of a space did not write over another member's. [text] is what the person wrote in a page that the server never took,
 * as a person reads it and `null` when it has no words, and only a change with [canRetry] can be sent again.
 */
data class RefusedChangeRow(
    val id: String,
    val title: String?,
    val kind: RefusedChangeKind,
    val reason: FailureKind,
    val inboxItem: InboxItemRefusal? = null,
    val values: List<RefusedValueRow> = emptyList(),
    val text: String? = null,
    val canRetry: Boolean = true,
)

/**
 * What a signed-in window tells of the changes it has not brought to the server: whether it is [offline], how many
 * changes are [waiting] to be sent, the captures of the Inbox among them, and the changes the server refused
 * ([refused], [failed] of them) since they were dismissed, oldest first. [lostOnSignOut] is how many changes a sign-out
 * would delete, for the question before it: those in the queue and the pages with a text the server does not hold, not
 * the captures. Until [known], what the device keeps of them has not been read and the rest says nothing.
 */
data class SyncStatusState(
    val offline: Boolean = false,
    val waiting: Int = 0,
    val failed: Int = 0,
    val refused: List<RefusedChangeRow> = emptyList(),
    val known: Boolean = false,
    val lostOnSignOut: Int = 0,
)

sealed interface SyncStatusAction {
    /** The person saw the refused changes; they are forgotten until another one is refused. */
    data object DismissFailures : SyncStatusAction

    /** Sends the refused change [id] once more; it shows again until the server answers it. */
    data class Retry(val id: String) : SyncStatusAction

    /** Forgets the refused change [id]; what it would have changed stays as the server holds it. */
    data class Discard(val id: String) : SyncStatusAction
}

/**
 * The status of the changes of the signed-in account (docs/adr/2026-11-23-mobile-writes-wait-in-an-ordered-queue-
 * without-a-connection.md): it follows [source] for as long as the ViewModel lives. The window is told it is offline only
 * once the connection has stayed lost for [offlineGrace], so a connection that drops for a moment shows nothing; it is
 * told it is back online at once.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SyncStatusViewModel internal constructor(
    private val source: OfflineStatusSource,
    offlineGrace: Duration = OFFLINE_GRACE,
) : ScreenViewModel<SyncStatusState, SyncStatusAction, Nothing>(SyncStatusState()) {
    init {
        val offline = source.status
            .map { it.offline }
            .distinctUntilChanged()
            .transformLatest { lost ->
                if (lost) delay(offlineGrace)
                emit(lost)
            }
            .onStart { emit(false) }
            .distinctUntilChanged()
        combine(source.status, offline) { status, shownOffline ->
            val refused = status.refused.map { it.toRow() }
            SyncStatusState(
                shownOffline,
                status.waiting,
                status.failed,
                refused,
                known = true,
                lostOnSignOut = status.lostOnSignOut,
            )
        }
            .onEach { state -> update { state } }
            .launchIn(viewModelScope)
    }

    override fun onAction(action: SyncStatusAction) {
        if (isClosed) return
        // A step that failed leaves the failures as they were, which the status goes on showing.
        when (action) {
            SyncStatusAction.DismissFailures -> run { source.forgetFailures() }
            is SyncStatusAction.Retry -> run { source.retry(action.id) }
            is SyncStatusAction.Discard -> run { source.discard(action.id) }
        }
    }

    private fun run(step: suspend () -> Unit) {
        viewModelScope.launch {
            guarded {
                step()
                RepositoryResult.Content(Unit)
            }
        }
    }
}

private fun RefusedChange.toRow() = RefusedChangeRow(
    id = id,
    title = title,
    kind = when (kind) {
        ChangeKind.CREATED -> RefusedChangeKind.CREATED
        ChangeKind.CHANGED -> RefusedChangeKind.CHANGED
        ChangeKind.DELETED -> RefusedChangeKind.DELETED
        ChangeKind.OTHER -> RefusedChangeKind.OTHER
    },
    reason = reason,
    inboxItem = inboxItem,
    values = values.map { it.toRow() },
    text = text?.let(::noteText)?.ifEmpty { null },
    canRetry = canRetry,
)

private fun RefusedValue.toRow(): RefusedValueRow {
    val shown: (String) -> String = { if (isNote) noteText(it) else it }
    return RefusedValueRow(property, mine?.let(shown), theirs?.let(shown))
}

/** How long the connection must stay lost before the window says it is offline. */
private val OFFLINE_GRACE = 1.seconds
