package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailRefusal
import cz.alldots.app.domain.LastingIds
import cz.alldots.app.domain.MailContentRepository
import cz.alldots.app.domain.MailFacets
import cz.alldots.app.domain.MailProjectNames
import cz.alldots.app.domain.MailRepository
import cz.alldots.app.domain.MailSearchResult
import cz.alldots.app.domain.MailSpaceSharing
import cz.alldots.app.domain.MailThreadList
import cz.alldots.app.domain.MailThreadSummary
import cz.alldots.app.domain.MailWrite
import cz.alldots.app.domain.MailboxRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SyncMailThreadList
import cz.alldots.app.domain.key
import cz.alldots.app.domain.mailAttempt
import cz.alldots.app.domain.mailWrite
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

/**
 * The thread list of the mail: all of it, the threads of a project, a folder or one mailbox, or those linked to a
 * project of a space the person owns. A change of the filter, the search or the context loads the list again and
 * supersedes the load before it. While there is a search the list is the answer of the mail search, which also asks
 * each mailbox's provider (see [MailThreadsState.remoteSearch]). Expected failures are state, cancellation is not. The
 * facets of the filter sheet and the mailboxes of the chips are secondary reads: a failure leaves the list as it is.
 *
 * A list that is not a search shows the rows the device kept for its view first ([MailThreadsState.fromCache]), then
 * the server's: only the changes since the kept rows when it can tell them, else the first page ([lists]). A write of
 * this window ([changes]) refreshes everything; a change the server reports ([remoteChanges], a mail thread's row or
 * the mail accounts) refreshes the list once it has been quiet for [REMOTE_REFRESH_DELAY_MILLIS].
 */
@OptIn(FlowPreview::class)
// Each repository the list reads and what it follows of the window; each read and what names it is a function.
@Suppress("LongParameterList", "TooManyFunctions")
class MailThreadsViewModel internal constructor(
    private val mail: MailRepository,
    private val mailboxes: MailboxRepository,
    private val content: MailContentRepository,
    private val lists: SyncMailThreadList,
    private val projectNames: MailProjectNames,
    private val sharing: MailSpaceSharing,
    start: MailListStart,
    changes: Flow<Unit> = emptyFlow(),
    remoteChanges: Flow<Unit> = emptyFlow(),
    private val undo: MailUndo? = null,
    private val lastingIds: LastingIds = LastingIds.Unchanged,
) : ScreenViewModel<MailThreadsState, MailThreadsAction, MailThreadsEffect>(
    MailThreadsState(
        box = start.box,
        mailboxId = start.mailboxId,
        folderId = start.folderId,
        projectId = start.projectId,
        includeSubprojects = start.includeSubprojects,
        spaceProject = start.spaceProject?.let { MailSpaceProjectView(it) },
    ),
) {
    private var loadJob: Job? = null
    private var facetsJob: Job? = null
    private var mailboxesJob: Job? = null
    private var spaceNamesJob: Job? = null

    /** The rows of the shown view with its cursors; `null` while a search is shown or before the first answer. */
    private var list: MailThreadList? = null

    private val batch = MailBatchFlow(viewModelScope, mail, undo, BatchRows())

    /** The rows a move hid from the shown list until the server answers, by thread. */
    private val hidden = mutableMapOf<String, MailThreadSummary>()

    init {
        reloadOnChanges(changes, reading = { loadJob }) { if (!batch.running) onAction(MailThreadsAction.Refresh) }
        reloadOnChanges(remoteChanges.debounce(REMOTE_REFRESH_DELAY_MILLIS), reading = { loadJob }) {
            val shown = state.value
            if (!isClosed && !batch.running && shown.search.isEmpty()) {
                load(showWait = shown.phase != MailThreadsPhase.CONTENT)
            }
        }
        load(showWait = true)
        loadFacets()
        loadMailboxes()
        start.projectId?.let { loadProjectName() }
        loadSpaceProjectNames()
    }

    override fun onAction(action: MailThreadsAction) {
        if (isClosed) return
        when (action) {
            MailThreadsAction.Retry -> load(showWait = true)
            MailThreadsAction.Refresh -> {
                load(showWait = state.value.phase != MailThreadsPhase.CONTENT)
                loadFacets()
                loadMailboxes()
                loadSpaceProjectNames()
            }
            MailThreadsAction.LoadMore -> loadMore()
            is MailThreadsAction.View -> change { it.showing(action) }
            is MailThreadsAction.SetIncludeSubprojects -> includeSubprojects(action.include)
            is MailThreadsAction.Batch -> batch.onAction(action)
            is MailThreadsAction.ToggleRead -> toggleRead(action.threadId)
            MailThreadsAction.DismissFailure -> update { it.copy(actionFailed = false, actionRefusal = null) }
            is MailThreadsAction.Open -> emit(action.target)
        }
    }

    /**
     * Applies a change of what the list shows and loads the list again behind a wait. A change that does not alter
     * the state loads nothing. The rows of the view before are never shown as those of the new one.
     */
    private fun change(transform: (MailThreadsState) -> MailThreadsState) {
        if (transform(state.value) == state.value) return
        // A move that fails puts its rows back only into the list it took them from.
        hidden.clear()
        update { transform(it).copy(phase = MailThreadsPhase.LOADING, threads = emptyList()) }
        load(showWait = true)
    }

    private fun load(showWait: Boolean) {
        loadJob?.cancel()
        if (showWait) list = null
        update {
            if (showWait) {
                it.copy(
                    phase = MailThreadsPhase.LOADING,
                    failure = null,
                    refreshing = false,
                    loadingMore = false,
                    hasMore = false,
                    threads = emptyList(),
                    remoteSearch = null,
                    fromCache = false,
                    actionFailed = false,
                    actionRefusal = null,
                )
            } else {
                it.copy(refreshing = true, loadingMore = false)
            }
        }
        val shown = state.value
        if (shown.search.isNotEmpty()) {
            loadJob = viewModelScope.launch {
                val result = mailAttempt { content.search(shown.search, shown.mailboxId) }
                askProject()
                ensureActive()
                update { it.afterSearch(result) }
            }
            return
        }
        val query = shown.toQuery(cursor = null)
        loadJob = viewModelScope.launch {
            if (list == null) {
                val cached = mailAttempt { RepositoryResult.Content(lists.cached(query)) }
                ensureActive()
                val kept = (cached as? RepositoryResult.Content)?.value
                if (kept != null) {
                    list = kept
                    update { it.withCached(kept) }
                }
            }
            val result = mailAttempt { lists.refresh(query, list) }
            askProject()
            ensureActive()
            if (result is RepositoryResult.Content) list = result.value
            update { it.afterLoad(result) }
        }
    }

    private fun loadMore() {
        val shown = list
        val cursor = shown?.nextCursor
        if (shown == null || cursor == null || loadJob?.isActive == true) return
        update { it.copy(loadingMore = true) }
        val query = state.value.toQuery(cursor)
        loadJob = viewModelScope.launch {
            val result = mailAttempt { mail.threads(query) }
            askProject()
            ensureActive()
            // The rows as they are now: a read mark set while the page loaded stays.
            val rows = list ?: shown
            val next = (result as? RepositoryResult.Content)?.let { lists.appended(query, rows, it.value) }
            ensureActive()
            if (next != null) list = next
            update { it.afterMore(next) }
        }
    }

    /** Counts the subprojects of the chosen project too, or not; a change reads the list and its facets again. */
    private fun includeSubprojects(include: Boolean) {
        if (state.value.includeSubprojects == include) return
        change { it.copy(includeSubprojects = include) }
        loadFacets()
    }

    private fun loadFacets() {
        facetsJob?.cancel()
        update { it.copy(facets = it.facets.copy(phase = MailFacetsPhase.LOADING)) }
        facetsJob = viewModelScope.launch {
            val result = mailAttempt { mail.facets(state.value.includeSubprojects) }
            askProject()
            ensureActive()
            update { it.afterFacets(result) }
        }
    }

    /** The chosen project's id as the server knows it now; its name, its choice and its marks go by it. */
    private suspend fun askProject() {
        val chosen = state.value.projectId ?: return
        val lasting = lastingIds.of(chosen)
        if (lasting != chosen) update { if (it.projectId == chosen) it.copy(projectId = lasting) else it }
    }

    /** Names the project the list starts with, also one without threads. */
    private fun loadProjectName() {
        viewModelScope.launch {
            askProject()
            val projectId = state.value.projectId ?: return@launch
            val result = mailAttempt { projectNames.projectName(projectId) }
            ensureActive()
            val name = if (result is RepositoryResult.Content) result.value else null
            if (name != null) update { if (it.projectId == projectId) it.copy(projectName = name) else it }
        }
    }

    /** Names the project of a space the list is of, from the project list of that space. */
    private fun loadSpaceProjectNames() {
        val shown = state.value.spaceProject ?: return
        spaceNamesJob?.cancel()
        spaceNamesJob = viewModelScope.launch {
            val named = shown.named(sharing)
            ensureActive()
            update { if (it.spaceProject?.project == named.project) it.copy(spaceProject = named) else it }
        }
    }

    private fun loadMailboxes() {
        mailboxesJob?.cancel()
        mailboxesJob = viewModelScope.launch {
            val result = mailAttempt { mailboxes.mailboxes() }
            ensureActive()
            if (result is RepositoryResult.Content) {
                update {
                    val chips = result.value.map { account -> account.toChip() }
                    it.copy(
                        mailboxes = chips,
                        reauthorization = result.value.filter { account -> account.needsReauthorization() }
                            .map { account -> account.toNotice() },
                        remoteSearch = it.remoteSearch?.let { summary ->
                            summary.copy(failedAccounts = summary.failedAccounts.map { chip -> chip.id }.named(chips))
                        },
                    )
                }
            }
        }
    }

    private fun toggleRead(threadId: String) {
        val thread = state.value.threads.firstOrNull { it.threadId == threadId } ?: return
        val markRead = thread.unread
        showUnread(threadId, unread = !markRead)
        viewModelScope.launch {
            val result = mailWrite { mail.setRead(threadId, read = markRead) }
            ensureActive()
            when (result) {
                is MailWrite.Done -> {
                    showUnread(threadId, result.value)
                    undo?.read(listOf(threadId), read = markRead)
                }
                is MailWrite.Failed -> {
                    showUnread(threadId, unread = markRead)
                    update { it.copy(actionFailed = true, actionRefusal = result.refusal) }
                }
            }
        }
    }

    /** Marks the thread in the rows shown and in [list], which the next page and a refresh start from. */
    private fun showUnread(threadId: String, unread: Boolean) {
        list = list?.changing(threadId) { it.copy(unread = unread) }
        update { it.withUnread(threadId, unread) }
    }

    private inner class BatchRows : MailBatchRows {
        override fun shown() = state.value.threads

        override fun showUnread(threadId: String, unread: Boolean) =
            this@MailThreadsViewModel.showUnread(threadId, unread)

        override fun showFlagged(threadId: String, flagged: Boolean) {
            list = list?.changing(threadId) { it.copy(flagged = flagged) }
            update { it.copy(threads = it.threads.withFlagged(threadId, flagged)) }
        }

        override fun hide(threadIds: List<String>, to: MailThreadMove) {
            val shown = list ?: return
            if (!state.value.losesRowsTo(to)) return
            // An answer under way still has the rows.
            loadJob?.cancel()
            val (moved, kept) = shown.threads.partition { it.threadId in threadIds }
            moved.associateByTo(hidden) { it.threadId }
            show(shown.copy(threads = kept))
        }

        override fun bringBack(threadIds: List<String>) {
            val shown = list ?: return
            val present = shown.threads.mapTo(HashSet()) { it.threadId }
            val back = threadIds.mapNotNull(hidden::remove).filter { it.threadId !in present }
            if (back.isNotEmpty()) show(shown.copy(threads = (shown.threads + back).sortedBy { it.key }))
        }

        override fun ended(failed: Boolean, refusal: MailRefusal?) {
            if (!batch.running) {
                hidden.clear()
                onAction(MailThreadsAction.Refresh)
            }
            if (failed) update { it.copy(actionFailed = true, actionRefusal = refusal) }
        }

        private fun show(rows: MailThreadList) {
            list = rows
            update { it.copy(threads = rows.threads.map { row -> row.toItem(it.subtreeOf) }) }
        }
    }
}

/** How long the server's change reports must pause before the list asks for the changes. */
internal const val REMOTE_REFRESH_DELAY_MILLIS = 500L

private fun MailThreadList.changing(threadId: String, change: (MailThreadSummary) -> MailThreadSummary) =
    copy(threads = threads.map { if (it.threadId == threadId) change(it) else it })

private fun MailThreadsState.withUnread(threadId: String, unread: Boolean) =
    copy(threads = threads.map { if (it.threadId == threadId) it.copy(unread = unread) else it })

private fun MailThreadsState.afterLoad(result: RepositoryResult<MailThreadList>?): MailThreadsState =
    when (result) {
        is RepositoryResult.Content -> copy(
            phase = MailThreadsPhase.CONTENT,
            failure = null,
            refreshing = false,
            hasMore = result.value.nextCursor != null,
            threads = result.value.threads.map { it.toItem(subtreeOf) },
            remoteSearch = null,
            fromCache = false,
        )
        is RepositoryResult.Failure -> failed(result.kind)
        null -> failed(null)
    }

private fun MailThreadsState.afterSearch(result: RepositoryResult<MailSearchResult>?): MailThreadsState =
    when (result) {
        is RepositoryResult.Content -> copy(
            phase = MailThreadsPhase.CONTENT,
            failure = null,
            refreshing = false,
            hasMore = false,
            threads = result.value.threads.map { it.toItem() },
            fromCache = false,
            remoteSearch = MailRemoteSearchSummary(
                unindexed = result.value.remote.unindexed,
                failedAccounts = result.value.remote.failed.named(mailboxes),
            ),
        )
        is RepositoryResult.Failure -> failed(result.kind)
        null -> failed(null)
    }

/**
 * A failed first load is an error; a failed refresh leaves the list that is shown as it was and raises
 * [MailThreadsState.actionFailed], except while the rows are the ones the device kept and the server was not reached
 * ([FailureKind.UNAVAILABLE]): the page opened from them, so no notice follows it.
 */
private fun MailThreadsState.failed(kind: FailureKind?): MailThreadsState =
    if (phase == MailThreadsPhase.CONTENT) {
        copy(
            refreshing = false,
            loadingMore = false,
            actionFailed = !(fromCache && kind == FailureKind.UNAVAILABLE),
            actionRefusal = null,
        )
    } else {
        copy(phase = MailThreadsPhase.ERROR, failure = kind)
    }

private fun MailThreadsState.afterMore(next: MailThreadList?): MailThreadsState =
    if (next == null) {
        copy(loadingMore = false, actionFailed = true, actionRefusal = null)
    } else {
        copy(
            loadingMore = false,
            hasMore = next.nextCursor != null,
            threads = next.threads.map { it.toItem(subtreeOf) },
        )
    }

private fun MailThreadsState.afterFacets(result: RepositoryResult<MailFacets>?): MailThreadsState = when (result) {
    is RepositoryResult.Content -> copy(
        projectName = result.value.projects.firstOrNull { it.id == projectId }?.name ?: projectName,
        facets = MailFacetsState(
            phase = MailFacetsPhase.READY,
            projectTotal = result.value.projectsTotal,
            projects = result.value.projects.map { it.toOption() },
        ),
    )
    is RepositoryResult.Failure, null -> copy(facets = facets.copy(phase = MailFacetsPhase.ERROR))
}

private fun MailThreadsState.showing(view: MailThreadsAction.View): MailThreadsState = when (view) {
    is MailThreadsAction.Search -> copy(search = view.text.trim())
    is MailThreadsAction.SelectFilter -> copy(filter = view.filter)
    is MailThreadsAction.SelectMailbox -> copy(mailboxId = view.mailboxId.takeIf { it != mailboxId })
    is MailThreadsAction.SetProject -> copy(
        projectId = view.projectId,
        projectName = facets.projects.firstOrNull { it.id == view.projectId }?.name,
        spaceProject = null,
    )
    MailThreadsAction.ClearContext -> copy(projectId = null, projectName = null, spaceProject = null)
}
