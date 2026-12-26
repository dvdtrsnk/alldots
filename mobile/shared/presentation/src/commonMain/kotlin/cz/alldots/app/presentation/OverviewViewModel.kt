package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.AuthRepository
import cz.alldots.app.domain.LoadOverview
import cz.alldots.app.domain.Overview
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SessionStatus
import cz.alldots.app.domain.SessionUser
import cz.alldots.app.domain.SpacesRepository
import cz.alldots.app.domain.spaceId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

/**
 * The overview: what waits in the Inbox and the mail, pinned projects and collections. A row raises its [OverviewTarget] as the effect.
 * Expected failures are state, cancellation is not; a retry or a refresh supersedes the load before it.
 */
class OverviewViewModel internal constructor(
    private val loadOverview: LoadOverview,
    private val auth: AuthRepository,
    changes: Flow<Unit> = emptyFlow(),
    enabledAppModules: Flow<Set<AppModuleKey>> = emptyFlow(),
    private val spaces: SpacesRepository? = null,
    lostSpaces: Flow<String> = emptyFlow(),
    private val inSpace: Boolean = false,
) : ScreenViewModel<OverviewState, OverviewAction, OverviewTarget>(OverviewState(inSpace = inSpace)) {
    private var loadJob: Job? = null

    /** The rows of the spaces list as last read; a list that cannot be read leaves them as they were. */
    private var spaceRows: List<OverviewSpaceItem> = emptyList()

    init {
        reloadOnChanges(changes) { onAction(OverviewAction.Refresh) }
        followAppModule(enabledAppModules, AppModuleKey.TRANSCRIPTS) { enabled ->
            update { it.copy(transcriptsEnabled = enabled) }
        }
        followAppModule(enabledAppModules, AppModuleKey.FINANCE) { enabled ->
            update { it.copy(financeEnabled = enabled) }
        }
        followAppModule(enabledAppModules, AppModuleKey.HABITS) { enabled ->
            update { it.copy(habitsEnabled = enabled) }
        }
        followAppModule(enabledAppModules, AppModuleKey.APP_BLOCKING) { enabled ->
            update { it.copy(appBlockingEnabled = enabled) }
        }
        viewModelScope.launch {
            lostSpaces.collect { lost ->
                spaceRows = spaceRows.filterNot { it.id == lost }
                update { it }
                onAction(OverviewAction.Refresh)
            }
        }
        load(showWait = true)
    }

    override val lifelong: (OverviewState) -> OverviewState
        get() = { state -> state.copy(spaces = spaceRows, inSpace = inSpace) }

    override fun onAction(action: OverviewAction) {
        if (isClosed) return
        when (action) {
            OverviewAction.Retry -> load(showWait = true)
            // Without content to keep on screen, a refresh is a retry.
            OverviewAction.Refresh -> load(showWait = state.value.phase != OverviewPhase.CONTENT)
            is OverviewAction.Open -> emit(inItsTenant(action.target))
        }
    }

    private fun load(showWait: Boolean) {
        loadJob?.cancel()
        val account = account()
        update {
            if (showWait) {
                OverviewState(
                    accountEmail = account?.email,
                    accountName = account?.displayName,
                    transcriptsEnabled = it.transcriptsEnabled,
                    financeEnabled = it.financeEnabled,
                    habitsEnabled = it.habitsEnabled,
                    appBlockingEnabled = it.appBlockingEnabled,
                )
            } else {
                it.copy(refreshing = true)
            }
        }
        loadJob = viewModelScope.launch {
            val result: RepositoryResult<Overview>? = try {
                loadOverview()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
            ensureActive()
            update { it.after(result, account()) }
            readSpaces()
        }
    }

    /** [target] with the tenant of the row it opens, when that is a project's. */
    private fun inItsTenant(target: OverviewTarget): OverviewTarget =
        if (target is OverviewTarget.Project) {
            target.copy(spaceId = state.value.projects.firstOrNull { it.id == target.id }?.spaceId)
        } else {
            target
        }

    private suspend fun readSpaces() {
        val listed = try {
            (spaces?.spaces() as? RepositoryResult.Content)?.value
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            null
        } ?: return
        currentCoroutineContext().ensureActive()
        // A space that shares a project is shown by the project, among the projects.
        spaceRows = listed.filter { it.project == null }.map { OverviewSpaceItem(it.id, it.name) }
        update { it }
    }

    private fun account(): SessionUser? = (auth.status.value as? SessionStatus.SignedIn)?.session?.user
}

private fun OverviewState.after(result: RepositoryResult<Overview>?, account: SessionUser?): OverviewState =
    when (result) {
        is RepositoryResult.Content ->
            result.value.toState(account, transcriptsEnabled, financeEnabled, habitsEnabled, appBlockingEnabled)
        is RepositoryResult.Failure -> failed(result.kind)
        null -> failed(null)
    }

/** A failed first load is an error; a failed refresh leaves the content that is shown as it was. */
private fun OverviewState.failed(kind: FailureKind?): OverviewState =
    if (phase == OverviewPhase.CONTENT) {
        copy(refreshing = false)
    } else {
        OverviewState(
            OverviewPhase.ERROR,
            kind,
            transcriptsEnabled = transcriptsEnabled,
            financeEnabled = financeEnabled,
            habitsEnabled = habitsEnabled,
            appBlockingEnabled = appBlockingEnabled,
        )
    }

private fun Overview.toState(
    account: SessionUser?,
    transcriptsEnabled: Boolean,
    financeEnabled: Boolean,
    habitsEnabled: Boolean,
    appBlockingEnabled: Boolean,
) = OverviewState(
    phase = OverviewPhase.CONTENT,
    accountEmail = account?.email,
    accountName = account?.displayName,
    inboxPending = summary.inboxPending,
    mailUnread = summary.mailUnread,
    problemCount = summary.problemCount,
    habitCount = summary.habitCount,
    habitsScheduledToday = summary.habitsScheduledToday,
    habitsDoneToday = summary.habitsDoneToday,
    projects = projects.map {
        OverviewProjectItem(it.id, it.name, it.color, it.status, it.closed, it.tenant.spaceId, it.shared)
    },
    unavailableProjects = unavailableProjects,
    collections = collections.map {
        OverviewCollectionItem(it.databaseId, it.ownerModuleId, it.name, it.icon, it.color)
    },
    transcriptsEnabled = transcriptsEnabled,
    financeEnabled = financeEnabled,
    habitsEnabled = habitsEnabled,
    appBlockingEnabled = appBlockingEnabled,
)
