package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.LastingIds
import cz.alldots.app.domain.ProjectMailPage
import cz.alldots.app.domain.ProjectMailRepository
import cz.alldots.app.domain.ProjectMailRow
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.mailAttempt
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

/**
 * The conversations of the project [projectId] of the space [spaceId] and of the projects below it. They are read again
 * on each of [changes]; a loss of the space ([lost]) empties the list at once.
 */
class ProjectMailViewModel internal constructor(
    private val projectId: String,
    private val spaceId: String,
    private val mail: ProjectMailRepository,
    private val currentUserId: () -> String?,
    changes: Flow<Unit> = emptyFlow(),
    lost: Flow<Unit> = emptyFlow(),
    private val lastingIds: LastingIds = LastingIds.Unchanged,
) : ScreenViewModel<ProjectMailState, ProjectMailAction, ProjectMailEffect>(ProjectMailState()) {
    private var loadJob: Job? = null
    private var nextCursor: String? = null

    init {
        viewModelScope.launch {
            lost.collect {
                loadJob?.cancel()
                nextCursor = null
                update { ProjectMailState(phase = ProjectMailPhase.ERROR, failure = Failed(FailureKind.NOT_FOUND)) }
                close()
            }
        }
        reloadOnChanges(changes, reading = { loadJob }) { load(showWait = state.value.phase == ProjectMailPhase.ERROR) }
        load(showWait = true)
    }

    override fun onAction(action: ProjectMailAction) {
        if (isClosed) return
        when (action) {
            ProjectMailAction.Retry -> load(showWait = true)
            ProjectMailAction.Refresh -> load(showWait = state.value.phase == ProjectMailPhase.ERROR)
            ProjectMailAction.LoadMore -> loadMore()
            is ProjectMailAction.Open -> emit(ProjectMailEffect.OpenThread(action.threadId, spaceId))
        }
    }

    private fun load(showWait: Boolean) {
        loadJob?.cancel()
        update {
            if (showWait) ProjectMailState() else it.copy(refreshing = true, loadingMore = false, failure = null)
        }
        loadJob = viewModelScope.launch {
            val result = mailAttempt { mail.threads(projectId, cursor = null) }
            ensureActive()
            when (result) {
                is RepositoryResult.Content -> show(result.value, emptyList(), lastingIds.of(projectId))
                is RepositoryResult.Failure -> failed(result.kind)
                null -> failed(null)
            }
        }
    }

    private fun loadMore() {
        val cursor = nextCursor
        if (cursor == null || loadJob?.isActive == true) return
        update { it.copy(loadingMore = true, failure = null) }
        loadJob = viewModelScope.launch {
            val result = mailAttempt { mail.threads(projectId, cursor) }
            ensureActive()
            if (result is RepositoryResult.Content) {
                show(result.value, state.value.threads, lastingIds.of(projectId))
            } else {
                failed((result as? RepositoryResult.Failure)?.kind)
            }
        }
    }

    /** [lasting] is [projectId] as the server knows it now. */
    private fun show(page: ProjectMailPage, before: List<ProjectMailThreadItem>, lasting: String) {
        nextCursor = page.nextCursor
        val known = before.map { it.threadId }.toSet()
        val threads = before + page.threads.filterNot { it.threadId in known }.map { it.toItem(lasting) }
        update {
            ProjectMailState(
                phase = if (threads.isEmpty()) ProjectMailPhase.EMPTY else ProjectMailPhase.CONTENT,
                hasMore = page.nextCursor != null,
                threads = threads,
            )
        }
    }

    /** A project that is gone leaves no row; any other failure keeps what is shown. */
    private fun failed(kind: FailureKind?) {
        val shown = state.value.phase == ProjectMailPhase.CONTENT || state.value.phase == ProjectMailPhase.EMPTY
        if (shown && kind != FailureKind.NOT_FOUND) {
            update { it.copy(refreshing = false, loadingMore = false, failure = Failed(kind)) }
        } else {
            nextCursor = null
            update { ProjectMailState(phase = ProjectMailPhase.ERROR, failure = Failed(kind)) }
        }
    }

    private fun ProjectMailRow.toItem(lasting: String): ProjectMailThreadItem {
        val me = currentUserId()
        val mine = ownThreadId != null || addedBy.any { it.userId == me }
        return ProjectMailThreadItem(
            threadId = threadId,
            subject = subject,
            senderName = senderName.ifBlank { senderAddress },
            senderAddress = senderAddress,
            lastMessageAt = lastMessageAt,
            preview = preview,
            messageCount = messageCount,
            hasAttachment = hasAttachment,
            addedByName = if (mine) null else addedBy.firstOrNull { it.displayName.isNotBlank() }?.displayName,
            subprojectName = project?.takeIf { it.id != lasting }?.name,
        )
    }
}
