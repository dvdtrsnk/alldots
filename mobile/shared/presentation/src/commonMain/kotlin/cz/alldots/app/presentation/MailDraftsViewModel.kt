package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailDraft
import cz.alldots.app.domain.MailDraftRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.mailAttempt
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val PREVIEW_LENGTH = 200

/**
 * The messages the person or Semp began and did not send, of every mailbox. The thread lists do not show them: a draft
 * belongs to a thread there only once the mail provider has it. The list is read again once the writes of this window
 * and those the server reports ([changes]) have been quiet for a moment.
 *
 * A discarded draft leaves the list before the server answers, so its one request ends also after [close]. Everything
 * else ends with the screen.
 */
@OptIn(FlowPreview::class)
class MailDraftsViewModel internal constructor(
    private val drafts: MailDraftRepository,
    changes: Flow<Unit>,
) : ScreenViewModel<MailDraftsState, MailDraftsAction, Nothing>(MailDraftsState()) {
    private var loadJob: Job? = null

    init {
        reloadOnChanges(changes.debounce(REMOTE_REFRESH_DELAY_MILLIS), reading = { loadJob }) {
            onAction(MailDraftsAction.Refresh)
        }
        load()
    }

    override fun onAction(action: MailDraftsAction) {
        if (isClosed) return
        when (action) {
            MailDraftsAction.Retry, MailDraftsAction.Refresh -> load()
            is MailDraftsAction.Discard -> discard(action.draftId)
            MailDraftsAction.DismissFailure -> update { it.copy(actionFailed = false) }
        }
    }

    private fun load() {
        loadJob?.cancel()
        if (state.value.phase == MailDraftsPhase.ERROR) update { MailDraftsState() }
        loadJob = viewModelScope.launch {
            val result = mailAttempt { drafts.unsent() }
            ensureActive()
            update {
                when (result) {
                    is RepositoryResult.Content -> it.copy(
                        phase = MailDraftsPhase.CONTENT,
                        drafts = result.value.map { draft -> draft.toDraftItem() },
                    )
                    is RepositoryResult.Failure -> it.failed(result.kind)
                    null -> it.failed(null)
                }
            }
        }
    }

    private fun discard(draftId: String) {
        val shown = state.value.drafts
        update { it.copy(drafts = shown.filterNot { draft -> draft.id == draftId }) }
        viewModelScope.launch {
            // The one request the decision about writes shown as done lets go on after the list closed.
            val result = withContext(NonCancellable) {
                mailAttempt { drafts.discard(draftId) }
            }
            ensureActive()
            if (result !is RepositoryResult.Content) update { it.copy(actionFailed = true) }
            load()
        }
    }
}

/** A failed first load is an error; a failed refresh, which nobody asked for, leaves the drafts that are shown. */
private fun MailDraftsState.failed(kind: FailureKind?): MailDraftsState =
    if (phase == MailDraftsPhase.CONTENT) this else copy(phase = MailDraftsPhase.ERROR, failure = kind)

private fun MailDraft.toDraftItem() = MailDraftItem(
    id = id,
    mailboxId = mailboxId,
    threadId = threadId,
    subject = subject,
    recipients = (to + cc + bcc).map { it.label() },
    preview = body.lineSequence().takeWhile { !it.startsWith(">") }.joinToString(" ").trim().take(PREVIEW_LENGTH),
    updatedAt = updatedAt,
    hasAttachment = attachments.isNotEmpty(),
    bySemp = createdByAgent,
)
